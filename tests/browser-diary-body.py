"""Real Worker + bundled diary on desktop and mobile, using only isolated synthetic data."""
import json
import os
from pathlib import Path
import subprocess
from urllib.parse import urlsplit, parse_qs
import base64, hashlib, secrets, uuid
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
def check(width):
    server = subprocess.Popen(['node', 'tests/heart-dialogue-browser-server.mjs'], cwd=ROOT, stdout=subprocess.PIPE, text=True)
    try:
        meta = json.loads(server.stdout.readline())
        origin, day, previous = (meta[k] for k in ('origin', 'today', 'historical'))
        assert urlsplit(origin).hostname == '127.0.0.1'
        username, password = 'synthetic-admin', 'Integration-only-password-2026!'
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM', '/usr/bin/chromium'), headless=True)
            ctx = browser.new_context(viewport={'width': width, 'height': 900}, service_workers='block')
            ctx.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin+'/') else route.abort())
            page = ctx.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            assert page.request.get(origin+'/api/v1/assistant/heart-dialogue?date='+day).status == 401
            page.goto(origin+'/?page=diary')
            page.locator('#username').fill(username)
            page.locator('#password').fill(password)
            page.locator('#login-form button[type=submit]').click()
            expect(page.get_by_role("button",name="打开今天的日记")).to_be_visible(timeout=15000)
            verifier = secrets.token_hex(32)
            challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
            redirect = 'https://claude.ai/api/mcp/auth_callback'
            approved = page.request.post(origin+'/oauth/authorize', max_redirects=0, headers={'Origin':origin},
                form={'response_type':'code','client_id':'claude-1','redirect_uri':redirect,'code_challenge':challenge,
                      'code_challenge_method':'S256','label':'合成测试'})
            assert approved.status == 302, approved.status
            code = parse_qs(urlsplit(approved.headers['location']).query)['code'][0]
            token = page.request.post(origin+'/oauth/token',form={'grant_type':'authorization_code','code':code,
                'code_verifier':verifier,'redirect_uri':redirect}).json()['access_token']
            def tool(name, args):
                result = page.request.post(origin+'/mcp', headers={'Authorization':'Bearer '+token},
                    data={'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':name,'arguments':args}}).json()['result']
                assert not result.get('isError'), result['content']
                return json.loads(result['content'][0]['text'])
            tool('set_diary_title', {'date':previous,'title':'雨后的湖边','version':0})
            version = tool('read_diary_day', {'date':previous})['days'][0]['body_version']
            body = {'date':previous,'save_id':str(uuid.uuid4()),'source_id':'synthetic-file',
                    'body_version':version,'text':'雨停下来时，湖面还有一圈圈波纹。\n\n沿着木栈道走到尽头，远处的灯一盏盏亮了。'}
            tool('add_diary_body', body)
            page.reload()
            row = page.locator(f'.dj-tl [data-dj="day"][data-date="{previous}"]').first
            snapshot = Path(os.environ.get('DIARY_SCREENSHOT_DIR','/tmp/krill-shots'))
            snapshot.mkdir(parents=True,exist_ok=True)
            expect(row).to_be_visible(timeout=15000)
            expect(page.get_by_text('雨后的湖边',exact=True).first).to_be_visible()
            page.screenshot(path=snapshot/f'list-{width}.png',animations='disabled')
            row.click()
            expect(page.get_by_text('沿着木栈道',exact=False).first).to_be_visible()
            expect(page.get_by_text('助理提交',exact=False).first).to_be_visible()
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            page.screenshot(path=snapshot/f'day-{width}.png',animations='disabled')
            page.on('dialog',lambda dialog: dialog.accept())
            with page.expect_response(lambda r:'/assistant/withdraw-body' in r.url) as withdrawn:
                page.get_by_role('button',name='撤回副本').click()
            assert withdrawn.value.ok, withdrawn.value.text()
            assert tool('add_diary_body',body)['replayed']
            assert tool('read_diary_day',{'date':previous})['days'][0]['body_state']=='empty'
            assert not errors, errors
            browser.close()
            print(width,'passed')
    finally:
        server.terminate()
        server.wait(timeout=15)

for size in (375,1440):
    check(size)
