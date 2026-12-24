"""Offline only. Run in the private, encrypted read-back directory."""
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from migrate import UUID, digest, require, schema, sha


def verify(data, manifest):
    m = manifest
    require(m["sha256"] == sha(data) and m["before"] == m["after"])
    require(isinstance(m["before"], str) and m["before"] and type(m["ledger"]) is bool)
    require(re.fullmatch("[a-f0-9]{32}", m["account"]) and re.fullmatch(UUID, m["database"]))
    require(type(m["issued"]) is int and 0 <= time.time() - m["issued"] <= 7200)
    with sqlite3.connect(":memory:") as db:
        db.execute("PRAGMA temp_store=MEMORY")
        db.execute("PRAGMA foreign_keys=OFF")
        db.setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, 0)
        db.executescript(data.decode())
        require(not db.in_transaction)
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)])
        require(not db.execute("PRAGMA foreign_key_check").fetchall())
        tables = schema(lambda sql: db.execute(sql).fetchall(), m["ledger"])
        counts = {t: db.execute(f'SELECT count(*) FROM "{t}"').fetchone()[0] for t in tables}
        require(len(counts) == 56 and counts == m["counts"] and sum(counts.values()) > 0)
    target = digest([m["account"], m["database"]])
    backup = digest([m["sha256"], sorted(counts.items())])
    return dict(target=target, backup=backup, issued=m["issued"], ledger=m["ledger"],
                snapshot=digest([target, m["before"], backup, m["issued"], m["ledger"]]))


def private(path):
    info = path.lstat()
    require(info.st_uid == os.getuid() and info.st_mode & 0o077 == 0)
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
    return path.read_bytes()


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 1 and "CI" not in os.environ and "GITHUB_ACTIONS" not in os.environ)
        require(Path.cwd().stat().st_mode & 0o077 == 0)
        receipt = verify(private(Path("full.sql")), json.loads(private(Path("source.json"))))
    except Exception:
        sys.exit("Private restore failed.")
    print(json.dumps(receipt))
