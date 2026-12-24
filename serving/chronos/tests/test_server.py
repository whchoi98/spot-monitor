import json
import os
import subprocess
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request

from pipeline import OutOfMemory
from server import App, make_server, serve
from tests import LOGGED, FakePipeline, contract, contract_bytes, request_bytes

LABEL = "chronos-3-base@b65dbfd2"


def ready_app(pipeline=None):
    pipeline = pipeline or FakePipeline()
    app = App(lambda: pipeline, LABEL)
    app.start_loading().join(5)
    return app, pipeline


class BeforeLoading(unittest.TestCase):
    def setUp(self):
        self.release = threading.Event()
        self.app = App(lambda: self.release.wait(5) and FakePipeline(), LABEL)
        self.loading = self.app.start_loading()

    def tearDown(self):
        self.release.set()
        self.loading.join(5)

    def test_healthz_answers_while_loading(self):
        self.assertEqual(self.app.handle("GET", "/healthz", b""), (200, {"ok": True}))

    def test_readyz_and_predict_are_not_ready(self):
        status, payload = self.app.handle("GET", "/readyz", b"")
        self.assertEqual((status, payload["error"]["code"]), (503, "not-ready"))
        status, payload = self.app.handle("POST", "/predict", contract_bytes("predict-request.json"))
        self.assertEqual((status, payload["error"]["code"]), (503, "not-ready"))

    def test_ready_after_loading(self):
        self.release.set()
        self.loading.join(5)
        status, payload = self.app.handle("GET", "/readyz", b"")
        self.assertEqual(status, 200)
        self.assertEqual(payload["model"], LABEL)
        self.assertEqual(payload["device"], "fake")
        self.assertEqual(sorted(payload["gpu"]), ["memory_peak_mb", "memory_total_mb", "name"])


