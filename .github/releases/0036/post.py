"""Only read metadata and the 0036 count in the existing protected publish step."""
import json
import os
import datetime
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from migrate import BASE, EMPTY, HEAD, NAME, REPO, api, client, connection, require, reviewed, schema, target


def post(env, pin, site, cf):
    require(env["GITHUB_JOB"] == "release")
    require(env["TARGET_COMMIT"] in (HEAD, "139d5edff2da8c0c2b04402a1a67a01983703466"))
    live = BASE if env["TARGET_COMMIT"] == HEAD else HEAD
    latest = site["pair"]["candidate"] if site["pair"] else pin["version"]
    baseline = pin["version"] if live == BASE else latest
    database = target(cf, env["CLOUDFLARE_ACCOUNT_ID"], pin | {"version": baseline}, live, latest)
    query = connection(cf, "/d1/database/" + database)
    _, added = reviewed((Path("drizzle") / NAME).read_bytes())
    schema(query, pin["ledger"], added, registered=True)
    require(query(EMPTY) == [(0,)])
    run = api("api.github.com", f"/repos/{REPO}/actions/runs/{env['GITHUB_RUN_ID']}", env["GH_0036"])
    created = datetime.datetime.fromisoformat(run["created_at"].replace("Z", "+00:00"))
    require(0 <= (datetime.datetime.now(datetime.timezone.utc) - created).total_seconds() <= 1800)
    require(run["head_sha"] == env["GITHUB_SHA"] and run["run_number"] == site["run"] + int(live == HEAD) and run["run_attempt"] == 1)
    main = api("api.github.com", f"/repos/{REPO}/git/ref/heads/main", env["GH_0036"])
    require(main["object"]["sha"] == env["GITHUB_SHA"])


if __name__ == "__main__":
    try:
        post(os.environ, json.loads(Path("migrations/0036-release.json").read_text()),
             json.loads(Path("migrations/0036-site.json").read_text()), client(os.environ))
    except Exception:
        sys.exit(1)
