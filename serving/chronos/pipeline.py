"""The model behind /predict.

A pipeline is any object with
  predict(contexts, prediction_length, quantile_levels, batch_size) -> list
      numbers ordered [series][quantile][step], one entry per context in request order
  stats() -> dict
      {"device": ..., "gpu": {"name", "memory_total_mb", "memory_peak_mb"}}

torch, pandas, numpy and chronos are imported only inside functions, so the server and its tests
load without them.
"""
from __future__ import annotations


class OutOfMemory(Exception):
    """The batch did not fit in GPU memory. The server answers 413 and the caller halves the batch."""


class Chronos:
    """Chronos3Pipeline.predict_df behind the pipeline interface."""

    def __init__(self, inner, device, torch):
        self._inner = inner
        self._device = device
        self._torch = torch

    def predict(self, contexts, prediction_length, quantile_levels, batch_size):
        import numpy
        import pandas

        torch = self._torch
        count = len(contexts)
        lengths = [len(context) for context in contexts]
        # Every series ends at the same hour. The model reads values and their order: the dates
        # only have to be evenly spaced, so the real start times are not needed.
        end = numpy.datetime64("2000-01-01T00", "h")
        offsets = numpy.concatenate([numpy.arange(length) - (length - 1) for length in lengths])
        frame = pandas.DataFrame(
            {
                "item_id": numpy.repeat(numpy.arange(count), lengths),
                "timestamp": (end + offsets.astype("timedelta64[h]")).astype("datetime64[ns]"),
                "target": numpy.concatenate([numpy.asarray(context, dtype="float64") for context in contexts]),
            }
        )
        out_of_memory = getattr(torch, "OutOfMemoryError", None) or torch.cuda.OutOfMemoryError
        try:
            out = self._inner.predict_df(
                frame,
                prediction_length=prediction_length,
                quantile_levels=list(quantile_levels),
                id_column="item_id",
                timestamp_column="timestamp",
                target="target",
                batch_size=batch_size,
                freq="h",
            )
        except out_of_memory as error:
            torch.cuda.empty_cache()
            raise OutOfMemory(str(error)) from None

        if len(out) != count * prediction_length:
            raise RuntimeError("the model returned %d rows for %d series" % (len(out), count))
        # One row per item and step, items in one block each. The id of each block says which
        # request series it is, so the answer does not depend on the order the model returns.
        order = out["item_id"].to_numpy()[::prediction_length]
        columns = [
            out[str(level)].to_numpy(dtype="float64").reshape(count, prediction_length) for level in quantile_levels
        ]
        rows = [None] * count
        for block, item in enumerate(order):
            rows[int(item)] = [column[block].tolist() for column in columns]
        if any(row is None for row in rows):
            raise RuntimeError("the model did not return every series")
        return rows

    def stats(self):
        torch = self._torch
        gpu = {"name": "none", "memory_total_mb": 0, "memory_peak_mb": 0}
        if str(self._device).startswith("cuda") and torch.cuda.is_available():
            properties = torch.cuda.get_device_properties(0)
            gpu = {
                "name": properties.name,
                "memory_total_mb": properties.total_memory // 1048576,
                # Reserved, not allocated: what the process holds on the card, as nvidia-smi shows it.
                "memory_peak_mb": torch.cuda.max_memory_reserved(0) // 1048576,
            }
        return {"device": self._device, "gpu": gpu}


def load_pipeline(model_dir: str, device: str):
    """Loads the model from a local folder. The text embedding model named in the model's config
    loads only when a request carries text, which this server never sends."""
    import torch
    from chronos import Chronos3Pipeline

    inner = Chronos3Pipeline.from_pretrained(model_dir, device_map=device)
    return Chronos(inner, device, torch)
