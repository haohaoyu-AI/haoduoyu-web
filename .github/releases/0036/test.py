import json
import tempfile
import datetime
import subprocess
from pathlib import Path
import sqlite3
import sys
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import migrate as m
import post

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
MAIN = "c"*40


def fixture(ledger):
    db = sqlite3.connect(":memory:")
    for name in m.ledger_names():
        db.executescript((Path("drizzle") / name).read_text())
    if ledger:
        db.execute('''CREATE TABLE IF NOT EXISTS "d1_migrations"(
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            name       TEXT UNIQUE,
            applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);''')
        db.executemany("INSERT INTO d1_migrations(name) VALUES (?)", [(n,) for n in m.ledger_names()])
    db.execute("INSERT INTO matrix_accounts VALUES ('fixture','test','synthetic',1,'2000-01-01')")
    db.commit()
    return db


class Tests(unittest.TestCase):
    pin = dict(merge="b"*40, ci=1, version=VERSION, run=1, ledger=False, target=m.digest([ACCOUNT, DB]))

    def test_private_checkpoint(self):
        seen = []
        def read(path):
            self.assertRegex(path, r"^/db/time_travel/bookmark[?]timestamp=[0-9T:-]+Z$")
            return {"bookmark": "private-marker"}
        m.checkpoint(read, "/db", lambda line, **kw: seen.append(line))
        self.assertEqual(len(seen), 1)
        self.assertRegex(seen[0], r"^0036 pre-migration UTC [0-9T:-]+Z$")
        for result in ({}, {"bookmark": ""}, {"bookmark": None}):
            with self.assertRaises(ValueError):
                m.checkpoint(lambda _: result, "/db")

    def test_skipped_is_not_a_write_retry(self):
        previous = "d"*40
        pin = self.pin | dict(run=2)
        run = dict(id=5, head_sha=previous, run_number=1, run_attempt=1, repository=dict(full_name=m.REPO),
                   head_branch="main", event="workflow_dispatch", path=m.FLOW, status="completed")
        step = dict(name="Apply only 0036", status="completed", conclusion="skipped")
        job = dict(name="migrate", status="completed", conclusion="failure", steps=[step])

        def local(cmd, *args):
            if cmd == "diff":
                return "migrations/0036-release.json"
            return json.dumps(self.pin) if args[-1].endswith(".json") else pin["merge"] + " " + "a"*40

        def get(path):
            return dict(jobs=[job]) if path.endswith("/jobs") else dict(total_count=1, workflow_runs=[run])

        m.previous_skipped(pin, MAIN, previous, get, local)
        for conclusion in ("failure", "cancelled", "success", None):
            step["conclusion"] = conclusion
            with self.assertRaises(ValueError):
                m.previous_skipped(pin, MAIN, previous, get, local)

    def test_response_lost_after_each_statement(self):
        for ledger in (False, True):
            for stop in range(1, 5 if ledger else 4):
                db = fixture(ledger)
                writes = []

                def query(sql):
                    result = db.execute(sql).fetchall()
                    if not sql.startswith("SELECT"):
                        writes.append(sql)
                        if len(writes) == stop:
                            raise TimeoutError()
                    return result

                with self.assertRaises(TimeoutError):
                    m.migrate(dict(ledger=ledger), SQL, query, lambda: None)
                with self.assertRaises(ValueError):
                    m.migrate(dict(ledger=ledger), SQL, query, lambda: None)
                self.assertEqual(len(writes), stop)

    def test_runtime_tables_and_writes(self):
        db = fixture(False)
        runtime = subprocess.check_output(["node", "--input-type=module", "-e", """
          import {ensureRecordingSchema} from './src/recording-schema.mjs';
          await ensureRecordingSchema({prepare:s=>s,batch:async a=>console.log(JSON.stringify(a))});
        """])
        for sql in json.loads(runtime):
            db.execute(sql)
        for name in ("matrix_recording_lectures", "matrix_lecture_previews"):
            db.execute("SELECT 1 FROM " + name)
        db.execute("CREATE TABLE matrix_fixture_notes(id INTEGER PRIMARY KEY)")
        db.commit()
        def query(sql):
            if sql.startswith("CREATE "):
                db.execute("INSERT INTO matrix_fixture_notes DEFAULT VALUES")
            return db.execute(sql).fetchall()
        m.migrate(self.pin, SQL, query, lambda: db.execute("INSERT INTO matrix_fixture_notes DEFAULT VALUES"))
        self.assertEqual(db.execute("SELECT count(*) FROM matrix_fixture_notes").fetchone(), (4,))
        self.assertEqual(query(m.EMPTY), [(0,)])

    def test_migrate_and_replay(self):
        for ledger in (False, True):
            db = fixture(ledger)
            pin = self.pin | dict(ledger=ledger)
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

    def test_drift_and_partial(self):
        for sql in ("CREATE TABLE __drizzle_migrations(id)", "UPDATE sqlite_sequence SET seq=99",
                    "CREATE INDEX matrix_buddy_chat_thread ON matrix_accounts(id)", "CREATE TABLE matrix_buddy_chat(x)",
                    "DELETE FROM d1_migrations WHERE id=3", "CREATE TABLE MATRIX_BUDDY_CHAT(x)", "CREATE TABLE matrix_buddy_chat_open(x)"):
            db = fixture(True)
            db.execute(sql)
            with self.assertRaises(ValueError):
                m.migrate(dict(ledger=True), SQL, lambda s: db.execute(s).fetchall(), lambda: None)
            self.assertFalse(db.execute("SELECT 1 FROM d1_migrations WHERE name=?", (m.NAME,)).fetchall())
        for fault in ("bad index", "nonempty", "timeout", "preflight", "race", "lost registration"):
            db = fixture(True)
            def query(s):
                if fault == "race" and s.startswith("CREATE TABLE"):
                    db.execute(s)
                if s == m.REGISTER and fault == "lost registration":
                    return []
                if s == m.EMPTY and fault == "nonempty":
                    return [(1,)]
                if s.startswith("CREATE INDEX"):
                    if fault == "timeout":
                        raise TimeoutError()
                    if fault == "bad index":
                        s = s.replace("`who`", "`state`")
                return db.execute(s).fetchall()
            with self.assertRaises((ValueError, TimeoutError, sqlite3.OperationalError)):
                m.migrate(dict(ledger=True), SQL, query, lambda: m.require(fault != "preflight"))
            self.assertEqual(len(query(m.LEDGER)), 36)
        with self.assertRaises(ValueError):
            m.reviewed(SQL + b" ")

    def test_dispatch(self):
        pin = self.pin
        env = dict(GITHUB_JOB="migrate", GITHUB_RUN_ID="124", GITHUB_REPOSITORY=m.REPO, GITHUB_EVENT_NAME="workflow_dispatch",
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
                 *(".github/releases/0036/" + n for n in ("migrate.py", "test.py", "site.mjs", "post.py"))]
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
        get["actions/runs/123"] = dict(head_sha=main, run_number=2, run_attempt=1,
                                       created_at=datetime.datetime.now(datetime.timezone.utc).isoformat())
        get["actions/runs/124"] = get["actions/runs/123"] | dict(run_number=1, event="workflow_dispatch",
                                                              path=m.FLOW, head_branch="main")
        active = latest = VERSION
        def fake(host, path, token, sql=None):
            if host == "api.github.com":
                return get[path.removeprefix("/repos/" + m.REPO + "/")]
            if sql is not None:
                self.assertTrue(path.endswith(f"/d1/database/{DB}/query"))
                if not sql.startswith("SELECT"):
                    writes.append(sql)
                cur = db.execute(sql)
                result = [dict(success=True, results=[dict(r) for r in cur.fetchall()])]

            elif "/time_travel/bookmark?timestamp=" in path:
                self.assertTrue(path.startswith("/client/v4/accounts/" + ACCOUNT + "/d1/database/" + DB + "/"))
                result = {"bookmark": "" if mismatch == "checkpoint" else "private-marker"}
            elif path.endswith("/deployments?per_page=1"):
                result = dict(deployments=[dict(strategy="percentage", versions=[dict(percentage=100, version_id=active)])])
            elif path.endswith("/versions?page=1&per_page=1"):
                result = dict(items=[dict(id=latest)])
            else:
                self.assertTrue(path.endswith("/versions/" + active))
                result = dict(id=active, annotations={"workers/commit_sha": m.BASE if active == VERSION else m.HEAD},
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
                for mismatch in ("checkpoint", "schema", None):
                    writes = []
                    db = fixture(False)
                    db.row_factory = sqlite3.Row
                    with patch.object(sys, "argv", ["migrate.py", "--preflight"]):
                        m.main(env | dict(GITHUB_EVENT_PATH="event", CLOUDFLARE_API_TOKEN=""))
                        self.assertEqual(writes, [])
                    if mismatch:
                        if mismatch == "schema":
                            db.execute("CREATE TABLE matrix_buddy_chat(x)")
                        with self.assertRaises(ValueError):
                            m.main(env | dict(GITHUB_EVENT_PATH="event"))
                        self.assertEqual(writes, [])
                    else:
                        m.main(env | dict(GITHUB_EVENT_PATH="event"))
                        self.assertEqual(writes, m.reviewed(SQL)[0])
                        publish = env | dict(GITHUB_JOB="release", TARGET_COMMIT=m.HEAD, GITHUB_RUN_ID="123")
                        site = dict(pair=None, run=2)
                        with patch.object(post, "api", fake), patch.object(post, "Path", lambda p: root / p):
                            post.post(publish | dict(GH_0036="fixture"), pin, site, m.client(env))
                            latest = "22222222-2222-3333-4444-555555555555"
                            site["pair"] = dict(candidate=latest)
                            post.post(publish | dict(GH_0036="fixture"), pin, site, m.client(env))
                            active = latest
                            publish.update(GH_0036="fixture", TARGET_COMMIT="139d5edff2da8c0c2b04402a1a67a01983703466")
                            get["actions/runs/123"].update(run_number=3)
                            post.post(publish, pin, site, m.client(env))
                            db.execute("SAVEPOINT synthetic")
                            db.execute("INSERT INTO matrix_buddy_chat VALUES ('desk:x','x','-',0,'state','-','','{}','t','t')")
                            with self.assertRaises(ValueError):
                                post.post(publish, pin, site, m.client(env))
                            db.execute("ROLLBACK TO synthetic")
                            db.execute("DROP INDEX matrix_buddy_chat_thread")
                            with self.assertRaises(ValueError):
                                post.post(publish, pin, site, m.client(env))
                        self.assertEqual(writes, m.reviewed(SQL)[0])


if __name__ == "__main__":
    unittest.main()
