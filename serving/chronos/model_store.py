"""Copies the model files from the model bucket to a local folder. Standard library only.

The copy in the bucket is models/<name>/<revision>/ with config.json, model.safetensors and an
empty _COMPLETE written last, so a half-finished copy is never loaded.
"""
from __future__ import annotations

import os

MODEL_FILES = ("config.json", "model.safetensors")
MARKER = "_COMPLETE"


def _folder(prefix):
    folder = prefix if prefix.endswith("/") else prefix + "/"
    parts = folder[:-1].split("/")
    if not folder[:-1] or folder.startswith("/") or any(part in ("", ".", "..") for part in parts):
        raise RuntimeError("the model prefix is not a plain folder path")
    return folder


def _listed(s3, bucket, folder):
    keys = []
    request = {"Bucket": bucket, "Prefix": folder}
    while True:
        page = s3.list_objects_v2(**request)
        keys.extend(item["Key"] for item in page.get("Contents", []))
        if not page.get("IsTruncated"):
            return keys
        request["ContinuationToken"] = page["NextContinuationToken"]


def fetch_model(s3, bucket: str, prefix: str, dest: str) -> list:
    """Writes config.json and model.safetensors to dest and returns their paths.

    Raises RuntimeError, and writes nothing, when the copy has no _COMPLETE marker, lacks a model
    file, or the listing holds a key outside the folder.
    """
    folder = _folder(prefix)
    keys = _listed(s3, bucket, folder)
    for key in keys:
        if not key.startswith(folder) or ".." in key.split("/"):
            raise RuntimeError("the model listing holds a key outside %s" % folder)
    names = {key[len(folder):] for key in keys}
    if MARKER not in names:
        raise RuntimeError("the model copy %s has no %s marker: the copy is not finished" % (folder, MARKER))
    missing = [name for name in MODEL_FILES if name not in names]
    if missing:
        raise RuntimeError("the model copy %s lacks %s" % (folder, ", ".join(missing)))

    os.makedirs(dest, exist_ok=True)
    written = []
    for name in MODEL_FILES:
        path = os.path.join(dest, name)
        partial = path + ".part"
        try:
            s3.download_file(bucket, folder + name, partial)
            os.replace(partial, path)
        except BaseException:
            if os.path.exists(partial):
                os.remove(partial)
            raise
        written.append(path)
    return written