class Predict(unittest.TestCase):
    def test_contract_request_gives_the_contract_response(self):
        app, pipeline = ready_app()
        status, payload = app.handle("POST", "/predict", contract_bytes("predict-request.json"))
        self.assertEqual(status, 200)
        self.assertEqual(payload, contract("predict-response.json"))
        contexts, prediction_length, quantile_levels, batch_size = pipeline.calls[0]
        self.assertEqual(len(contexts), 2)
        self.assertEqual((prediction_length, quantile_levels, batch_size), (168, [0.1, 0.5, 0.9], 256))
        json.dumps(payload, allow_nan=False)

    def test_bad_requests_do_not_call_the_pipeline(self):
        app, pipeline = ready_app()
        for raw, status, code in (
            (b"not json", 400, "invalid"),
            (request_bytes(inputs=[]), 400, "invalid"),
            (request_bytes(inputs=[{"item_id": "a", "target": [1, 2, 3, 4]}]), 400, "invalid"),
            (request_bytes(inputs=[{"item_id": "a", "target": [1.0] * 2161}]), 413, "too-large"),
            (request_bytes(parameters={"prediction_length": 169}), 400, "invalid"),
        ):
            got, payload = app.handle("POST", "/predict", raw)
            self.assertEqual((got, payload["error"]["code"]), (status, code))
            self.assertTrue(payload["error"]["message"])
        self.assertEqual(pipeline.calls, [])

    def test_item_id_is_named_in_the_error(self):
        app, _ = ready_app()
        _, payload = app.handle("POST", "/predict", request_bytes(inputs=[{"item_id": "short", "target": [1, 2]}]))
        self.assertEqual(payload["error"]["item_id"], "short")
        _, payload = app.handle("POST", "/predict", b"{}")
        self.assertNotIn("item_id", payload["error"])

    def test_out_of_memory_is_too_large(self):
        app, _ = ready_app(FakePipeline(fail=OutOfMemory("CUDA out of memory")))
        status, payload = app.handle("POST", "/predict", contract_bytes("predict-request.json"))
        self.assertEqual((status, payload["error"]["code"]), (413, "too-large"))

    def test_other_errors_are_failed_without_a_stack_trace(self):
        app, _ = ready_app(FakePipeline(fail=ValueError("secret detail /models/x line 12")))
        status, payload = app.handle("POST", "/predict", contract_bytes("predict-request.json"))
        self.assertEqual((status, payload["error"]["code"]), (500, "failed"))
        text = json.dumps(payload)
        self.assertNotIn("Traceback", text)
        self.assertNotIn("secret detail", text)
        # The detail is in the Pod log, where the operator reads it.
        event, fields = LOGGED[-1]
        self.assertEqual((event, fields["error"]), ("predict-failed", "ValueError"))
        self.assertIn("secret detail", fields["detail"])

    def test_a_series_with_a_non_finite_result_is_left_out(self):
        app, _ = ready_app(FakePipeline(bad=[0]))
        status, payload = app.handle("POST", "/predict", contract_bytes("predict-request.json"))
        self.assertEqual(status, 200)
        self.assertEqual([p["item_id"] for p in payload["predictions"]], ["s|ap-northeast-2|g6.xlarge"])
        json.dumps(payload, allow_nan=False)

    def test_a_result_of_the_wrong_shape_is_failed(self):
        class Short(FakePipeline):
            def predict(self, contexts, prediction_length, quantile_levels, batch_size):
                return [[[1.0] * prediction_length for _ in quantile_levels]]

        app, _ = ready_app(Short())
        status, payload = app.handle("POST", "/predict", contract_bytes("predict-request.json"))
        self.assertEqual((status, payload["error"]["code"]), (500, "failed"))

    def test_two_requests_do_not_overlap_in_the_pipeline(self):
        app, pipeline = ready_app(FakePipeline(delay=0.05))
        results = []

        def call():
            results.append(app.handle("POST", "/predict", contract_bytes("predict-request.json"))[0])

        threads = [threading.Thread(target=call) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(5)
        self.assertEqual(results, [200, 200])
        self.assertEqual(len(pipeline.calls), 2)
        self.assertEqual(pipeline.most_active, 1)


class Loading(unittest.TestCase):
    def test_a_failing_loader_ends_the_server_with_an_error(self):
        def loader():
            raise RuntimeError("model copy is not complete")

        app = App(loader, LABEL)
        app.start_loading().join(5)
        self.assertTrue(app.ended.is_set())
        self.assertEqual(app.exit_code, 1)
        event, fields = LOGGED[-2]
        self.assertEqual(event, "load-failed")
        self.assertIn("model copy is not complete", fields["reason"])
        status, payload = app.handle("POST", "/predict", contract_bytes("predict-request.json"))
        self.assertEqual((status, payload["error"]["code"]), (503, "not-ready"))


class Ending(unittest.TestCase):
    """The server is the Pod of a Job: its exit code says whether the Job starts another one."""

    def serve(self, app, idle_seconds=60):
        server = make_server(app, 0, host="127.0.0.1")
        self.base = "http://127.0.0.1:%d" % server.server_address[1]
        codes = []
        thread = threading.Thread(target=lambda: codes.append(serve(app, server, idle_seconds, tick=0.01)))
        thread.start()
        self.addCleanup(thread.join, 5)
        self.addCleanup(app.end, "test", 99)
        return thread, codes

    def post(self, path, data=b""):
        with urllib.request.urlopen(urllib.request.Request(self.base + path, data=data), timeout=5) as response:
            return response.status, json.loads(response.read())

    def test_finish_is_answered_and_then_ends_the_server_with_success(self):
        thread, codes = self.serve(App(FakePipeline, LABEL))
        self.assertEqual(self.post("/finish"), (200, {"ok": True}))
        thread.join(5)
        self.assertEqual(codes, [0])
        self.assertEqual(LOGGED[-1], ("ended", {"reason": "finish", "code": 0}))
        with self.assertRaises(urllib.error.URLError):
            self.post("/finish")

    def test_finish_is_taken_while_the_model_is_loading(self):
        release = threading.Event()
        self.addCleanup(release.set)
        thread, codes = self.serve(App(lambda: release.wait(5) and FakePipeline(), LABEL))
        self.assertEqual(self.post("/finish"), (200, {"ok": True}))
        thread.join(5)
        self.assertEqual(codes, [0])

    def test_only_a_post_finishes(self):
        app, _ = ready_app()
        self.assertEqual(app.handle("GET", "/finish", b"")[0], 405)
        app.answered()
        self.assertFalse(app.ended.is_set())

    def test_the_server_ends_with_success_when_no_forecast_comes(self):
        thread, codes = self.serve(App(FakePipeline, LABEL), idle_seconds=0.1)
        thread.join(5)
        self.assertEqual(codes, [0])
        self.assertEqual(LOGGED[-1], ("ended", {"reason": "idle", "code": 0}))

    def test_a_probe_is_not_a_forecast(self):
        app, _ = ready_app()
        before = app.idle_for()
        time.sleep(0.05)
        app.handle("GET", "/readyz", b"")
        self.assertGreaterEqual(app.idle_for() - before, 0.05)

    def test_loading_and_forecasting_are_not_idle_time(self):
        release = threading.Event()
        app = App(lambda: release.wait(5) and FakePipeline(delay=0.2), LABEL)
        loading = app.start_loading()
        time.sleep(0.05)
        self.assertEqual(app.idle_for(), 0)
        release.set()
        loading.join(5)
        time.sleep(0.05)
        self.assertGreaterEqual(app.idle_for(), 0.05)
        call = threading.Thread(target=app.handle, args=("POST", "/predict", contract_bytes("predict-request.json")))
        call.start()
        time.sleep(0.1)
        self.assertEqual(app.idle_for(), 0)
        call.join(5)
        self.assertLess(app.idle_for(), 0.1)

    def test_the_first_reason_counts(self):
        app, _ = ready_app()
        app.end("finish", 0)
        app.end("terminated", 143)
        self.assertEqual(app.exit_code, 0)

    def test_a_terminated_process_does_not_look_finished(self):
        """A reclaimed Spot server gets SIGTERM. With exit code 0 its Job would not start another."""
        code = (
            "import server\n"
            "server.fetch_model = lambda *args: None\n"
            "import sys, types, time\n"
            "sys.modules['boto3'] = types.SimpleNamespace(client=lambda name: None)\n"
            "server.load_pipeline = lambda *args: time.sleep(30)\n"
            "server.main()\n"
        )
        environment = dict(os.environ, MODEL_BUCKET="b", MODEL_PREFIX="p", MODEL_LABEL=LABEL, IDLE_SECONDS="600")
        # The port of a server that has been closed: free, and not the default one of the machine.
        spare = make_server(App(FakePipeline, LABEL), 0, host="127.0.0.1")
        environment["PORT"] = str(spare.server_address[1])
        spare.server_close()
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        process = subprocess.Popen(
            [sys.executable, "-c", code], cwd=root, env=environment, stderr=subprocess.PIPE, text=True
        )
        self.addCleanup(process.stderr.close)
        self.addCleanup(process.kill)
        self.assertIn("listening", process.stderr.readline())
        process.terminate()
        self.assertEqual(process.wait(5), 143)


class Routing(unittest.TestCase):
    def test_unknown_path_and_wrong_method(self):
        app, pipeline = ready_app()
        self.assertEqual(app.handle("GET", "/nope", b"")[0], 404)
        self.assertEqual(app.handle("GET", "/predict", b"")[0], 405)
        self.assertEqual(app.handle("POST", "/healthz", b"")[0], 405)
        self.assertEqual(app.handle("POST", "/readyz", b"")[0], 405)
        self.assertEqual(pipeline.calls, [])

    def test_query_string_is_ignored(self):
        app, _ = ready_app()
        self.assertEqual(app.handle("GET", "/healthz?x=1", b"")[0], 200)


class OverHttp(unittest.TestCase):
    def setUp(self):
        self.app, self.pipeline = ready_app()
        self.server = make_server(self.app, 0, host="127.0.0.1")
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = "http://127.0.0.1:%d" % self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(5)

    def fetch(self, path, data=None, headers=None):
        request = urllib.request.Request(self.base + path, data=data, headers=headers or {})
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status, response.headers.get("content-type"), json.loads(response.read())
        except urllib.error.HTTPError as error:
            return error.code, error.headers.get("content-type"), json.loads(error.read())

    def test_one_request(self):
        status, content_type, payload = self.fetch("/readyz")
        self.assertEqual((status, content_type, payload["model"]), (200, "application/json", LABEL))

    def test_predict_over_http(self):
        status, _, payload = self.fetch(
            "/predict", contract_bytes("predict-request.json"), {"content-type": "application/json"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload, contract("predict-response.json"))

    def test_errors_are_json(self):
        status, content_type, payload = self.fetch("/predict", b"not json")
        self.assertEqual((status, content_type, payload["error"]["code"]), (400, "application/json", "invalid"))
        self.assertEqual(self.fetch("/nope")[0], 404)

    def test_a_declared_body_over_the_limit_is_refused_before_it_is_read(self):
        import http.client

        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=5)
        try:
            connection.putrequest("POST", "/predict")
            connection.putheader("content-length", str(33554432 + 1))
            connection.endheaders()
            started = time.monotonic()
            response = connection.getresponse()
            self.assertEqual(response.status, 413)
            self.assertEqual(json.loads(response.read())["error"]["code"], "too-large")
            self.assertLess(time.monotonic() - started, 2)
        finally:
            connection.close()
        self.assertEqual(self.pipeline.calls, [])


if __name__ == "__main__":
    unittest.main()
