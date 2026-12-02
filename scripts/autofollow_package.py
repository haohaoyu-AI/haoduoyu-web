"""Build the native shell from the exact bytes emitted by the website build."""
import argparse
import hashlib
import io
import json
import re
import subprocess
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]*")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def canonical(data):
    return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def write_object(output, suffix, data):
    path = output / (digest(data) + suffix)
    if path.exists() and path.read_bytes() != data:
        raise ValueError(f"damaged immutable object: {path.name}")
    if not path.exists():
        path.write_bytes(data)
    return digest(data)


def build(public, output, commit, built_at):
    worker = (public / "sw.js").read_text()
    config = json.loads(worker.split("/* HAODUOYU_SHELL_START */")[1].split("/* HAODUOYU_SHELL_END */")[0])
    files = {}
    for asset in config["assets"]:
        name = "index.html" if asset["url"] == "/" else asset["url"].removeprefix("/")
        if not NAME.fullmatch(name) or name in files or name == "sw.js":
            raise ValueError(f"invalid shell asset {name}")
        data = (public / name).read_bytes()
        if digest(data) != asset["sha256"]:
            raise ValueError(f"stale website build: {name}")
        files[name] = data
    for icon in json.loads(files["manifest.webmanifest"])["icons"]:
        name = icon["src"].removeprefix("/")
        if not NAME.fullmatch(name) or Path(name).suffix not in {".png", ".svg"}:
            raise ValueError("invalid manifest icon")
        files[name] = (public / name).read_bytes()
    for path in public.iterdir():
        if path.suffix in {".woff", ".woff2", ".ttf", ".png", ".svg", ".webp"}:
            files[path.name] = path.read_bytes()
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as package:
        for name, data in sorted(files.items()):
            package.writestr(zipfile.ZipInfo(name), data, compress_type=zipfile.ZIP_DEFLATED)
    output.mkdir(parents=True, exist_ok=True)
    archive_data = archive.getvalue()
    manifest = {
        "contract": json.loads((ROOT / "contracts/autofollow/host-v1.json").read_bytes()),
        "apiRoutes": json.loads((ROOT / "contracts/autofollow/routes-v1.json").read_bytes()),
        "commit": commit, "builtAt": built_at, "entry": "index.html",
        "archiveSha256": write_object(output, ".zip", archive_data),
        "archiveBytes": len(archive_data),
        "files": [{"path": name, "bytes": len(data), "sha256": digest(data)}
                  for name, data in sorted(files.items())]
    }
    return write_object(output, ".json", canonical(manifest))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    commit, built_at = subprocess.check_output(
        ["git", "show", "-s", "--format=%H%n%cI", "HEAD"], cwd=ROOT, text=True).splitlines()
    print(build(ROOT / "public", args.output, commit, built_at))
