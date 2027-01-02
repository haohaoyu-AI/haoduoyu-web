// node scripts/build.mjs 后运行。仅使用本机合成 Worker 与合成响应，不访问外网、不读私料。
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {shift} from '../src/lib/time.mjs';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, {recursive: true});

const server = spawn(process.execPath, ['tests/heart-dialogue-browser-server.mjs', '--calendar', '--diary-list'], {
  cwd: new URL('../', import.meta.url),
  stdio: ['ignore', 'pipe', 'inherit'],
});

let browser;
try {
  const {origin, today} = JSON.parse(String((await once(server.stdout, 'data'))[0]));
  assert.equal(new URL(origin).hostname, '127.0.0.1');

  // 合成跨月/元旦边界数据：基于 server 的 today（2027-01-02 或当前北京时间），确保覆盖最近 30 天内跨月 + 30 天外更早记录
  const d1 = shift(today, -1);   // 昨天（如 2027-01-01 或前一天）
  const d2 = shift(today, -5);   // 跨月到上月（如 2026-12-28）
  const d3 = shift(today, -29);  // 第 30 天边界（窗口最早一天）
  const dOld = shift(today, -45); // 窗口外（更早月份）
  const prevMonth = d2.slice(0, 7);
  const oldMonth = dOld.slice(0, 7);

  const syntheticCatalog = [
    {id: 'syn-1', date: d1, title: '岁末与新年第一页', summary: '把旧年最后一页写完，翻开新的一页。', score: 9, mark: 'm1'},
    {id: 'syn-2', date: d2, title: '冬日里的一束光', summary: '四点钟的阳光斜斜落在墙上，读完了最后一章。', score: 8, mark: 'm2'},
    {id: 'syn-3', date: d3, title: '三十天边界手记', summary: '刚好落在含今天滚动三十天的最早一天。', score: 7, mark: 'm3'},
    {id: 'syn-old', date: dOld, title: '更早月份的旧手记', summary: '默认最近30天不显示，点继续查看更早的记录后出现。', score: 8, mark: 'm4'},
  ];

  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || undefined,
  });

  for (const [width, height] of [[1280, 800], [390, 844]]) {
    const mobile = width < 768;
    const errors = [];
    const ctx = await browser.newContext({
      serviceWorkers: 'block',
      isMobile: mobile,
      hasTouch: mobile,
      viewport: {width, height},
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
    });

    await ctx.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();

      if (url.pathname.endsWith('/drive-archive/diaries/catalog')) {
        return route.fulfill({json: {data: {version: 'syn-v1', items: syntheticCatalog.map(r => [r.id, r.date, r.title, r.score, r.mark])}}});
      }
      if (url.pathname.endsWith('/drive-archive/diaries/texts')) {
        return route.fulfill({json: {data: {items: syntheticCatalog.map(r => ({id: r.id, mark: r.mark, body: r.summary, summary: r.summary}))}}});
      }
      if (url.pathname.endsWith('/drive-archive/recordings/days')) {
        return route.fulfill({json: {data: {days: [[d1, 2], [d2, 1]]}}});
      }
      if (url.pathname.endsWith('/assistant/monthly')) {
        const items = [{month: prevMonth, markdown: `## ${prevMonth} 月小结\n\n合成月小结正文。`, version: 1}];
        if (!url.search) return route.fulfill({json: {data: {items: items.map(({month, version}) => ({month, version}))}}});
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        return route.fulfill({json: {data: {items: items.filter(r => r.month >= from && r.month <= to)}}});
      }
      return route.continue();
    });

    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', e => errors.push(String(e)));

    const shot = async name => {
      const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      assert.equal(noOverflow, true, `horizontal overflow at ${width}px on ${name}`);
      if (!shots) return;
      await page.mouse.move(0, 0);
      await page.screenshot({path: `${shots}/${name}-${width}.png`, animations: 'disabled'});
    };

    // 从普通人首页入口登录并点导航进入日记
    await page.goto(origin + '/?page=todos');
    await page.fill('#username', 'synthetic-admin');
    await page.fill('#password', 'Integration-only-password-2026!');
    await page.click('#login-form button[type=submit]');
    await page.waitForSelector('.shell[data-user]');

    await page.locator('[data-nav=diary]:visible').first().click();
    await page.locator('.dj-when b').filter({hasText: '最近30天'}).waitFor();
    await page.locator(`.dj-tl .dj-day[data-date="${d1}"]`).waitFor();
    await page.locator(`.dj-tl .dj-day[data-date="${d3}"]`).waitFor();

    // 确认没有日记录音页签，且存在 D 的统一挂载槽
    assert.equal(await page.locator('#diary').evaluate(el => el.textContent.includes('日记录音')), false);
    assert.equal(await page.locator('#diary [data-dj-slot="timepost"][data-dj-timepost]').count(), 1);

    // 确认空当天仍在顶部，且窗口外的旧记录默认不出现
    assert.equal(await page.locator('.dj-day.is-today').count(), 1);
    assert.equal(await page.locator(`.dj-tl .dj-day[data-date="${dOld}"]`).count(), 0);

    // 确认跨月去重（无重复 data-date）
    const datesBefore = await page.locator('.dj-tl .dj-day[data-date]').evaluateAll(els => els.map(el => el.dataset.date));
    assert.equal(new Set(datesBefore).size, datesBefore.length, 'duplicate dates in recent list');
    assert.equal(datesBefore.includes(today), false, 'today should not duplicate in timeline');

    // 确认有评分、原声小话筒、月小结
    assert.ok(await page.locator(`.dj-tl .dj-day[data-date="${d1}"] .dj-mic`).count() >= 1);
    assert.ok(await page.locator(`.dj-tl .dj-day[data-date="${d1}"] em`).textContent().then(t => t.includes('9 分')));

    await shot('diary-recent-default');

    // 按需向前翻：点击「继续查看更早的记录」
    const moreBtn = page.locator('[data-dj="more"]');
    await moreBtn.filter({hasText: '继续查看更早的记录'}).waitFor();
    await moreBtn.click();
    await page.locator(`.dj-tl .dj-day[data-date="${dOld}"]`).waitFor();
    const datesAfter = await page.locator('.dj-tl .dj-day[data-date]').evaluateAll(els => els.map(el => el.dataset.date));
    assert.equal(new Set(datesAfter).size, datesAfter.length, 'duplicate dates after loading older');
    await shot('diary-recent-older');

    // 手选月份 -> 回到今天（回到最近30天）
    await page.locator('[data-dj="pick"]').click();
    await page.locator('[data-dj="recentmonths"]').waitFor();
    await page.locator('[data-dj="pickok"]').click();
    await page.locator('[data-dj="today"]').waitFor();
    await page.locator('[data-dj="today"]').click();
    await page.locator('.dj-when b').filter({hasText: '最近30天'}).waitFor();

    // 日历与搜索回归
    await page.locator('[data-dj="calendar"]').click();
    await page.locator('.dj-calendar').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('[data-dj="find"]').click();
    await page.locator('.dj-tools input').waitFor();
    await page.locator('[data-dj="cancel"]').click();

    assert.deepEqual(errors, [], `page errors at ${width}px: ${errors.join('; ')}`);
    await ctx.close();
  }
  console.log('browser-diary-recent PASS (1280x800 + 390x844)');
} finally {
  await browser?.close();
  server.kill();
}
