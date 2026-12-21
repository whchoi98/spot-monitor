"""Helpers of the serving tests: the contract files and a pipeline that needs no model."""
import json
import os
import threading
import time

import server

# The server's log lines are kept here instead of going to the test output.
LOGGED = []
server.log = lambda event, **fields: LOGGED.append((event, fields))

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def contract_bytes(name):
    with open(os.path.join(ROOT, "contract", name), "rb") as f:
        return f.read()


def contract(name):
    return json.loads(contract_bytes(name).decode("utf-8"))


def request_bytes(inputs=None, parameters=None, **top):
    """A request body like the contract's, with parts replaced."""
    body = contract("predict-request.json")
    if inputs is not None:
        body["inputs"] = inputs
    if parameters is not None:
        body["parameters"] = dict(body["parameters"], **parameters)
    body.update(top)
    return json.dumps(body).encode("utf-8")


class FakePipeline:
    """Last value x 0.95, x 1, x 1.08 at every step: the rule of the collector's fakeEngine."""

    FACTORS = {0.1: 0.95, 0.5: 1.0, 0.9: 1.08}

    def __init__(self, fail=None, delay=0.0, bad=()):
        self.calls = []
        self.fail = fail
        self.delay = delay
        self.bad = set(bad)
        self.active = 0
        self.most_active = 0
        self._count = threading.Lock()

    def predict(self, contexts, prediction_length, quantile_levels, batch_size):
        with self._count:
            self.active += 1
            self.most_active = max(self.most_active, self.active)
        try:
            self.calls.append((contexts, prediction_length, quantile_levels, batch_size))
            if self.delay:
                time.sleep(self.delay)
            if self.fail is not None:
                raise self.fail
            rows = []
            for i, context in enumerate(contexts):
                last = float("nan") if i in self.bad else context[-1]
                rows.append([[last * self.FACTORS.get(q, 1.0)] * prediction_length for q in quantile_levels])
            return rows
        finally:
            with self._count:
                self.active -= 1

    def stats(self):
        return {"device": "fake", "gpu": {"name": "none", "memory_total_mb": 0, "memory_peak_mb": 0}}
