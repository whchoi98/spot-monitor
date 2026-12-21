import importlib.util
import unittest

from pipeline import Chronos, OutOfMemory

HAVE_PANDAS = importlib.util.find_spec("pandas") is not None and importlib.util.find_spec("numpy") is not None


class FakeOom(Exception):
    pass


class FakeCuda:
    def __init__(self):
        self.emptied = 0

    def is_available(self):
        return False

    def empty_cache(self):
        self.emptied += 1


class FakeTorch:
    OutOfMemoryError = FakeOom

    def __init__(self):
        self.cuda = FakeCuda()


class FakeInner:
    """Answers like Chronos3Pipeline.predict_df: one row per item and step, a column per level."""

    def __init__(self, reverse=False, fail=None, drop=0):
        self.calls = []
        self.reverse = reverse
        self.fail = fail
        self.drop = drop

    def predict_df(self, df, **kwargs):
        import pandas

        self.calls.append((df, kwargs))
        if self.fail is not None:
            raise self.fail
        steps = kwargs["prediction_length"]
        frames = []
        for item, group in df.groupby("item_id", sort=False):
            last = group["target"].iloc[-1]
            stamps = pandas.date_range(group["timestamp"].iloc[-1] + pandas.Timedelta(hours=1), periods=steps, freq="h")
            frame = pandas.DataFrame({"item_id": item, "timestamp": stamps, "target_name": "target", "predictions": last})
            for level in kwargs["quantile_levels"]:
                frame[str(level)] = [last * (1 + level) + step for step in range(steps)]
            frames.append(frame)
        if self.reverse:
            frames.reverse()
        out = pandas.concat(frames, ignore_index=True)
        return out.iloc[: len(out) - self.drop] if self.drop else out


@unittest.skipUnless(HAVE_PANDAS, "pandas and numpy are needed (they are in the serving image)")
class Predict(unittest.TestCase):
    CONTEXTS = [[1.0, 2.0, 3.0, 4.0, 5.0], [10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0]]

    def test_frame_sent_to_the_model(self):
        inner = FakeInner()
        Chronos(inner, "cpu", FakeTorch()).predict(self.CONTEXTS, 3, [0.1, 0.5, 0.9], 64)
        df, kwargs = inner.calls[0]
        self.assertEqual(list(df.columns), ["item_id", "timestamp", "target"])
        self.assertEqual(len(df), 12)
        self.assertEqual(df["target"].tolist(), self.CONTEXTS[0] + self.CONTEXTS[1])
        self.assertEqual(df["item_id"].tolist(), [0] * 5 + [1] * 7)
        ends = set()
        for _, group in df.groupby("item_id"):
            gaps = group["timestamp"].diff().dropna().unique()
            self.assertEqual([gap.total_seconds() for gap in gaps], [3600.0])
            ends.add(group["timestamp"].iloc[-1])
        self.assertEqual(len(ends), 1)
        self.assertEqual(
            kwargs,
            {
                "prediction_length": 3,
                "quantile_levels": [0.1, 0.5, 0.9],
                "id_column": "item_id",
                "timestamp_column": "timestamp",
                "target": "target",
                "batch_size": 64,
                "freq": "h",
            },
        )

    def test_rows_come_back_in_request_order(self):
        for reverse in (False, True):
            rows = Chronos(FakeInner(reverse=reverse), "cpu", FakeTorch()).predict(self.CONTEXTS, 3, [0.1, 0.9], 64)
            self.assertEqual(len(rows), 2)
            self.assertEqual(rows[0], [[5.5, 6.5, 7.5], [9.5, 10.5, 11.5]])
            self.assertEqual(rows[1], [[77.0, 78.0, 79.0], [133.0, 134.0, 135.0]])
            self.assertIsInstance(rows[0][0][0], float)

    def test_out_of_memory_is_translated_and_the_cache_is_emptied(self):
        torch = FakeTorch()
        with self.assertRaises(OutOfMemory):
            Chronos(FakeInner(fail=FakeOom("CUDA out of memory")), "cuda", torch).predict(self.CONTEXTS, 3, [0.5], 64)
        self.assertEqual(torch.cuda.emptied, 1)

    def test_other_errors_pass_through(self):
        with self.assertRaises(ValueError):
            Chronos(FakeInner(fail=ValueError("bad frame")), "cpu", FakeTorch()).predict(self.CONTEXTS, 3, [0.5], 64)

    def test_a_result_with_missing_rows_is_an_error(self):
        with self.assertRaises(RuntimeError):
            Chronos(FakeInner(drop=1), "cpu", FakeTorch()).predict(self.CONTEXTS, 3, [0.5], 64)


class Stats(unittest.TestCase):
    def test_without_a_gpu(self):
        stats = Chronos(FakeInner(), "cpu", FakeTorch()).stats()
        self.assertEqual(stats, {"device": "cpu", "gpu": {"name": "none", "memory_total_mb": 0, "memory_peak_mb": 0}})


if __name__ == "__main__":
    unittest.main()
