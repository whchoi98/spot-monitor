import json
import os
import re
import subprocess
import sys
import unittest

from tests import ROOT, contract


class ContractFiles(unittest.TestCase):
    def test_request_shape(self):
        request = contract("predict-request.json")
        self.assertEqual(sorted(request), ["inputs", "parameters"])
        self.assertEqual(
            request["parameters"],
            {"prediction_length": 168, "freq": "1h", "quantile_levels": [0.1, 0.5, 0.9], "batch_size": 256},
        )
        for item in request["inputs"]:
            self.assertEqual(sorted(item), ["item_id", "start", "target"])
            self.assertRegex(item["start"], r"^\d{4}-\d\d-\d\dT\d\d:00:00\.000Z$")

    def test_response_has_a_prediction_per_request_item(self):
        request = contract("predict-request.json")
        response = contract("predict-response.json")
        self.assertEqual(sorted(response), ["model", "predictions"])
        self.assertRegex(response["model"], r"^chronos-3-(base|large)@[0-9a-f]{8}$")
        self.assertEqual(
            [p["item_id"] for p in response["predictions"]], [i["item_id"] for i in request["inputs"]]
        )
        for prediction in response["predictions"]:
            self.assertEqual(sorted(prediction), ["item_id", "quantiles"])
            self.assertEqual(sorted(prediction["quantiles"]), ["0.1", "0.5", "0.9"])
            for values in prediction["quantiles"].values():
                self.assertEqual(len(values), 168)

    def test_response_follows_the_fake_rule(self):
        request = contract("predict-request.json")
        response = contract("predict-response.json")
        for item, prediction in zip(request["inputs"], response["predictions"]):
            last = item["target"][-1]
            for level, factor in (("0.1", 0.95), ("0.5", 1.0), ("0.9", 1.08)):
                self.assertEqual(prediction["quantiles"][level], [last * factor] * 168)


class Imports(unittest.TestCase):
    def test_heavy_modules_are_not_imported_at_module_level(self):
        code = (
            "import sys, server, validate, model_store, pipeline; "
            "print(','.join(m for m in ('torch', 'pandas', 'numpy', 'chronos', 'boto3') if m in sys.modules))"
        )
        done = subprocess.run([sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout.strip(), "")


class Models(unittest.TestCase):
    def test_both_revisions_are_40_hex_characters(self):
        with open(os.path.join(ROOT, "models.json")) as f:
            models = json.load(f)
        self.assertEqual(sorted(models), ["base", "large"])
        for size, model in models.items():
            self.assertEqual(sorted(model), ["name", "repo", "revision"])
            self.assertEqual(model["name"], "chronos-3-" + size)
            self.assertEqual(model["repo"], "amazon/chronos-3-" + size)
            self.assertTrue(re.match(r"^[0-9a-f]{40}$", model["revision"]), model["revision"])
        self.assertEqual(contract("predict-response.json")["model"], "chronos-3-base@" + models["base"]["revision"][:8])


if __name__ == "__main__":
    unittest.main()
