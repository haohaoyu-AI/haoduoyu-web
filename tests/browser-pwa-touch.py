"""Record both shipped bundles on loopback using separate synthetic fixture databases."""
import os
import re
import subprocess
import time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright, expect

out = Path("artifacts/pwa-touch")
out.mkdir(parents=True, exist_ok=True)
origin = "http://127.0.0.1:8797"
harness = Path("tests/harness.mjs").read_text()


def credentials(name):
    return re.search("export const " + name + "='([^']+)'", harness)[1]


def capture(browser, devices, variant):
    server = subprocess.Popen(["node", "tests/daily-todos-browser-server.mjs"])
    try:
        for _ in range(120):
            try:
                with urlopen(origin + "/__synthetic-fixture", timeout=2) as response:
                    assert b'"synthetic":true' in response.read()
                break
            except OSError:
                if server.poll() is not None:
                    raise RuntimeError("Synthetic fixture exited")
                time.sleep(1)
        for mobile in [False, True]:
            options = dict(devices["Pixel 7"]) if mobile else {"viewport": {"width": 1366, "height": 900}}
            if mobile:
                options.update(record_video_dir=str(out), record_video_size={"width": 412, "height": 915})
            ctx = browser.new_context(**options, service_workers="block", locale="zh-CN", timezone_id="Asia/Shanghai")

            def local(route):
                if not route.request.url.startswith(origin + "/"):
                    return route.abort()
                path = route.request.url.split("?", 1)[0][len(origin):]
                if variant == "before" and path in ["/", "/app.js", "/mobile.css", "/manifest.webmanifest"]:
                    name = path[1:] or "index.html"
                    source = subprocess.check_output(["git", "show", os.environ["BASE_SHA"] + ":public/" + name])
                    mime = {"index.html":"text/html", "app.js":"text/javascript", "mobile.css":"text/css",
                            "manifest.webmanifest":"application/manifest+json"}[name]
                    return route.fulfill(body=source, content_type=mime + "; charset=utf-8")
                route.continue_()

            ctx.route("**/*", local)
            # Authenticate with synthetic credentials before opening the recorded page.
            result = ctx.request.post(origin + "/api/v1/auth/login", data={
                "username": credentials("USERNAME"), "password": credentials("PASSWORD")}, headers={"Origin":origin})
            assert result.ok, result.status
            page = ctx.new_page()
            if mobile:
                ctx.new_cdp_session(page).send("Emulation.setEmulatedMedia", {"features":[{"name":"display-mode","value":"standalone"}]})
            page.clock.set_fixed_time("2026-10-23T15:59:58Z")
            page.goto(origin + "/?page=todos", wait_until="networkidle")
            expect(page.locator("#todo-text")).to_be_visible()
            page.wait_for_timeout(600)
            if mobile:
                assert page.evaluate("matchMedia('(display-mode: standalone)').matches")
                for name in ["ideas", "todos"]:
                    page.locator(".mobile-nav-item[data-nav=" + name + "]").tap()
                    page.wait_for_timeout(650)
                page.locator("#todo-text").fill("整理今天的合成记录")
                page.locator("#todo-form button[type=submit]").tap()
                check = page.locator("input[data-todo-id]").last
                expect(check).to_be_visible()
                check.tap()
                page.wait_for_timeout(800)
                page.screenshot(path=out / (variant + "-mobile.png"))
                ctx.grant_permissions(["microphone"], origin=origin)
                mic = page.locator("#todo-form [data-action=voice-toggle]")
                mic.tap()
                expect(mic).to_have_class(re.compile("is-recording"))
                # Leave the page to cancel. No recording goes to a transcription service.
                page.locator(".mobile-nav-item[data-nav=ideas]").tap()
            else:
                page.screenshot(path=out / (variant + "-desktop.png"), animations="disabled")
            video = page.video
            ctx.close()
            if mobile:
                video.save_as(out / (variant + ".webm"))
                video.delete()
    finally:
        server.terminate()
        server.wait(timeout=30)


with sync_playwright() as pw:
    browser = pw.chromium.launch(args=["--use-fake-device-for-media-stream"])
    for version in ["before", "after"]:
        capture(browser, pw.devices, version)
    browser.close()
assert (out / "before-desktop.png").read_bytes() == (out / "after-desktop.png").read_bytes()
