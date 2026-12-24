import json
import tempfile
from pathlib import Path
import sqlite3
import sys
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import migrate as m
import post
from restore import verify

SQL = b"""CREATE TABLE IF NOT EXISTS `matrix_buddy_chat` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,
  `who` text NOT NULL CHECK (`who` IN ('aya','erha','-')),
  `epoch` integer NOT NULL,
  `role` text NOT NULL CHECK (`role` IN ('me','buddy','mark','state')),
  `state` text NOT NULL,
  `text` text NOT NULL,
  `meta_json` text NOT NULL CHECK (json_valid(`meta_json`)),
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matrix_buddy_chat_thread` ON `matrix_buddy_chat` (`user_id`,`who`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matrix_buddy_chat_open` ON `matrix_buddy_chat` (`user_id`,`created_at`) WHERE `state` IN ('queued','taken');
"""
VERSION = "11111111-2222-3333-4444-555555555555"
DB = "11111111-2222-3333-4444-555555555556"
ACCOUNT = "a" * 32


def fixture(ledger):
    db = sqlite3.connect(":memory:")
    for name in m.ledger_names():
        db.executescript((Path("drizzle") / name).read_text())
    if ledger:
        db.execute("CREATE TABLE d1_migrations ( id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, "
                   "applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL )")
        db.executemany("INSERT INTO d1_migrations(name) VALUES (?)", [(n,) for n in m.ledger_names()])
    db.execute("INSERT INTO matrix_accounts VALUES ('fixture','test','synthetic',1,'2000-01-01')")
    db.commit()
    return db


def backup(db, ledger):
    data = "\n".join(db.iterdump()).encode()
    tables = m.schema(lambda sql: db.execute(sql).fetchall(), ledger)
    counts = {name: int(name == "matrix_accounts") for name in tables}
    return data, dict(before="fixture", after="fixture", ledger=ledger, account=ACCOUNT, database=DB,
                      issued=int(time.time()), counts=counts, sha256=m.sha(data))


