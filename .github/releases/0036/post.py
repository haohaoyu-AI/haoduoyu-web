"""Only read metadata and the 0036 count in the existing protected publish step."""
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from migrate import BASE, EMPTY, HEAD, NAME, REPO, api, client, connection, require, reviewed, schema, target


def post(env, pin, site, cf):
    require(site["commit"] == env["TARGET_COMMIT"] and env["GITHUB_JOB"] == "release")
    require(site["commit"] in (HEAD, "139d5edff2da8c0c2b04402a1a67a01983703466"))
    live = BASE if site["commit"] == HEAD else HEAD
    database = target(cf, env["CLOUDFLARE_ACCOUNT_ID"], pin | {"version": site["baseline"]}, live, site["candidate"])
    query = connection(cf, "/d1/database/" + database)
    _, added = reviewed((Path("drizzle") / NAME).read_bytes())
    schema(query, pin["ledger"], added, registered=True)
    require(query(EMPTY) == [(0,)])
    main = api("api.github.com", f"/repos/{REPO}/git/ref/heads/main", env["GH_0036"])
    require(main["object"]["sha"] == env["GITHUB_SHA"])


if __name__ == "__main__":
    try:
        post(os.environ, json.loads(Path("migrations/0036-release.json").read_text()),
             json.loads(Path("migrations/0036-site.json").read_text()), client(os.environ))
    except Exception:
        sys.exit(1)
