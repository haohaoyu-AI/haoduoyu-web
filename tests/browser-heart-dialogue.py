"""Real Worker + bundled diary on desktop and mobile, using only isolated synthetic data."""
import json
import os
from pathlib import Path
import subprocess
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
server = subprocess.Popen(['node', 'tests/heart-dialogue-browser-server.mjs'], cwd=ROOT, stdout=subprocess.PIPE, text=True)
try:
    meta = json.loads(server.stdout.readline())
    origin, day, previous = (meta[k] for k in ('origin', 'today', 'historical'))
    assert urlsplit(origin).hostname == '127.0.0.1'
    username, password = 'synthetic-admin', 'Integration-only-password-2026!'
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM', '/usr/bin/chromium'), headless=True)
        for width in (1440, 375):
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
            expect(add).to_be_visible()
            if width == 1440:
                expect(section).to_have_count(0)
                add.click()
                dialog = page.get_by_role('dialog')
                dialog.get_by_role('textbox',name='内容').fill('今天的合成交流')
                dialog.get_by_role('button',name='保存',exact=True).click()
            expect(section.get_by_text('今天的合成交流')).to_be_visible()
            endpoint = origin+'/api/v1/assistant/heart-dialogue'
            sign_endpoint = endpoint+'-author'
            if width == 375:
                add.click()
                dialog = page.get_by_role('dialog')
                dialog.get_by_role('textbox',name='标题（可选）').fill('手机添加的合成标题')
                dialog.get_by_role('textbox',name='内容').fill('手机添加的合成交流')
                dialog.get_by_role('button',name='保存',exact=True).click()
            legacy_text = '今天的合成交流' if width == 1440 else '手机添加的合成交流'
            legacy = section.locator('article').filter(has_text=legacy_text)
            expect(legacy).to_be_visible()
            expect(legacy.locator('.dj-heart-author')).to_have_count(0)
            before_rows = page.request.get(endpoint+'?date='+day).json()['data']['items']
            before = next(row for row in before_rows if row['text'] == legacy_text)
            assert 'author' not in before or before['author'] is None or before['author'] == ''
            legacy.get_by_role('button',name='补署名').click()
            dialog = page.get_by_role('dialog')
            expect(dialog.get_by_role('textbox')).to_have_count(1)
            name = '合成作者甲' if width == 1440 else '合成作者乙'
            dialog.get_by_role('textbox',name='作者').fill(name)
            with page.expect_response(lambda response: response.url == sign_endpoint and response.request.method == 'POST') as recorded:
                dialog.get_by_role('button',name='保存署名').click()
            assert recorded.value.ok, recorded.value.text()
            expect(legacy.locator('.dj-heart-author')).to_have_text('作者：'+name)
            expect(legacy.get_by_role('button',name='补署名')).to_have_count(0)
            after_rows = page.request.get(endpoint+'?date='+day).json()['data']['items']
            after = next(row for row in after_rows if row['id'] == before['id'])
            assert list(row['id'] for row in before_rows) == list(row['id'] for row in after_rows)
            assert all(after[field] == before[field] for field in ('id','date','title','text','created_at'))
            expect(page.get_by_text('录音总结',exact=True)).to_be_visible()
            expect(page.get_by_text('录音原文',exact=True)).to_be_visible()
            expect(page.get_by_role('separator',name='碎碎念')).to_be_visible()
            expect(page.locator('.dj-read > .dj-heart')).to_have_count(1)
            expect(page.locator('.dj-read > article .dj-heart')).to_have_count(0)
            snapshot = os.environ.get('HEART_SCREENSHOT_DIR')
            if snapshot:
                target = Path(snapshot)
                target.mkdir(parents=True,exist_ok=True)
                expect(page.locator('#toasts .toast')).to_have_count(0,timeout=10000)
                section.scroll_into_view_if_needed()
                page.screenshot(path=target/f'heart-siblings-{width}.png',animations='disabled')
            page.get_by_role('button',name='前一天').click()
            if width == 1440:
                expect(section).to_have_count(0)
                add.click()
                dialog = page.get_by_role('dialog')
                expect(dialog.get_by_role('heading')).to_have_text(previous+' · 添加心灵交流')
                dialog.get_by_role('textbox',name='标题（可选）').fill('合成标题一')
                dialog.get_by_role('textbox',name='作者（可选）').fill('<img src=x> 合成作者')
                dialog.get_by_role('textbox',name='内容').fill('合成段落 A\n<img src=x> & 安全转义')
                endpoint = origin+'/api/v1/assistant/heart-dialogue'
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
                add.click()
                dialog.get_by_role('textbox',name='内容').fill('第二次手动加的合成内容')
                dialog.get_by_role('button',name='保存',exact=True).click()
                expect(section.get_by_text('第二次手动加的合成内容')).to_be_visible()
            expect(section.locator('article')).to_have_count(2)
            expect(section.get_by_text('<img src=x> & 安全转义',exact=False)).to_be_visible()
            expect(section.locator('.dj-heart-author')).to_have_text('作者：<img src=x> 合成作者')
            expect(section.locator('img')).to_have_count(0)
            expect(section.get_by_role('button',name='补署名')).to_have_count(1)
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
            expect(section.locator('.dj-heart-author')).to_have_text('作者：<img src=x> 合成作者')
            page.get_by_role('button',name='后一天').click()
            expect(section.locator('article').filter(has_text=legacy_text).locator('.dj-heart-author')).to_have_text('作者：'+name)
            assert not errors, errors
            print(f'{width}px: signed-in diary, separate dated section, authors retained on reload, unsigned backfill preserves records, safe plain text, no overflow')
            ctx.close()
        browser.close()
finally:
    server.terminate()
    server.wait(timeout=10)
