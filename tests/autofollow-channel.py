"""Exercise two actual website archives and late receipts on a local test channel."""
import json
import shutil
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from autofollow_package import build
from autofollow_channel import REPOS, reconcile

with tempfile.TemporaryDirectory() as tmp:
    objects = Path(tmp) / "objects"
    channel = Path(tmp) / "isolated"
    now = datetime.now(timezone.utc)
    a = build(ROOT / "public", objects, "a"*40, now.isoformat())
    # Exercise a real offline resource change that is outside the browser SW cache.
    other = Path(tmp) / "public-b"
    shutil.copytree(ROOT / "public", other)
    shutil.copy(other / "icon-512.png", other / "icon-192.png")
    b = build(other, objects, "b"*40, now.isoformat())
    def archive(version):
        return json.loads((objects / (version + ".json")).read_bytes())["archiveSha256"]
    assert archive(a) != archive(b)
    def receipts(d):
        return {repo: {"digest": d, "result": "success"} for repo in REPOS}
    def publish(d, results, **opts):
        return reconcile(channel, objects, d, results, now, **opts)
    def state():
        p = json.loads((channel / "pointer.json").read_bytes())
        return (p["sequence"], p["manifestSha256"])
    assert publish(a, receipts(a)) == "published" and state() == (1, a)
    assert publish(b, receipts(a)) == "waiting" and state() == (1, a)
    assert publish(b, receipts(b)) == "published" and state() == (2, b)
    assert publish(a, receipts(a), rollback=True) == "published" and state() == (3, a)
    (objects / (b + ".json")).write_bytes(b"corrupt")
    try:
        publish(b, receipts(b))
    except ValueError:
        assert state() == (3, a)
    else:
        raise AssertionError("channel accepted corrupt manifest")
    print("isolated channel: A 1, late B 2, rollback A 3, damaged manifest rejected")
