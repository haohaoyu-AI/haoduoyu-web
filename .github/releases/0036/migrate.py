"""Single-use 0036. No command arguments, generic SQL transport or release rights."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time

REPO = "haohaoyu-AI/haoduoyu-web"
FLOW = ".github/workflows/once-0036.yml"
BASE = "c371d1f74b3a30dd709beb8cce331794aa52124c"
HEAD = "1722d53cce8e3f5929944e95ed2e1709450d867e"
TREE = "24884bcd5f19571f85a99bd17c32e0c6f7b4343c"
DDL = "63f0ad1b7d14b19f5ec539c8f12f0b2ea059a531206a338c416b5cc79b3a28f2"
SCHEMA = "b6acb82c52f37fc51210396f953c755e8d6eaba54896b3dd060f0f5077f3352f"
NAME = "0036_buddy_chat.sql"
TABLE = "matrix_buddy_chat"
DIR = Path(__file__).resolve().parent
CATALOG = ("SELECT type,name,tbl_name,sql FROM sqlite_master "
           "WHERE tbl_name NOT IN ('_cf_KV','sqlite_sequence','sqlite_stat1','sqlite_stat4') ORDER BY name")
LEDGER = "SELECT id,name FROM d1_migrations ORDER BY id"
REGISTER = "INSERT INTO d1_migrations(name) VALUES ('0036_buddy_chat.sql');"
EMPTY = "SELECT count(*) AS n FROM matrix_buddy_chat"
UUID = r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"


def require(ok):
    if not ok:
        raise ValueError("blocked")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def digest(value):
    return sha(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode())


def check_lock(pin, now):
    require(set(pin) == {"merge", "ci", "version", "target", "backup", "snapshot", "issued", "ledger", "run"})
    require(re.fullmatch("[a-f0-9]{40}", pin["merge"]) and re.fullmatch(UUID, pin["version"]))
    for key in ("target", "backup", "snapshot"):
        require(re.fullmatch("[a-f0-9]{64}", pin[key]) and len(set(pin[key])) > 1)
    require(len({pin[k] for k in ("target", "backup", "snapshot")}) == 3)
    require(type(pin["ledger"]) is bool and pin["run"] == 1)
    for key in ("issued", "ci", "run"):
        require(type(pin[key]) is int and pin[key] > 0)
    require(0 <= now - pin["issued"] <= 7200)


def context(env, inputs, pin):
    check_lock(pin, time.time())
    expected = dict(GITHUB_REPOSITORY=REPO, GITHUB_REF="refs/heads/main", GITHUB_EVENT_NAME="workflow_dispatch",
                    GITHUB_WORKFLOW_REF=f"{REPO}/{FLOW}@refs/heads/main", GITHUB_WORKFLOW_SHA=env["GITHUB_SHA"],
                    GITHUB_RUN_ATTEMPT="1", GITHUB_RUN_NUMBER=str(pin["run"]), GITHUB_JOB="migrate",
                    GITHUB_ACTOR="haohaoyu-AI", GITHUB_TRIGGERING_ACTOR="haohaoyu-AI",
                    CLOUDFLARE_WORKER_NAME="haoduoyu-prod")
    require(all(env.get(k) == v for k, v in expected.items()))
    require(inputs == {"approved": "true"} and re.fullmatch("[a-f0-9]{40}", env["GITHUB_SHA"]))
    require(re.fullmatch("[a-f0-9]{32}", env["CLOUDFLARE_ACCOUNT_ID"]))
    require(env["CLOUDFLARE_API_TOKEN"] and env["GH_READ"] and env.get("RUNNER_DEBUG") != "1")


def git(*args):
    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL, env={"PATH": "/usr/bin:/bin"}).decode().strip()


def source(main, pin, get, local=git):
    merge = pin["merge"]
    require(get("git/ref/heads/main")["object"]["sha"] == main)
    pr = get("pulls/518")
    require(pr["merged"] is True and pr["merge_commit_sha"] == merge and pr["base"]["ref"] == "main")
    require(pr["head"]["repo"]["full_name"] == REPO and pr["head"]["sha"] == HEAD)
    require(local("rev-parse", "HEAD") == main)
    require(local("show", "-s", "--format=%P %T", merge) == f"{BASE} {HEAD} {TREE}")
    parents = local("show", "-s", "--format=%P", main).split()
    require(len(parents) == 2 and parents[0] == merge)
    allowed = {FLOW, "tests/cloudflare-once-0036.test.mjs", "docs/once-0036.md", "migrations/0036-release.json"}
    allowed.update(".github/releases/0036/" + n for n in ("migrate.py", "restore.py", "test.py", "site.mjs", "post.py"))
    allowed.update({"migrations/0036-site.json", ".github/workflows/cloudflare-manual-release.yml",
                    ".github/scripts/cloudflare-publish.mjs", ".github/scripts/release-policy.mjs"})
    require(set(local("diff", "--name-only", merge, main).splitlines()) == allowed)
    run = get(f"actions/runs/{pin['ci']}")
    require(run["id"] == pin["ci"] and run["repository"]["full_name"] == REPO and run["head_sha"] == merge)
    require(run["path"] == ".github/workflows/ci.yml" and run["event"] == "push" and run["head_branch"] == "main")
    require(run["status"] == "completed" and run["conclusion"] == "success")
    latest = get(f"actions/workflows/ci.yml/runs?event=push&head_sha={main}&per_page=1")["workflow_runs"][0]
    require(latest["path"] == ".github/workflows/ci.yml" and latest["event"] == "push")
    require(latest["repository"]["full_name"] == REPO and latest["head_branch"] == "main")
    require(latest["head_sha"] == main and latest["status"] == "completed" and latest["conclusion"] == "success")


def ledger_names():
    entries = json.loads((DIR.parents[2] / "drizzle/meta/_journal.json").read_text())["entries"]
    names = [e["tag"] + ".sql" for e in entries[:36]]
    require(len(names) == 36 and names[-1] == "0035_audit_bootstrap_index.sql")
    return names


def schema(query, ledger, added=(), registered=False):
    rows = query(CATALOG)
    old = [row for row in rows if row[2] not in ("d1_migrations", TABLE)]
    require(digest(old) == SCHEMA)
    require([r for r in rows if r[2] == TABLE] == list(added))
    objects = [r for r in rows if r[2] == "d1_migrations"]
    if ledger:
        # Only the known Wrangler layout and a full, contiguous filename history.
        require(len(objects) == 2 and objects[1] == ("index", "sqlite_autoindex_d1_migrations_1", "d1_migrations", None))
        require(objects[0][:3] == ("table", "d1_migrations", "d1_migrations"))
        require(" ".join(objects[0][3].split()) ==
                "CREATE TABLE d1_migrations ( id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, "
                "applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL )")
        names = ledger_names() + ([NAME] if registered else [])
        require(query(LEDGER) == list(enumerate(names, 1)))
    else:
        require(not objects)
    return [r[1] for r in old if r[0] == "table"]


def reviewed(data):
    require(sha(data) == DDL)
    statements = [s.strip() for s in data.decode().split("--> statement-breakpoint")]
    require(len(statements) == 3)
    with sqlite3.connect(":memory:") as db:
        for statement in statements:
            db.execute(statement)
        return statements, db.execute(CATALOG).fetchall()


def binding(version, account, pin, commit=BASE):
    require(version["id"] == pin["version"] and version["annotations"]["workers/commit_sha"] == commit)
    bindings = version["resources"]["bindings"]
    require(not any(b["name"] in ("BUDDY_CHAT_DESK_PUBLIC", "BUDDY_CHAT_APPROVER_PUBLIC") for b in bindings))
    [db] = [b for b in bindings if b["type"] == "d1" or b["name"] == "DB"]
    require(db["name"] == "DB" and db["type"] == "d1")
    database = db.get("id", db.get("database_id"))
    require(re.fullmatch(UUID, database) and db.get("database_id", database) == database)
    require(digest([account, database]) == pin["target"])
    return database


def target(cf, account, pin, commit=BASE, candidate=""):
    root = "/workers/scripts/haoduoyu-prod"
    deployment = cf(root + "/deployments?per_page=1")["deployments"][0]
    require(deployment["strategy"] == "percentage" and len(deployment["versions"]) == 1)
    live = deployment["versions"][0]
    require(live["percentage"] == 100 and live["version_id"] == pin["version"])
    require(cf(root + "/versions?page=1&per_page=1")["items"][0]["id"] == (candidate or pin["version"]))
    return binding(cf(root + "/versions/" + pin["version"]), account, pin, commit)


def migrate(pin, data, query, recheck):
    statements, added = reviewed(data)
    schema(query, pin["ledger"])
    recheck()
    # No retry, including on timeout. An incomplete run requires independent inspection.
    for statement in statements:
        query(statement)
    schema(query, pin["ledger"], added)
    require(query(EMPTY) == [(0,)])
    if pin["ledger"]:
        query(REGISTER)
        schema(query, True, added, registered=True)
        require(query(EMPTY) == [(0,)])


def api(host, path, token, sql=None):
    conn = http.client.HTTPSConnection(host, timeout=25)
    try:
        body = None if sql is None else json.dumps({"sql": sql})
        conn.request("GET" if body is None else "POST", path, body, {
            "User-Agent": "once-0036", "Authorization": "Bearer " + token, "Content-Type": "application/json"})
        response = conn.getresponse()
        require(response.status == 200)
        raw = response.read(2**20)
        require(len(raw) < 2**20)
        return json.loads(raw)
    finally:
        conn.close()


def client(env):
    account = env["CLOUDFLARE_ACCOUNT_ID"]
    require(re.fullmatch("[a-f0-9]{32}", account) and env["CLOUDFLARE_WORKER_NAME"] == "haoduoyu-prod")
    def cf(path, sql=None):
        result = api("api.cloudflare.com", "/client/v4/accounts/" + account + path, env["CLOUDFLARE_API_TOKEN"], sql)
        require(result["success"] is True and not result.get("errors"))
        return result["result"]

    return cf


def connection(cf, root, writes=False):
    def query(sql):
        require(writes or sql in (CATALOG, LEDGER, EMPTY))
        [result] = cf(root + "/query", sql)
        require(result["success"] is True and not result.get("error"))
        columns = {CATALOG: ("type", "name", "tbl_name", "sql"), LEDGER: ("id", "name"), EMPTY: ("n",)}
        return [tuple(row[k] for k in columns[sql]) for row in result["results"]]

    return query


def main(env):
    require(len(sys.argv) == 1)
    pin = json.loads(Path("migrations/0036-release.json").read_text())
    context(env, json.loads(Path(env["GITHUB_EVENT_PATH"]).read_text())["inputs"], pin)
    account = env["CLOUDFLARE_ACCOUNT_ID"]

    def get(path):
        return api("api.github.com", f"/repos/{REPO}/{path}", env["GH_READ"])

    cf = client(env)
    source(env["GITHUB_SHA"], pin, get)
    database = target(cf, account, pin)
    root = "/d1/database/" + database

    def recheck():
        require(get("git/ref/heads/main")["object"]["sha"] == env["GITHUB_SHA"])
        require(target(cf, account, pin) == database)
        bookmark = cf(root + "/time_travel/bookmark")["bookmark"]
        require(isinstance(bookmark, str) and bookmark)
        check_lock(pin, time.time())
        require(digest([pin["target"], bookmark, pin["backup"], pin["issued"], pin["ledger"]]) == pin["snapshot"])

    migrate(pin, (Path("drizzle") / NAME).read_bytes(), connection(cf, root, writes=True), recheck)


if __name__ == "__main__":
    try:
        main(os.environ)
    except Exception:
        sys.exit("0036 blocked or uncertain. Do not retry. Inspect privately.")
    print("0036 verified. No release performed.")
