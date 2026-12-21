import os
import tempfile
import unittest

from model_store import fetch_model

PREFIX = "models/chronos-3-base/b65dbfd2bd25406babf520e5da5a13a5e94beca2/"


class FakeS3:
    def __init__(self, keys, page=1000):
        self.keys = list(keys)
        self.page = page
        self.downloads = []
        self.lists = []

    def list_objects_v2(self, **kwargs):
        self.lists.append(kwargs)
        start = int(kwargs.get("ContinuationToken", "0"))
        chunk = self.keys[start : start + self.page]
        out = {"Contents": [{"Key": key} for key in chunk], "IsTruncated": start + self.page < len(self.keys)}
        if out["IsTruncated"]:
            out["NextContinuationToken"] = str(start + self.page)
        return out

    def download_file(self, bucket, key, filename):
        self.downloads.append((bucket, key))
        with open(filename, "wb") as f:
            f.write(("bytes of " + key).encode())


def complete(prefix=PREFIX):
    return [prefix + "_COMPLETE", prefix + "config.json", prefix + "model.safetensors"]


class FetchModel(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dest = os.path.join(self.tmp.name, "models")

    def tearDown(self):
        self.tmp.cleanup()

    def test_writes_the_two_files(self):
        s3 = FakeS3(complete())
        written = fetch_model(s3, "bucket", PREFIX, self.dest)
        self.assertEqual(sorted(os.listdir(self.dest)), ["config.json", "model.safetensors"])
        self.assertEqual(sorted(written), [os.path.join(self.dest, n) for n in ("config.json", "model.safetensors")])
        self.assertEqual(sorted(s3.downloads), [("bucket", PREFIX + "config.json"), ("bucket", PREFIX + "model.safetensors")])
        with open(os.path.join(self.dest, "config.json"), "rb") as f:
            self.assertEqual(f.read(), ("bytes of " + PREFIX + "config.json").encode())
        self.assertEqual(s3.lists[0]["Bucket"], "bucket")
        self.assertEqual(s3.lists[0]["Prefix"], PREFIX)

    def test_a_prefix_without_the_trailing_slash_is_the_same_folder(self):
        s3 = FakeS3(complete())
        fetch_model(s3, "bucket", PREFIX.rstrip("/"), self.dest)
        self.assertEqual(s3.lists[0]["Prefix"], PREFIX)
        self.assertEqual(len(s3.downloads), 2)

    def test_a_listing_in_pages_is_read_to_the_end(self):
        s3 = FakeS3(complete(), page=1)
        fetch_model(s3, "bucket", PREFIX, self.dest)
        self.assertEqual(len(s3.lists), 3)
        self.assertEqual(len(s3.downloads), 2)

    def test_without_the_marker_nothing_is_written(self):
        s3 = FakeS3([PREFIX + "config.json", PREFIX + "model.safetensors"])
        with self.assertRaises(RuntimeError) as caught:
            fetch_model(s3, "bucket", PREFIX, self.dest)
        self.assertIn("_COMPLETE", str(caught.exception))
        self.assertNotIn("bucket", str(caught.exception))
        self.assertEqual(s3.downloads, [])
        self.assertFalse(os.path.exists(self.dest) and os.listdir(self.dest))

    def test_a_missing_model_file_is_an_error(self):
        s3 = FakeS3([PREFIX + "_COMPLETE", PREFIX + "config.json"])
        with self.assertRaises(RuntimeError):
            fetch_model(s3, "bucket", PREFIX, self.dest)
        self.assertEqual(s3.downloads, [])

    def test_keys_outside_the_prefix_are_refused(self):
        for extra in ("other/config.json", "models/chronos-3-base/_COMPLETE"):
            s3 = FakeS3(complete() + [extra])
            with self.assertRaises(RuntimeError):
                fetch_model(s3, "bucket", PREFIX, self.dest)
            self.assertEqual(s3.downloads, [])

    def test_keys_and_prefixes_with_dot_dot_are_refused(self):
        s3 = FakeS3(complete() + [PREFIX + "../../etc/passwd"])
        with self.assertRaises(RuntimeError):
            fetch_model(s3, "bucket", PREFIX, self.dest)
        self.assertEqual(s3.downloads, [])
        for prefix in ("models/../secret/", "../models/", "/models/x/", ""):
            s3 = FakeS3(complete(prefix if prefix.endswith("/") else prefix + "/"))
            with self.assertRaises(RuntimeError):
                fetch_model(s3, "bucket", prefix, self.dest)
            self.assertEqual(s3.downloads, [])

    def test_a_failed_download_leaves_no_partial_file(self):
        class Failing(FakeS3):
            def download_file(self, bucket, key, filename):
                with open(filename, "wb") as f:
                    f.write(b"half")
                raise OSError("connection reset")

        with self.assertRaises(OSError):
            fetch_model(Failing(complete()), "bucket", PREFIX, self.dest)
        self.assertEqual(os.listdir(self.dest), [])


if __name__ == "__main__":
    unittest.main()
