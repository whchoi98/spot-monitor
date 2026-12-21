import json
import threading
import time
import unittest
import urllib.error
import urllib.request

from pipeline import OutOfMemory
from server import App, make_server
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
    def test_a_failing_loader_keeps_the_process_alive_and_reports_the_reason(self):
        def loader():
            raise RuntimeError("model copy is not complete")

        app = App(loader, LABEL)
        app.start_loading().join(5)
        self.assertEqual(app.handle("GET", "/healthz", b"")[0], 200)
        status, payload = app.handle("GET", "/readyz", b"")
        self.assertEqual((status, payload["error"]["code"]), (503, "not-ready"))
        self.assertIn("model copy is not complete", payload["error"]["message"])
        status, payload = app.handle("POST", "/predict", contract_bytes("predict-request.json"))
        self.assertEqual((status, payload["error"]["code"]), (503, "not-ready"))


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
