"""Checks a /predict request before the model sees it. Standard library only.

The request and response shapes are fixed by contract/predict-request.json and
contract/predict-response.json, which the collector's tests read as well.
"""
from __future__ import annotations

import json
import math

LIMITS = {
    "series": 1024,
    "min_steps": 5,
    "max_steps": 2160,
    "prediction_length": 168,
    "quantiles": 9,
    "body_bytes": 33554432,
}

DEFAULT_QUANTILES = [0.1, 0.5, 0.9]
DEFAULT_BATCH_SIZE = 256
MAX_BATCH_SIZE = 1024
MAX_ID_LENGTH = 256
FREQUENCIES = ("1h", "h")


class RequestError(Exception):
    """A request the server answers without calling the model."""

    def __init__(self, status, code, message, item_id=None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.item_id = item_id


class PredictRequest:
    __slots__ = ("item_ids", "contexts", "prediction_length", "quantile_levels", "batch_size")

    def __init__(self, item_ids, contexts, prediction_length, quantile_levels, batch_size):
        self.item_ids = item_ids
        self.contexts = contexts
        self.prediction_length = prediction_length
        self.quantile_levels = quantile_levels
        self.batch_size = batch_size


def _invalid(message, item_id=None):
    return RequestError(400, "invalid", message, item_id)


def _too_large(message, item_id=None):
    return RequestError(413, "too-large", message, item_id)


def _constant(name):
    # json.loads accepts NaN, Infinity and -Infinity unless this hook refuses them.
    raise ValueError(name)


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _finite(value):
    """The value as a finite float, or None."""
    if not _is_number(value):
        return None
    try:
        number = float(value)
    except OverflowError:
        return None
    return number if math.isfinite(number) else None


def _parameters(raw):
    if not isinstance(raw, dict):
        raise _invalid("parameters must be an object with prediction_length")

    length = raw.get("prediction_length")
    if not _is_int(length) or not 1 <= length <= LIMITS["prediction_length"]:
        raise _invalid("prediction_length must be a whole number from 1 to %d" % LIMITS["prediction_length"])

    levels = raw.get("quantile_levels", DEFAULT_QUANTILES)
    if not isinstance(levels, list) or not 1 <= len(levels) <= LIMITS["quantiles"]:
        raise _invalid("quantile_levels must be a list of 1 to %d numbers" % LIMITS["quantiles"])
    quantiles = []
    for level in levels:
        number = _finite(level)
        if number is None or not 0 < number < 1:
            raise _invalid("each quantile level must be a number above 0 and below 1")
        if number in quantiles:
            raise _invalid("quantile_levels must not repeat a level")
        quantiles.append(number)

    batch = raw.get("batch_size", DEFAULT_BATCH_SIZE)
    if not _is_int(batch) or not 1 <= batch <= MAX_BATCH_SIZE:
        raise _invalid("batch_size must be a whole number from 1 to %d" % MAX_BATCH_SIZE)

    if raw.get("freq", FREQUENCIES[0]) not in FREQUENCIES:
        raise _invalid("freq must be 1h: the server forecasts hourly series only")

    return length, quantiles, batch


def _series(raw, seen):
    if not isinstance(raw, dict):
        raise _invalid("each input must be an object with item_id and target")
    item_id = raw.get("item_id")
    if not isinstance(item_id, str) or not 0 < len(item_id) <= MAX_ID_LENGTH:
        raise _invalid("item_id must be a text of 1 to %d characters" % MAX_ID_LENGTH)
    if item_id in seen:
        raise _invalid("item_id appears twice", item_id)

    target = raw.get("target")
    if not isinstance(target, list):
        raise _invalid("target must be a list of numbers", item_id)
    if len(target) > LIMITS["max_steps"]:
        raise _too_large("target has more than %d steps" % LIMITS["max_steps"], item_id)
    if len(target) < LIMITS["min_steps"]:
        raise _invalid("target has fewer than %d steps" % LIMITS["min_steps"], item_id)
    context = []
    for value in target:
        number = _finite(value)
        if number is None:
            raise _invalid("target must hold finite numbers only", item_id)
        context.append(number)

    if "start" in raw and not isinstance(raw["start"], str):
        raise _invalid("start must be an ISO 8601 text", item_id)
    return item_id, context


def parse_request(raw: bytes) -> PredictRequest:
    """The checked request, or RequestError. The size is checked before the body is parsed."""
    if len(raw) > LIMITS["body_bytes"]:
        raise _too_large("the body is larger than %d bytes" % LIMITS["body_bytes"])
    try:
        body = json.loads(raw.decode("utf-8"), parse_constant=_constant)
    except (ValueError, RecursionError):
        raise _invalid("the body is not JSON (NaN and Infinity are not accepted)") from None
    if not isinstance(body, dict):
        raise _invalid("the body must be an object with inputs and parameters")

    inputs = body.get("inputs")
    if not isinstance(inputs, list) or not inputs:
        raise _invalid("inputs must be a list with at least one series")
    if len(inputs) > LIMITS["series"]:
        raise _too_large("inputs has more than %d series" % LIMITS["series"])

    length, quantiles, batch = _parameters(body.get("parameters"))

    item_ids = []
    contexts = []
    seen = set()
    for item in inputs:
        item_id, context = _series(item, seen)
        seen.add(item_id)
        item_ids.append(item_id)
        contexts.append(context)
    return PredictRequest(item_ids, contexts, length, quantiles, batch)
