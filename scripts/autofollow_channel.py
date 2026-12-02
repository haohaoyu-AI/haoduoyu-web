"""Reconcile an isolated channel from the live build and verified CI receipts."""
import fcntl
import io
import json
import os
import re
import tempfile
import zipfile
from datetime import timedelta

from autofollow_package import canonical, digest

HASH = re.compile("[a-f0-9]{64}")
REPOS = ("haoduoyu-web", "haoduoyu-android", "haoduoyu-desktop")


def verified_object(objects, expected, suffix):
    if not HASH.fullmatch(expected):
        raise ValueError("invalid digest")
    raw = (objects / (expected + suffix)).read_bytes()
    if digest(raw) != expected:
        raise ValueError("damaged immutable object")
    return raw


def reconcile(channel, objects, live_digest, receipts, now, *, rollback=False):
    """receipts are obtained by the caller from the three trusted CI workflows."""
    manifest = json.loads(verified_object(objects, live_digest, ".json"))
    archive = verified_object(objects, manifest["archiveSha256"], ".zip")
    if len(archive) != manifest["archiveBytes"]:
        raise ValueError("incorrect archive length")
    with zipfile.ZipFile(io.BytesIO(archive)) as package:
        files = manifest["files"]
        names = [entry["path"] for entry in files]
        if package.namelist() != names or len(set(names)) != len(names) or manifest["entry"] not in names:
            raise ValueError("unexpected archive inventory")
        for entry in files:
            data = package.read(entry["path"])
            if digest(data) != entry["sha256"] or len(data) != entry["bytes"]:
                raise ValueError("incorrect resource")
    channel.mkdir(parents=True, exist_ok=True)
    path = channel / "pointer.json"
    with (channel / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        previous = json.loads(path.read_bytes()) if path.exists() else {}
        if not all(receipts.get(repo) == {"digest": live_digest, "result": "success"} for repo in REPOS):
            return "waiting"
        if rollback and not (channel / ("accepted-" + live_digest)).exists():
            raise ValueError("rollback target was never accepted")
        if previous.get("manifestSha256") == live_digest and previous["expiresAt"] > (now + timedelta(days=1)).isoformat():
            return "current"
        pointer = {"channel": channel.name, "sequence": previous.get("sequence", 0) + 1,
                   "manifestSha256": live_digest, "archiveSha256": manifest["archiveSha256"],
                   "commit": manifest["commit"], "issuedAt": now.isoformat(),
                   "expiresAt": (now + timedelta(days=7)).isoformat()}
        with tempfile.NamedTemporaryFile(dir=channel, delete=False) as temp:
            temp.write(canonical(pointer))
            temp.flush()
            os.fsync(temp.fileno())
        os.replace(temp.name, path)
        (channel / ("accepted-" + live_digest)).touch()
        return "published"
