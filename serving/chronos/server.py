"""HTTP server of the Chronos-3 serving Pod. Standard library only at module level.

  GET  /healthz   200 {"ok": true}, also while the model is loading
  GET  /readyz    200 {"model", "device", "gpu"} once the model is loaded, else 503 not-ready
  POST /predict   quantile forecasts; see contract/predict-request.json and predict-response.json
  POST /finish    200 {"ok": true}, and the server ends: the caller needs no more forecasts

The server runs only while there is something to forecast. It is the Pod of a Job, and the Job
starts another Pod unless this one ends with code 0:
  0    /finish, or IDLE_SECONDS (default 600) without a forecast after the model was loaded
  1    the model could not be loaded
  143  SIGTERM: the machine is being taken away, for example a Spot server that is reclaimed

Errors are {"error": {"code", "message", "item_id"?}} with 400 invalid, 413 too-large (also when
the batch does not fit in GPU memory), 503 not-ready and 500 failed. The model is read from the
model bucket at start; nothing is downloaded from Hugging Face at run time.
"""
from __future__ import annotations

import json
import math
import os
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from model_store import fetch_model
from pipeline import OutOfMemory, load_pipeline
from validate import LIMITS, RequestError, parse_request

REASON_LENGTH = 300


def log(event, **fields):
    print(json.dumps(dict(fields, event=event), sort_keys=True), file=sys.stderr, flush=True)


def _error(code, message, item_id=None):
    error = {"code": code, "message": message}
    if item_id is not None:
        error["item_id"] = item_id
    return {"error": error}


def _usable(row, quantiles, steps):
    """True when a series' result has every quantile and step as a finite number."""
    if not isinstance(row, list) or len(row) != quantiles:
        return False
    for values in row:
        if not isinstance(values, list) or len(values) != steps:
            return False
        for value in values:
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                return False
    return True


class App:
    """Routes a request to an answer. Holds the model once the loader has returned it."""

    def __init__(self, loader, label):
        self._loader = loader
        self._label = label
        self._pipeline = None
        # One GPU and one model: predictions run one at a time.
        self._predicting = threading.Lock()
        self._state = threading.Lock()
        self._active = 0
        self._last_used = None
        self._finish_asked = False
        self.ended = threading.Event()
        self.exit_code = None

    def start_loading(self):
        thread = threading.Thread(target=self._load, name="model-load", daemon=True)
        thread.start()
        return thread

    def _load(self):
        started = time.monotonic()
        try:
            pipeline = self._loader()
        except BaseException as error:
            log("load-failed", reason=("%s: %s" % (type(error).__name__, error))[:REASON_LENGTH])
            self.end("load-failed", 1)
            return
        self._last_used = time.monotonic()
        self._pipeline = pipeline
        log("loaded", model=self._label, seconds=round(time.monotonic() - started, 1))

    def end(self, reason, code):
        """Ask the process to end with this exit code. Only the first reason counts."""
        with self._state:
            if self.exit_code is not None:
                return
            self.exit_code = code
        log("ended", reason=reason, code=code)
        self.ended.set()

    def answered(self):
        """Called after each answer has been sent: /finish ends the server only then."""
        if self._finish_asked:
            self.end("finish", 0)

    def idle_for(self):
        """Seconds since the last forecast, or since the model was loaded. 0 while either goes on."""
        with self._state:
            if self._last_used is None or self._active > 0:
                return 0
            return time.monotonic() - self._last_used

    def handle(self, method, path, body):
        """(status, payload) for one request. Never raises."""
        route = path.split("?", 1)[0]
        if route not in ("/healthz", "/readyz", "/predict", "/finish"):
            return 404, _error("not-found", "no such path")
        if method != ("POST" if route in ("/predict", "/finish") else "GET"):
            return 405, _error("method", "this path does not take %s" % method)
        if route == "/healthz":
            return 200, {"ok": True}
        if route == "/finish":
            self._finish_asked = True
            return 200, {"ok": True}

        pipeline = self._pipeline
        if pipeline is None:
            return 503, _error("not-ready", "the model is not loaded")
        if route == "/readyz":
            try:
                return 200, dict(pipeline.stats(), model=self._label)
            except Exception as error:
                log("stats-failed", error=type(error).__name__)
                return 200, {"model": self._label}
        with self._state:
            self._active += 1
        try:
            return self._predict(pipeline, body)
        finally:
            with self._state:
                self._active -= 1
                self._last_used = time.monotonic()

    def _predict(self, pipeline, body):
        try:
            request = parse_request(body)
        except RequestError as error:
            return error.status, _error(error.code, error.message, error.item_id)

        started = time.monotonic()
        series = len(request.item_ids)
        with self._predicting:
            try:
                rows = pipeline.predict(
                    request.contexts, request.prediction_length, request.quantile_levels, request.batch_size
                )
            except OutOfMemory:
                log("predict-out-of-memory", series=series)
                return 413, _error("too-large", "the batch does not fit in GPU memory: send fewer series")
            except Exception as error:
                # The detail goes to the Pod log only: an answer never carries a stack trace or a path.
                log("predict-failed", series=series, error=type(error).__name__, detail=str(error)[:REASON_LENGTH])
                return 500, _error("failed", "the model could not forecast this request")

        if not isinstance(rows, list) or len(rows) != series:
            log("predict-failed", series=series, error="shape")
            return 500, _error("failed", "the model could not forecast this request")
        predictions = []
        for item_id, row in zip(request.item_ids, rows):
            if _usable(row, len(request.quantile_levels), request.prediction_length):
                quantiles = {str(level): values for level, values in zip(request.quantile_levels, row)}
                predictions.append({"item_id": item_id, "quantiles": quantiles})
        log(
            "predict",
            series=series,
            returned=len(predictions),
            steps=sum(len(context) for context in request.contexts),
            seconds=round(time.monotonic() - started, 2),
        )
        return 200, {"model": self._label, "predictions": predictions}


