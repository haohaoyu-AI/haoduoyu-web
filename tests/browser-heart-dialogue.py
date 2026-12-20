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
            page.get_by_role('button',name='打开今天的日记').click()
            add = page.get_by_role('button',name='添加心灵交流')
            section = page.get_by_role('region',name='心灵交流')
            endpoint = origin+'/api/v1/assistant/heart-dialogue'
            def first_write(date, text):
                result = page.request.post(origin+'/mcp', headers={'Authorization':'Bearer '+token},
                    data={'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':'add_heart_dialogue',
                          'arguments':{'date':date,'text':text,'save_id':str(uuid.uuid4())}}})
                assert result.ok and not result.json()['result'].get('isError')
            expect(page.get_by_text('录音总结',exact=True)).to_be_visible()
            expect(page.locator('.dj-heart,.dj-heart-action')).to_have_count(0)
            snapshot = os.environ.get('HEART_SCREENSHOT_DIR')
            if snapshot:
                Path(snapshot).mkdir(parents=True,exist_ok=True)
                page.screenshot(path=Path(snapshot)/f'empty-{width}.png',animations='disabled')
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
            first_write(day,'今天的合成交流')
            page.reload()
            page.get_by_role('button',name='打开今天的日记').click()
            expect(add).to_be_visible()
            expect(section.get_by_text('今天的合成交流')).to_be_visible()
            expect(page.get_by_text('录音总结',exact=True)).to_be_visible()
            expect(page.get_by_text('录音原文',exact=True)).to_be_visible()
            expect(page.get_by_role('separator',name='碎碎念')).to_be_visible()
            expect(page.locator('.dj-read > .dj-heart')).to_have_count(1)
            expect(page.locator('.dj-read > article .dj-heart')).to_have_count(0)
            snapshot = os.environ.get('HEART_SCREENSHOT_DIR')
            if snapshot:
                target = Path(snapshot)
                target.mkdir(parents=True,exist_ok=True)
                page.screenshot(path=target/f'heart-siblings-{width}.png',animations='disabled')
            read_previous = endpoint+'?date='+previous
            page.route(read_previous, lambda route: route.fulfill(status=503, json={}), times=1)
            page.get_by_role('button',name='前一天').click()
            retry = page.locator('[data-dj="heart-retry"]')
            expect(retry).to_be_visible()
            expect(page.locator('.dj-heart,.dj-heart-action')).to_have_count(0)
            with page.expect_response(read_previous) as response:
                retry.click()
            assert response.value.ok
            expect(retry).to_have_count(0)
            expect(page.get_by_text('这天还没有日记')).to_be_visible()
            expect(page.locator('.dj-heart,.dj-heart-action')).to_have_count(0)
            first_write(previous,'历史合成交流')
            page.get_by_role('button',name='后一天').click()
            expect(section.get_by_text('今天的合成交流')).to_be_visible()
            page.get_by_role('button',name='前一天').click()
            expect(section.get_by_text('历史合成交流')).to_be_visible()
            if width == 1440:
                add.click()
                dialog = page.get_by_role('dialog')
                expect(dialog.get_by_role('heading')).to_have_text(previous+' · 添加心灵交流')
                dialog.get_by_role('textbox',name='标题（可选）').fill('合成标题一')
                dialog.get_by_role('textbox',name='内容').fill('合成段落 A\n<img src=x> & 安全转义')
                attempts = []
                def lost_response(route):
                    if route.request.method != 'POST':
                        return route.continue_()
                    attempts.append(route.request.post_data_json)
                    if len(attempts) == 1:
                        response = route.fetch()
                        assert response.status == 201
                        return route.abort()
                    return route.continue_()
                page.route(endpoint, lost_response)
                dialog.get_by_role('button',name='保存',exact=True).click()
                expect(dialog.get_by_role('alert')).to_contain_text('没确认保存结果')
                dialog.get_by_role('button',name='核对并重试').click()
                expect(section.get_by_text('合成标题一')).to_be_visible()
                assert len(attempts) == 2 and attempts[0] == attempts[1]
                page.unroute(endpoint, lost_response)
                expect(section.locator('article')).to_have_count(2)
            else:
                add.click()
                dialog = page.get_by_role('dialog')
                dialog.get_by_role('textbox',name='内容').fill('合成段落 A\n<img src=x> & 安全转义')
                dialog.get_by_role('button',name='保存',exact=True).click()
            expect(section.locator('article')).to_have_count(2)
            expect(section.get_by_text('<img src=x> & 安全转义',exact=False)).to_be_visible()
            expect(section.locator('img')).to_have_count(0)
            assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
            screenshot = os.environ.get('HEART_SCREENSHOT_DIR')
            if screenshot:
                target = Path(screenshot)
                target.mkdir(parents=True,exist_ok=True)
                page.screenshot(path=target/f'heart-{width}.png',animations='disabled')
            # A reload shows the private index for a day with no other diary data.
            page.reload()
            if previous[:7] == day[:7]:
                page.locator(f'.dj-tl [data-dj="day"][data-date="{previous}"]').click()
            else:
                page.get_by_role('button',name='打开今天的日记').click()
                page.get_by_role('button',name='前一天').click()
            expect(section.locator('article')).to_have_count(2)
            expect(page.get_by_text('全人工合成的日记原文。')).to_have_count(0)
            assert not errors, errors
            print(f'{width}px: signed-in diary, separate dated section, retained on reload, safe plain text, no overflow')
            ctx.close()
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)

for width in (1440, 375):
    check(width)
