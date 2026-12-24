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
import datetime

REPO = "haohaoyu-AI/haoduoyu-web"
FLOW = ".github/workflows/once-0036.yml"
BASE = "c371d1f74b3a30dd709beb8cce331794aa52124c"
HEAD = "1722d53cce8e3f5929944e95ed2e1709450d867e"
TREE = "24884bcd5f19571f85a99bd17c32e0c6f7b4343c"
DDL = "63f0ad1b7d14b19f5ec539c8f12f0b2ea059a531206a338c416b5cc79b3a28f2"
NAME = "0036_buddy_chat.sql"
TABLE = "matrix_buddy_chat"
DIR = Path(__file__).resolve().parent
CATALOG = ("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE "
           "lower(tbl_name) IN ('matrix_buddy_chat','d1_migrations','__drizzle_migrations','schema_migrations','migrations') OR "
           "lower(name) IN ('matrix_buddy_chat','matrix_buddy_chat_thread','matrix_buddy_chat_open',"
           "'sqlite_autoindex_matrix_buddy_chat_1','d1_migrations','sqlite_autoindex_d1_migrations_1') ORDER BY name")
LEDGER = "SELECT id,name FROM d1_migrations ORDER BY id"
SEQUENCE = "SELECT seq FROM sqlite_sequence WHERE name='d1_migrations'"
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


def check_lock(pin):
    require(set(pin) == {"merge", "ci", "version", "target", "ledger", "run"})
    require(re.fullmatch("[a-f0-9]{40}", pin["merge"]) and re.fullmatch(UUID, pin["version"]))
    require(re.fullmatch("[a-f0-9]{64}", pin["target"]))
    require(type(pin["ledger"]) is bool and type(pin["run"]) is int and pin["run"] in (1, 2))
    require(type(pin["ci"]) is int and pin["ci"] > 0)


def checkpoint(cf, root, log=print):
    utc = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    result = cf(root + "/time_travel/bookmark?timestamp=" + utc)
    # Never expose the response, bookmark, database ID or provider diagnostics.
    require(isinstance(result.get("bookmark"), str) and result["bookmark"].strip())
    log("0036 pre-migration UTC " + utc, flush=True)


def context(env, inputs, pin):
    check_lock(pin)
    expected = dict(GITHUB_REPOSITORY=REPO, GITHUB_REF="refs/heads/main", GITHUB_EVENT_NAME="workflow_dispatch",
                    GITHUB_WORKFLOW_REF=f"{REPO}/{FLOW}@refs/heads/main", GITHUB_WORKFLOW_SHA=env["GITHUB_SHA"],
                    GITHUB_RUN_ATTEMPT="1", GITHUB_RUN_NUMBER=str(pin["run"]), GITHUB_JOB="migrate",
                    GITHUB_ACTOR="haohaoyu-AI", GITHUB_TRIGGERING_ACTOR="haohaoyu-AI",
                    CLOUDFLARE_WORKER_NAME="haoduoyu-prod")
    require(all(env.get(k) == v for k, v in expected.items()))
    require(inputs == {"approved": "true"} and re.fullmatch("[0-9a-f]{40}", env["GITHUB_SHA"]))
    require(re.fullmatch("[1-9][0-9]{0,15}", env["GITHUB_RUN_ID"]))
    require(re.fullmatch("[a-f0-9]{32}", env["CLOUDFLARE_ACCOUNT_ID"]))
    require(env["GH_READ"] and env.get("RUNNER_DEBUG") != "1")


def git(*args):
    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL, env={"PATH": "/usr/bin:/bin"}).decode().strip()


def previous_skipped(pin, main, previous, get, local):
    # One reviewed re-registration only, with no permission to retry a job
    # that even entered the mutation step (including timeout / cancellation).
    lock = "migrations/0036-release.json"
    require(local("diff", "--name-only", previous, main) == lock)
    require(json.loads(local("show", previous + ":" + lock)) == pin | {"run": 1})
    parent = local("show", "-s", "--format=%P", previous).split()
    require(len(parent) == 2 and parent[0] == pin["merge"])
    result = get(f"actions/workflows/once-0036.yml/runs?event=workflow_dispatch&head_sha={previous}&per_page=2")
    require(result["total_count"] == 1)
    [run] = result["workflow_runs"]
    require(run["repository"]["full_name"] == REPO and run["head_sha"] == previous and run["path"] == FLOW)
    require(run["event"] == "workflow_dispatch" and run["head_branch"] == "main" and run["status"] == "completed")
    require(run["run_number"] == 1 and run["run_attempt"] == 1 and type(run["id"]) is int)
    [job] = get(f"actions/runs/{run['id']}/jobs")["jobs"]
    require(job["name"] == "migrate" and job["status"] == "completed")
    if job["conclusion"] != "skipped":
        [step] = [s for s in job["steps"] if s["name"] == "Apply only 0036"]
        require(step["conclusion"] == "skipped" and step["status"] == "completed")


