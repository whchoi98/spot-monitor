import json
import unittest

from tests import contract, contract_bytes, request_bytes
from validate import LIMITS, RequestError, parse_request

STEPS = [0.1, 0.2, 0.3, 0.4, 0.5]


def series(item_id="a", target=None):
    return {"item_id": item_id, "target": STEPS if target is None else target}


class Refused(unittest.TestCase):
    def refused(self, raw, status, code, item_id=None):
        with self.assertRaises(RequestError) as caught:
            parse_request(raw)
        error = caught.exception
        self.assertEqual((error.status, error.code), (status, code), error.message)
        self.assertEqual(error.item_id, item_id)
        self.assertTrue(error.message)
        return error


class ContractRequest(unittest.TestCase):
    def test_contract_request_passes(self):
        expected = contract("predict-request.json")
        request = parse_request(contract_bytes("predict-request.json"))
        self.assertEqual(request.item_ids, [i["item_id"] for i in expected["inputs"]])
        self.assertEqual(request.contexts, [i["target"] for i in expected["inputs"]])
        self.assertEqual(request.prediction_length, 168)
        self.assertEqual(request.quantile_levels, [0.1, 0.5, 0.9])
        self.assertEqual(request.batch_size, 256)
        for context in request.contexts:
            for value in context:
                self.assertIsInstance(value, float)

    def test_limits_are_the_planned_numbers(self):
        self.assertEqual(
            LIMITS,
            {
                "series": 1024,
                "min_steps": 5,
                "max_steps": 2160,
                "prediction_length": 168,
                "quantiles": 9,
                "body_bytes": 33554432,
            },
        )

    def test_optional_parameters_have_defaults(self):
        raw = json.dumps({"inputs": [series()], "parameters": {"prediction_length": 24}}).encode()
        request = parse_request(raw)
        self.assertEqual(request.quantile_levels, [0.1, 0.5, 0.9])
        self.assertEqual(request.batch_size, 256)

    def test_the_largest_allowed_request_passes(self):
        inputs = [series("s%d" % i, [1.0] * 5) for i in range(1023)] + [series("long", [1.0] * 2160)]
        request = parse_request(request_bytes(inputs=inputs))
        self.assertEqual(len(request.item_ids), 1024)
        self.assertEqual(len(request.contexts[-1]), 2160)


class TooLarge(Refused):
    def test_1025_series(self):
        inputs = [series("s%d" % i) for i in range(1025)]
        self.refused(request_bytes(inputs=inputs), 413, "too-large")

    def test_2161_steps(self):
        self.refused(request_bytes(inputs=[series("long", [1.0] * 2161)]), 413, "too-large", "long")

    def test_body_over_32_mb_is_refused_before_parsing(self):
        # Not JSON at all: a parse would answer 400, the size check answers 413 first.
        self.refused(b"x" * (LIMITS["body_bytes"] + 1), 413, "too-large")


class Invalid(Refused):
    def test_four_values(self):
        self.refused(request_bytes(inputs=[series("ok"), series("short", [1, 2, 3, 4])]), 400, "invalid", "short")

    def test_nan_and_infinity_literals(self):
        for literal in ("NaN", "Infinity", "-Infinity"):
            raw = ('{"inputs":[{"item_id":"a","target":[1,2,3,4,%s]}],"parameters":{"prediction_length":24}}' % literal).encode()
            self.refused(raw, 400, "invalid")

    def test_a_number_too_large_for_a_float(self):
        raw = b'{"inputs":[{"item_id":"a","target":[1,2,3,4,1e999]}],"parameters":{"prediction_length":24}}'
        self.refused(raw, 400, "invalid", "a")

    def test_string_null_and_boolean_values(self):
        for value in ("0.1", None, True, [0.1], {}):
            self.refused(request_bytes(inputs=[series("a", [1, 2, 3, 4, value])]), 400, "invalid", "a")

    def test_prediction_length_0_and_169(self):
        for length in (0, 169, -1, 1.5, "24", None, True):
            self.refused(request_bytes(parameters={"prediction_length": length}), 400, "invalid")

    def test_quantiles_0_1_and_above(self):
        for levels in ([0], [1], [1.5], [-0.1], [0.5, "0.9"], [], "0.5", [0.5, 0.5], [True]):
            self.refused(request_bytes(parameters={"quantile_levels": levels}), 400, "invalid")

    def test_ten_quantiles(self):
        levels = [round(0.05 * i, 2) for i in range(1, 11)]
        self.refused(request_bytes(parameters={"quantile_levels": levels}), 400, "invalid")
        parse_request(request_bytes(parameters={"quantile_levels": levels[:9]}))

    def test_batch_size_and_freq(self):
        for size in (0, 1025, 1.5, "256", True):
            self.refused(request_bytes(parameters={"batch_size": size}), 400, "invalid")
        self.refused(request_bytes(parameters={"freq": "1d"}), 400, "invalid")

    def test_same_item_id_twice(self):
        self.refused(request_bytes(inputs=[series("a"), series("a")]), 400, "invalid", "a")

    def test_item_id_must_be_a_short_text(self):
        for item_id in ("", 7, None, "x" * 257):
            self.refused(request_bytes(inputs=[{"item_id": item_id, "target": STEPS}]), 400, "invalid")

    def test_empty_inputs(self):
        self.refused(request_bytes(inputs=[]), 400, "invalid")

    def test_wrong_shapes(self):
        tail = b',"parameters":{"prediction_length":24}}'
        for raw, item_id in (
            (b"[]", None),
            (b'"text"', None),
            (b'{"parameters":{"prediction_length":24}}', None),
            (b'{"inputs":{}' + tail, None),
            (b'{"inputs":[1]' + tail, None),
            (b'{"inputs":[{"item_id":"a"}]' + tail, "a"),
            (b'{"inputs":[{"item_id":"a","target":"x"}]' + tail, "a"),
            (b'{"inputs":[{"item_id":"a","target":[1,2,3,4,5],"start":5}]' + tail, "a"),
            (b'{"inputs":[{"item_id":"a","target":[1,2,3,4,5]}]}', None),
            (b'{"inputs":[{"item_id":"a","target":[1,2,3,4,5]}],"parameters":[]}', None),
        ):
            self.refused(raw, 400, "invalid", item_id)

    def test_body_that_is_not_json(self):
        for raw in (b"", b"not json", b"\xff\xfe", b'{"inputs":'):
            self.refused(raw, 400, "invalid")


if __name__ == "__main__":
    unittest.main()
