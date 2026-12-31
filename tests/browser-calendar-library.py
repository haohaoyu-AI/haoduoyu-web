"""Diary back navigation, monthly scores and key settings on desktop and mobile, using only isolated synthetic data."""
import json
import os
from pathlib import Path
import subprocess
from urllib.parse import urlsplit, parse_qs
import secrets
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
def check(width):
    server = subprocess.Popen(['node', 'tests/heart-dialogue-browser-server.mjs','--calendar'], cwd=ROOT, stdout=subprocess.PIPE, text=True)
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

            page.set_default_timeout(6000)
            folder = Path(os.environ.get('BUG_SCREENSHOT_DIR','/tmp/hdy-1222-shots'))
            folder.mkdir(exist_ok=True,parents=True)
            def shot(name):
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                page.screenshot(path=folder/f'{name}-{width}.png',animations='disabled')
            saved_week = page.request.post(origin+'/api/v1/assistant/weekly', headers={'Origin':origin,'X-Public-Business':'1'},
                data={'week':'2025-09-29','version':0,'markdown':'## 秋日散步\n\n九月和十月交界的一周，湖畔的树叶开始变黄。'})
            assert saved_week.ok,saved_week.status
            page.locator('.dj-top [data-dj=calendar]').click()
            title=page.locator('.dj-calendar-title')
            title.click()
            expect(page.locator('.dj-months button')).to_have_count(12)
            title.click()
            expect(page.locator('.dj-decade button')).to_have_count(10)
            shot('years')
            page.locator('.dj-calendar [data-value=prev]').click()
            expect(page.locator('.dj-decade button').first).to_contain_text(str(int(day[:4])//10*10-10))
            page.locator('.dj-calendar [data-value=next]').click()
            for _ in range(int(day[:4])//10-202):
                page.locator('.dj-calendar [data-value=prev]').click()
            page.locator('.dj-decade [data-value="2025"]').click()
            page.locator('.dj-months [data-value="9"]').click()
            expect(page.locator('.dj-rating')).to_have_count(25)
            expect(page.locator('[data-points="9"] .dj-rating').first).to_have_text('9')
            expect(page.locator('.dj-stats')).to_contain_text('25 天有分')
            expect(page.locator('.dj-stats')).not_to_contain_text('最近评分')
            grid=page.locator('.dj-days')
            expect(grid.locator('.dj-week-empty')).to_have_count(0)
            box=grid.bounding_box()
            sunday=grid.locator('[data-value="2025-09-07"]').bounding_box()
            first=grid.locator('[data-value="2025-09-01"]').bounding_box()
            assert abs(sunday['y']-first['y']) < 1
            assert abs(sunday['x']+sunday['width']-box['x']-box['width']) < 2
            assert page.locator('.dj-calendar').evaluate('el=>el.scrollWidth<=el.clientWidth')
            page.mouse.move(0,0)
            shot('calendar')
            weekly=grid.locator('.dj-week-tag[data-week="2025-09-29"]')
            expect(weekly.locator('svg')).to_be_visible()
            expect(weekly).to_have_attribute('aria-label','2025-09-29 至 2025-10-05 周小结')
            row=grid.locator('[data-value="2025-09-30"]').bounding_box()
            tag=weekly.bounding_box()
            assert abs(tag['y']-row['y']) <= 4 and abs(tag['x']+tag['width']-box['x']-box['width'])<1 and tag['x']>=sunday['x']
            weekly.click()
            expect(page.locator('#weekly')).to_contain_text('树叶开始变黄')
            if width<=767:
                rect=page.locator('.modal-backdrop:has(#weekly) .modal').bounding_box()
                assert rect['y']<2 and abs(rect['height']-900)<2
            shot('week')
            page.locator('.modal-head button').click()
            page.locator('.dj-calendar [data-value=next]').click()
            expect(weekly).to_be_visible()
            page.locator('.dj-calendar [data-value=prev]').click()
            selected=page.locator('.dj-days [data-value="2025-09-01"]')
            selected.click()
            expect(page.locator('.dj-back')).to_be_visible()
            expect(page.locator('.dj-read')).to_contain_text('来源：旅行笔记')
            expect(page.locator('.dj-read')).not_to_contain_text('note_id')
            page.wait_for_timeout(500)
            page.locator('button.dj-pts').click()
            slider=page.locator('.dj-range')
            expect(slider).to_be_visible()
            page.wait_for_timeout(350)
            slider.evaluate('(el)=>window.firstSlider=el')
            rect=slider.bounding_box()
            x,y=rect['x'],rect['y']+rect['height']/2
            page.mouse.click(x+rect['width']*.25,y)
            page.mouse.move(x+rect['width']*.25,y)
            page.mouse.down()
            page.mouse.move(x+rect['width']*.66,y,steps=10)
            expect(page.locator('.dj-pts')).to_contain_text('7')
            with page.expect_response(lambda response: '/daily-scores/2025-09-01' in response.url and response.request.method=='PUT'
                                      and response.request.post_data_json.get('score')==7) as saved:
                page.mouse.up()
            assert saved.value.ok
            expect(slider).to_have_value('7')
            page.wait_for_timeout(400)
            assert slider.evaluate('(el)=>window.firstSlider===el')
            shot('day')
            page.locator('.dj-read').click()
            expect(slider).not_to_be_visible()
            page.go_back()
            expect(selected).to_have_attribute('aria-pressed','true')
            expect(selected).to_have_attribute('data-points','7')
            shot('calendar-return')
            page.go_forward()
            expect(page.locator('.dj-read')).to_contain_text('来源：旅行笔记')
            if width>=1100:
                skin=page.locator('html').get_attribute('data-skin')
                page.evaluate("document.documentElement.dataset.skin='night'")
            page.locator('.dj-back').click()
            expect(selected).to_have_attribute('aria-pressed','true')
            if width>=1100:
                # On long diary lists the desktop glass effect must not position the calendar against the list.
                expect(page.locator('.dj-calendar')).to_be_in_viewport(ratio=1)
                expect(page.locator('.dj-days [data-value="2025-09-30"]')).to_be_in_viewport(ratio=1)
                page.evaluate("v=>{const root=document.documentElement;if(v===null)root.removeAttribute('data-skin');else root.dataset.skin=v}",skin)
            selected.click()
            expect(page.locator('.dj-back')).to_be_visible()
            assert page.evaluate('window.__haoduoyuBack()')
            expect(selected).to_have_attribute('aria-pressed','true')
            page.locator('.dj-calendar [data-dj=unpick]').click()
            row=page.locator('[data-dj=day][data-date="2025-09-01"]').first
            expect(row).to_be_visible()
            expect(row).to_contain_text('仿真日记')
            expect(page.locator('.dj-when b')).to_have_text('2025年9月')
            row.scroll_into_view_if_needed()
            row_y=row.bounding_box()['y']
            row.click()
            expect(page.locator('.dj-back')).to_be_visible()
            page.go_back()
            expect(row).to_be_visible()
            page.wait_for_timeout(350)
            assert abs(row.bounding_box()['y']-row_y)<45,(row_y,row.bounding_box()['y'])
            expect(page.locator('.is-today.dj-day')).to_have_count(0)
            expect(page.locator('.dj-return')).to_be_visible()
            shot('list')
            page.evaluate("window.scrollTo({top:0,behavior:'instant'})")
            expect(page.locator('.dj-return')).to_be_in_viewport()
            shot('history')
            row.click()
            page.locator('.dj-back').click()
            expect(row).to_be_visible()
            page.locator('.dj-top [data-dj=calendar]').click()
            assert page.evaluate('window.__haoduoyuBack()')
            expect(page.locator('.dj-calendar')).not_to_be_visible()
            row.click()
            expect(page.locator('.dj-back')).to_be_visible()
            assert page.evaluate('window.__haoduoyuBack()')
            expect(row).to_be_visible()
            page.locator('.dj-return').click()
            expect(page.locator('.dj-day.is-today')).to_have_count(1)
            expect(page.locator('.dj-return')).not_to_be_visible()
            page.locator('[data-nav=settings]:visible').first.click()
            page.locator('[data-tab=ai]').first.click()
            for name,provider in [('口述转写','openai'),('日记整理','gemini')]:
                card=page.locator('[data-ai-provider='+provider+']')
                expect(card).to_be_visible(timeout=30000)
                expect(card.locator('[data-ai-do=add]')).not_to_be_visible()
                card.locator('summary.ai-settings-line').first.click()
                card.locator('[data-ai-do=add]').click()
                fake=secrets.token_hex(24)
                card.locator('[name=key]').fill(fake)
                card.locator('[name=note]').fill(name)
                card.locator('[type=submit]').click()
                expect(card.locator('.ai-key',has_text=name)).to_be_visible()
                assert fake not in page.content()
            shot('keys')
            page.locator('[data-ai-do=replace]').first.click()
            page.locator('[data-ai-do=cancel-key]').click()
            expect(page.locator('[data-ai-form=key]')).not_to_be_visible()
            expect(page.locator('.site-back:visible').first).to_be_visible()
            page.locator('.site-back:visible').first.click()
            expect(page.locator('#ai-key-settings')).not_to_be_visible()
            samples=[dict(id='item-'+mode,mode=mode,title=label,business_day=day,source='app',started_at=day+'T02:00:00Z',
                duration_ms=ms,status='done',status_label='已完成',version=1) for mode,label,ms in
                [('diary','湖边的早晨',740000),('long','摄影课 · 自然光与构图',2552000),('note','短句测试',4500)]]
            page.route(origin+'/api/v1/recordings',lambda route:route.fulfill(json={'data':{'days':[{'day':day,'label':'今天','items':samples}]}}))
            page.locator('.library-link:visible').first.click()
            expect(page.locator('.rl-kind-tabs button').nth(0)).to_have_text('全部')
            expect(page.locator('.rl-kind-tabs button').nth(1)).to_have_text('长录音')
            expect(page.locator('.rl-kind-tabs button').nth(2)).to_have_text('日记')
            expect(page.locator('.rl-list .rl-item')).to_have_count(2)
            expect(page.locator('.rl-list')).not_to_contain_text('短句测试')
            page.locator('.rl-kind-tabs [data-mode=diary]').click()
            expect(page.locator('.rl-list .rl-item')).to_have_count(1)
            expect(page.locator('.rl-list')).to_contain_text('湖边的早晨')
            expect(page.locator('.rl-kind-tabs [data-mode=diary]')).to_have_attribute('aria-pressed','true')
            page.locator('.rl-kind-tabs [data-mode=long]').click()
            expect(page.locator('.rl-kind-tabs [data-mode=long]')).to_have_attribute('aria-pressed','true')
            expect(page.locator('.rl-list .rl-item')).to_have_count(1)
            expect(page.locator('.rl-list')).to_contain_text('摄影课')
            page.locator('.rl-kind-tabs [data-mode=all]').click()
            expect(page.locator('.rl-kind-tabs [data-mode=all]')).to_have_attribute('aria-pressed','true')
            expect(page.locator('.rl-list .rl-item')).to_have_count(2)
            shot('library')
            assert not errors,errors
            print(width,'passed')
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)
if __name__=='__main__':
    for size in (375,1440):
        check(size)