def source(main, pin, get, local=git):
    merge = pin["merge"]
    require(get("git/ref/heads/main")["object"]["sha"] == main)
    pr = get("pulls/518")
    require(pr["merged"] is True and pr["merge_commit_sha"] == merge and pr["base"]["ref"] == "main")
    require(pr["head"]["repo"]["full_name"] == REPO and pr["head"]["sha"] == HEAD)
    require(local("rev-parse", "HEAD") == main)
    require(local("show", "-s", "--format=%P %T", merge) == f"{BASE} {HEAD} {TREE}")
    parents = local("show", "-s", "--format=%P", main).split()
    require(len(parents) == 2)
    if pin["run"] == 1:
        require(parents[0] == merge)
    else:
        previous_skipped(pin, main, parents[0], get, local)
    allowed = {FLOW, "tests/cloudflare-once-0036.test.mjs", "docs/once-0036.md", "migrations/0036-release.json"}
    allowed.update(".github/releases/0036/" + n for n in ("migrate.py", "test.py", "site.mjs", "post.py"))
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
    require(all(row[2] in ("d1_migrations", TABLE) for row in rows))
    require([r for r in rows if r[2] == TABLE] == list(added))
    objects = [r for r in rows if r[2] == "d1_migrations"]
    if ledger:
        # Only the known Wrangler layout and a full, contiguous filename history.
        require(len(objects) == 2 and objects[1] == ("index", "sqlite_autoindex_d1_migrations_1", "d1_migrations", None))
        require(objects[0][:3] == ("table", "d1_migrations", "d1_migrations"))
        require(re.fullmatch(r'CREATE TABLE (?:"d1_migrations"|d1_migrations) ?\( id INTEGER PRIMARY KEY AUTOINCREMENT, '
                             r'name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL \)',
                             " ".join(objects[0][3].split())))
        names = ledger_names() + ([NAME] if registered else [])
        require(query(LEDGER) == list(enumerate(names, 1)))
        require(query(SEQUENCE) == [(len(names),)])
    else:
        require(not objects)


def reviewed(data):
    require(sha(data) == DDL)
    statements = [s.strip() for s in data.decode().split("--> statement-breakpoint")]
    require(len(statements) == 3)
    # Fail on an intervening create, even if its definition happens to match.
    statements = [sql.replace(" IF NOT EXISTS", "", 1) for sql in statements]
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
    recheck()
    schema(query, pin["ledger"])
    # No retry, including on timeout. An incomplete run requires independent inspection.
    for i, sql in enumerate(statements):
        query(sql)
        if i < 2:
            # Do not continue a partial or racing migration.
            pending = {TABLE + "_open"} if i else {TABLE + "_open", TABLE + "_thread"}
            schema(query, pin["ledger"], [r for r in added if r[1] not in pending])
            require(query(EMPTY) == [(0,)])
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
        require(writes or sql in (CATALOG, LEDGER, EMPTY, SEQUENCE))
        [result] = cf(root + "/query", sql)
        require(result["success"] is True and not result.get("error"))
        columns = {CATALOG: ("type", "name", "tbl_name", "sql"), LEDGER: ("id", "name"), EMPTY: ("n",), SEQUENCE: ("seq",)}
        return [tuple(row[k] for k in columns[sql]) for row in result["results"]]

    return query


def main(env, before_write=lambda: None):
    require(sys.argv[1:] in ([], ["--preflight"]))
    pin = json.loads(Path("migrations/0036-release.json").read_text())
    inputs = json.loads(Path(env["GITHUB_EVENT_PATH"]).read_text())["inputs"]
    context(env, inputs, pin)
    account = env["CLOUDFLARE_ACCOUNT_ID"]

    def get(path):
        return api("api.github.com", f"/repos/{REPO}/{path}", env["GH_READ"])

    source(env["GITHUB_SHA"], pin, get)
    run = get("actions/runs/" + env["GITHUB_RUN_ID"])
    require(run["head_sha"] == env["GITHUB_SHA"] and run["run_number"] == pin["run"] and run["run_attempt"] == 1)
    require(run["event"] == "workflow_dispatch" and run["path"] == FLOW and run["head_branch"] == "main")
    started = datetime.datetime.fromisoformat(run["created_at"].replace("Z", "+00:00")).timestamp()
    require(0 <= time.time() - started <= 1800)
    if sys.argv[1:]:
        return
    require(env["CLOUDFLARE_API_TOKEN"])
    cf = client(env)
    database = target(cf, account, pin)
    root = "/d1/database/" + database

    def recheck():
        require(get("git/ref/heads/main")["object"]["sha"] == env["GITHUB_SHA"])
        require(target(cf, account, pin) == database)
        require(0 <= time.time() - started <= 1800)
        checkpoint(cf, root)

    connect = connection(cf, root, writes=True)

    def execute(sql):
        if not sql.startswith("SELECT "):
            before_write()
        return connect(sql)

    migrate(pin, (Path("drizzle") / NAME).read_bytes(), execute, recheck)


if __name__ == "__main__":
    state = {"started": False}
    try:
        main(os.environ, lambda: state.update(started=True))
    except Exception:
        if state["started"]:
            sys.exit("0036 write outcome unknown or partial. Do not retry. Inspect privately.")
        sys.exit("0036 blocked before any write request. No automatic retry.")
    print("0036 preflight only." if sys.argv[1:] else "0036 verified. No release performed.")