def make_server(app, port, host="0.0.0.0"):
    class Handler(BaseHTTPRequestHandler):
        server_version = "spot-monitor-chronos"
        sys_version = ""
        timeout = 150

        def log_message(self, format, *args):  # App.log writes the lines worth keeping
            pass

        def _send(self, status, payload):
            data = json.dumps(payload, allow_nan=False, separators=(",", ":")).encode("utf-8")
            try:
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            finally:  # also when the caller has gone away: a /finish still counts
                app.answered()

        def do_GET(self):
            self._send(*app.handle("GET", self.path, b""))

        def do_POST(self):
            try:
                length = int(self.headers.get("content-length", ""))
            except ValueError:
                length = -1
            if length < 0:
                self._send(400, _error("invalid", "content-length is required"))
                return
            if length > LIMITS["body_bytes"]:
                # Answered without reading the body; the connection closes after the answer.
                self._send(413, _error("too-large", "the body is larger than %d bytes" % LIMITS["body_bytes"]))
                return
            self._send(*app.handle("POST", self.path, self.rfile.read(length)))

    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True
    return server


def serve(app, server, idle_seconds, tick=1.0):
    """Load the model and answer requests until the app ends. Returns the exit code."""
    threading.Thread(target=server.serve_forever, name="http", daemon=True).start()
    app.start_loading()
    while not app.ended.wait(tick):
        if app.idle_for() >= idle_seconds:
            app.end("idle", 0)
    server.shutdown()
    server.server_close()
    return app.exit_code


def main():
    try:
        bucket = os.environ["MODEL_BUCKET"]
        prefix = os.environ["MODEL_PREFIX"]
        label = os.environ["MODEL_LABEL"]
    except KeyError as missing:
        sys.exit("server: environment variable %s is not set" % missing)
    model_dir = os.environ.get("MODEL_DIR", "/models")
    port = int(os.environ.get("PORT", "8080"))
    device = os.environ.get("DEVICE", "cuda")
    idle_seconds = float(os.environ.get("IDLE_SECONDS", "600"))

    def loader():
        import boto3

        fetch_model(boto3.client("s3"), bucket, prefix, model_dir)
        return load_pipeline(model_dir, device)

    app = App(loader, label)
    server = make_server(app, port)
    # As process 1 of the container, SIGTERM is ignored unless a handler is set. The handler runs
    # inside the main thread, which may hold the lock that end() takes: end from another thread.
    signal.signal(
        signal.SIGTERM,
        lambda *_: threading.Thread(target=app.end, args=("terminated", 143), daemon=True).start(),
    )
    log("listening", port=port, model=label, device=device)
    sys.exit(serve(app, server, idle_seconds))


if __name__ == "__main__":
    main()