class Tests(unittest.TestCase):
    def test_restore_migrate_and_replay(self):
        for ledger in (False, True):
            db = fixture(ledger)
            pin = verify(*backup(db, ledger))
            writes = []

            def query(sql):
                if not sql.startswith("SELECT"):
                    writes.append(sql)
                return db.execute(sql).fetchall()

            m.migrate(pin, SQL, query, lambda: None)
            expected = m.reviewed(SQL)[0] + ([m.REGISTER] if ledger else [])
            self.assertEqual(writes, expected)
            self.assertEqual(query(m.EMPTY), [(0,)])
            self.assertEqual(query("SELECT id FROM matrix_accounts"), [("fixture",)])
            with self.assertRaises(ValueError):
                m.migrate(pin, SQL, query, lambda: None)
            self.assertEqual(writes, expected)

    def test_restore_refusals(self):
        data, manifest = backup(fixture(False), False)
        for change in (dict(counts={}), dict(sha256="bad"), dict(after="changed"), dict(issued=0), dict(ledger=True)):
            with self.assertRaises(ValueError):
                verify(data, manifest | change)
        truncated = data.replace(b"synthetic", b"synthetic2")
        with self.assertRaises(ValueError):
            verify(truncated, manifest)

    def test_drift_and_partial(self):
        for sql in ("DROP INDEX matrix_audit_bootstrap", "CREATE TABLE matrix_buddy_chat(x)",
                    "DELETE FROM d1_migrations WHERE id=3", "CREATE TABLE extra(x)"):
            db = fixture(True)
            db.execute(sql)
            with self.assertRaises(ValueError):
                m.migrate(dict(ledger=True), SQL, lambda s: db.execute(s).fetchall(), lambda: None)
            self.assertFalse(db.execute("SELECT 1 FROM d1_migrations WHERE name=?", (m.NAME,)).fetchall())
        for fault in ("bad index", "nonempty", "timeout", "bookmark"):
            db = fixture(True)
            def query(s):
                if s == m.EMPTY and fault == "nonempty":
                    return [(1,)]
                if s.startswith("CREATE INDEX"):
                    if fault == "timeout":
                        raise TimeoutError()
                    if fault == "bad index":
                        s = s.replace("`who`", "`state`")
                return db.execute(s).fetchall()
            with self.assertRaises((ValueError, TimeoutError)):
                m.migrate(dict(ledger=True), SQL, query, lambda: m.require(fault != "bookmark"))
            self.assertEqual(len(query(m.LEDGER)), 36)
        with self.assertRaises(ValueError):
            m.reviewed(SQL + b" ")

    def test_dispatch(self):
        pin = verify(*backup(fixture(False), False)) | dict(merge="b"*40, ci=1, version=VERSION, run=1)
        env = dict(GITHUB_JOB="migrate", GITHUB_REPOSITORY=m.REPO, GITHUB_EVENT_NAME="workflow_dispatch",
                   GITHUB_SHA="c"*40, GITHUB_WORKFLOW_SHA="c"*40, GITHUB_REF="refs/heads/main",
                   GITHUB_RUN_NUMBER="1", GITHUB_RUN_ATTEMPT="1", GITHUB_ACTOR="haohaoyu-AI",
                   GITHUB_TRIGGERING_ACTOR="haohaoyu-AI", GITHUB_WORKFLOW_REF=m.REPO+"/"+m.FLOW+"@refs/heads/main",
                   CLOUDFLARE_WORKER_NAME="haoduoyu-prod", CLOUDFLARE_ACCOUNT_ID=ACCOUNT,
                   CLOUDFLARE_API_TOKEN="fixture", GH_READ="fixture")
        ok = dict(approved="true")
        with self.assertRaises(TypeError):
            m.context(env, ok, None)
        self.round_trip(env, pin, ok)
        m.context(env, ok, pin)
        for change in (dict(GITHUB_EVENT_NAME="push"), dict(GITHUB_RUN_ATTEMPT="2"), dict(GITHUB_RUN_NUMBER="2"),
                       dict(GITHUB_REF="refs/heads/other"), dict(GITHUB_ACTOR="other"), dict(GITHUB_WORKFLOW_SHA="d"*40)):
            with self.assertRaises(ValueError):
                m.context(env | change, ok, pin)
        for inputs in ({}, ok | dict(sql="bad"), dict(approved="false")):
            with self.assertRaises(ValueError):
                m.context(env, inputs, pin)
        binding = dict(type="d1", id=DB, name="DB")
        version = dict(id=VERSION, annotations={"workers/commit_sha": m.BASE}, resources=dict(bindings=[binding]))
        self.assertEqual(m.binding(version, ACCOUNT, pin), DB)
        for change in (dict(id=VERSION), dict(name="other"), dict(database_id=VERSION)):
            with self.assertRaises(ValueError):
                m.binding(version | dict(resources=dict(bindings=[binding | change])), ACCOUNT, pin)


    def round_trip(self, env, pin, inputs):
        main, merge = env["GITHUB_SHA"], pin["merge"]
        control = "d" * 40
        files = [m.FLOW, "tests/cloudflare-once-0036.test.mjs", "docs/once-0036.md", "migrations/0036-release.json",
                 *(".github/releases/0036/" + n for n in ("migrate.py", "restore.py", "test.py", "site.mjs", "post.py"))]
        files.extend(["migrations/0036-site.json", ".github/workflows/cloudflare-manual-release.yml",
                      ".github/scripts/cloudflare-publish.mjs", ".github/scripts/release-policy.mjs"])
        ci = dict(id=1, repository=dict(full_name=m.REPO), head_sha=merge, path=".github/workflows/ci.yml",
                  event="push", head_branch="main", status="completed", conclusion="success")
        pr = dict(merged=True, head=dict(repo=ci["repository"], sha=m.HEAD), merge_commit_sha=merge, base=dict(ref="main"))
        def local(*args):
            if args[0] == "rev-parse":
                return main
            if args[0] == "diff":
                return "\n".join(files)
            return f"{m.BASE} {m.HEAD} {m.TREE}" if args[-1] == merge else f"{merge} {control}"

        get = {"pulls/518": pr, "git/ref/heads/main": dict(object=dict(sha=main)), "actions/runs/1": ci,
               f"actions/workflows/ci.yml/runs?event=push&head_sha={main}&per_page=1":
               dict(workflow_runs=[ci | dict(head_sha=main)])}
        m.source(main, pin, get.__getitem__, local)
        for change in (dict(head_sha=main), dict(conclusion="failure"), dict(event="pull_request")):
            with self.assertRaises(ValueError):
                m.source(main, pin, (get | {"actions/runs/1": ci | change}).__getitem__, local)
        files.append("src/worker.mjs")
        with self.assertRaises(ValueError):
            m.source(main, pin, get.__getitem__, local)
        files.pop()
        # No network even if an unexpected URL is added.
        def fake(host, path, token, sql=None):
            if host == "api.github.com":
                return get[path.removeprefix("/repos/" + m.REPO + "/")]
            if sql is not None:
                self.assertTrue(path.endswith(f"/d1/database/{DB}/query"))
                if not sql.startswith("SELECT"):
                    writes.append(sql)
                cur = db.execute(sql)
                result = [dict(success=True, results=[dict(r) for r in cur.fetchall()])]
            elif path.endswith("/bookmark"):
                result = dict(bookmark=bookmark)
            elif path.endswith("/deployments?per_page=1"):
                result = dict(deployments=[dict(strategy="percentage", versions=[dict(percentage=100, version_id=VERSION)])])
            elif path.endswith("/versions?page=1&per_page=1"):
                result = dict(items=[dict(id=VERSION)])
            else:
                self.assertTrue(path.endswith("/versions/" + VERSION))
                result = dict(id=VERSION, annotations={"workers/commit_sha": m.BASE},
                              resources=dict(bindings=[dict(type="d1", name="DB", id=DB)]))
            return dict(success=True, result=result)

        original = m.source
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "event").write_text(json.dumps(dict(inputs=inputs)))
            (root / "drizzle").mkdir()
            (root / "drizzle" / m.NAME).write_bytes(SQL)
            (root / "migrations").mkdir()
            (root / "migrations/0036-release.json").write_text(json.dumps(pin))
            with patch.object(m, "api", fake), patch.object(sys, "argv", ["migrate.py"]), \
                 patch.object(m, "Path", lambda p: root / p), \
                 patch.object(m, "source", lambda rev, lock, gh: original(rev, lock, gh, local)):
                for bookmark in ("changed", "fixture"):
                    writes = []
                    db = fixture(False)
                    db.row_factory = sqlite3.Row
                    if bookmark == "changed":
                        with self.assertRaises(ValueError):
                            m.main(env | dict(GITHUB_EVENT_PATH="event"))
                        self.assertEqual(writes, [])
                    else:
                        m.main(env | dict(GITHUB_EVENT_PATH="event"))
                        self.assertEqual(writes, m.reviewed(SQL)[0])
                        publish = env | dict(GITHUB_JOB="release", TARGET_COMMIT=m.HEAD)
                        site = dict(commit=m.HEAD, baseline=VERSION, candidate="")
                        with patch.object(post, "api", fake), patch.object(post, "Path", lambda p: root / p):
                            post.post(publish | dict(GH_0036="fixture"), pin, site, m.client(env))
                            db.execute("DROP INDEX matrix_buddy_chat_thread")
                            with self.assertRaises(ValueError):
                                post.post(publish, pin, site, m.client(env))
                        self.assertEqual(writes, m.reviewed(SQL)[0])


if __name__ == "__main__":
    unittest.main()
