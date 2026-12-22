"""Mobile draft before audio upload, owner match, final server text. Synthetic only."""
import json
import os
from pathlib import Path
import subprocess
from urllib.parse import urlsplit, parse_qs
import secrets
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
def check(width):
    server = subprocess.Popen(['node', 'tests/heart-dialogue-browser-server.mjs','--lecture'], cwd=ROOT, stdout=subprocess.PIPE, text=True)
    try:
        meta = json.loads(server.stdout.readline())
        origin, day, previous = (meta[k] for k in ('origin', 'today', 'historical'))
        assert urlsplit(origin).hostname == '127.0.0.1'
        username, password = 'synthetic-admin', 'Integration-only-password-2026!'
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM', '/usr/bin/chromium'), headless=True)
            ctx = browser.new_context(viewport={'width': width, 'height': 900}, service_workers='block')
            ctx.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin+'/') else route.abort())
            ctx.add_init_script("""window.HaoduoyuApp={nativeLecture:true};
                window.HaoduoyuVoicePort={postMessage:s=>{
                  const c=JSON.parse(s);
                  window.last=c; if(c.action==='bind'&&c.scope) window.grant=c;
                  window.last=c; if(c.action==='read-draft') window.reopened=c.id;
                }};""")
            page = ctx.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            assert page.request.get(origin+'/api/v1/assistant/heart-dialogue?date='+day).status == 401
            page.goto(origin+'/?page=diary')
            page.locator('#username').fill(username)
            page.locator('#password').fill(password)
            page.locator('#login-form button[type=submit]').click()
            expect(page.get_by_role("button",name="打开今天的日记")).to_be_visible(timeout=15000)

            page.set_default_timeout(6000)
            folder = Path(os.environ.get('BUG_SCREENSHOT_DIR','/tmp/hdy-1222-shots'))
            folder.mkdir(exist_ok=True,parents=True)
            def shot(name):
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                page.screenshot(path=folder/f'{name}-{width}.png',animations='disabled')
            for _ in range(100):
                if page.evaluate("!!window.grant"): break
                page.wait_for_timeout(100)
            assert page.evaluate("!!window.grant"),(errors,page.evaluate("[typeof __haoduoyuLecture,typeof HaoduoyuApp,window.last,typeof HaoduoyuVoicePort,location.pathname]"))
            row=dict(id="d67d047f-2866-43b8-ad80-0339beaef245",mode="long",active=False,has_caption_draft=True,
                title="摄影课 · 清晨的自然光",source="app",business_day=day,started_at=1797919418114,
                saved=4981000,duration_ms=4981000,uploaded=0,site=False,status="organizing",version=1,
                status_label="已存手机，等待上传",caption_draft="早上拍照，先观察光线从哪边来。\n\n顺光时，画面的颜色更鲜明。侧光时，可以看到物体的纹理。\n\n下一段，我们试着从不同角度拍同一扇窗。")
            page.evaluate("""row=>{window.sendTake=(r,scope=grant.scope)=>__haoduoyuLecture({account:grant.account,scope,rows:[r]});
                sendTake(row,'different')}""",row)
            expect(page.locator('.rl-early-text')).to_have_count(0)
            page.evaluate('row=>{window.beginDraft=performance.now();sendTake(row)}',row)
            expect(page.locator('.rl-early-text')).to_contain_text("同一扇窗",timeout=14000)
            print(width,"draft visible ms",page.evaluate("Math.round(performance.now()-beginDraft)"),flush=True)
            shot("early")
            final=dict(row,site=True,status="done",status_label="已转成文字",transcript="[00:00] 先观察光线。",segments=[],audio_store="none",version=2)
            final.pop("caption_draft")
            page.route(origin+'/api/v1/recordings/'+row['id'],lambda r:r.fulfill(json={"data":final}))
            page.evaluate('row=>sendTake(row)',final)
            expect(page.locator('.rl-detail')).to_contain_text("先观察光线。",timeout=12000)
            expect(page.locator('.rl-early-text')).to_have_count(0)
            shot("final")
            assert not errors,errors
            print(width,'passed')
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)
if __name__=='__main__':
    for size in (375,1440):
        check(size)
