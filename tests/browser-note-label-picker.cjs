// Run from the repo root with Playwright available, once per width (360 or 1280).
// All requests are intercepted, including the app shell. No live account or writes.
const { chromium } = require('playwright');
const fs = require('fs'),
  assert = require('assert');
(async () => {
  const browser = await chromium.launch({
    args: ['--single-process', '--no-zygote', '--disable-gpu', '--disable-dev-shm-usage'],
  });
  try {
    for (const width of [Number(process.argv[2] || 360)]) {
      const page = await browser.newPage({
        viewport: { width, height: 800 },
        isMobile: width < 500,
        hasTouch: width < 500,
        serviceWorkers: 'block',
      });
      page.setDefaultTimeout(3500);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      let reads = 0;
      let hold;
      await page.route('**/*', async (r) => {
        const u = new URL(r.request().url()),
          path = u.pathname.replace('/api/v1', ''),
          q = Object.fromEntries(u.searchParams);
        if (!u.pathname.startsWith('/api/')) {
          const file = 'public' + (path === '/' ? '/index.html' : path);
          return fs.existsSync(file) ? r.fulfill({ path: file }) : r.abort();
        }
        let data = {};
        if (path.includes('scope')) data = { scope_id: 'a'.repeat(64), complete: true, projection: 'current' };
        if (path === '/auth/me') data = { id: 'demo', username: '演示', csrfToken: 'demo', publicBusiness: true };
        if (path === '/accounts') data = [];
        if (path === '/note-entries/labels') {
          if (r.request().method() === 'POST') {
            if (hold) await hold;
            data = { labels_version: 2, name: r.request().postDataJSON().name };
          } else {
            reads++;
            data = {
              labels_version: 3,
              usage: [
                ['读书', 15],
                ['散步', 10],
                ['生活', 5],
              ],
              archived_labels: [],
              labels: [
                '旅行',
                '灵感',
                '读书',
                '散步',
                '运动',
                '电影',
                '早餐',
                '日常',
                '家庭',
                '摄影',
                '学习',
                '朋友',
                '周末',
                '音乐',
                '想法池',
                ...Array.from({ length: 30 }, (_, i) => '测试' + i),
              ].map((name) => ({ name })),
            };
          }
        }
        if (path === '/note-entries')
          data = {
            ...q,
            can_edit: true,
            labels_version: Number(r.request().headers()['x-note-labels-version']),
            entries: [],
          };
        if (path === '/daily-notes')
          data = { ...q, text: '', version: 0, deleted: false, can_edit: true, updated_at: null };
        return r.fulfill({ json: { data } });
      });
      await page.goto('http://localhost/?page=notes');
      await page.waitForFunction(() => document.body.innerText.includes('这一天还没有记录'));

      await page.evaluate(() => document.querySelector('[data-notes-action=new]')?.click());
      const editor = page.locator('[data-note-entry-editor]'),
        panel = page.locator('.note-label-picker');
      await editor.fill('傍晚沿着河边走了一圈。');
      await panel.waitFor();
      const before = reads;
      assert.equal(await panel.locator('button').first().getAttribute('data-choice'), '读书');
      const click = async (loc) => (width < 500 ? loc.tap() : loc.click());
      await click(panel.locator('[data-choice=散步]'));
      await click(panel.locator('[data-choice=读书]'));
      fs.mkdirSync('artifacts/note-picker', { recursive: true });
      const shot = async (name) => {
        await page.waitForTimeout(150);
        await page.screenshot({ path: 'artifacts/note-picker/' + width + name + '.png' });
      };
      await shot('open');
      await page.keyboard.press('Escape');
      assert(!(await panel.isVisible()));
      await shot('closed');
      await click(editor);
      await editor.fill('傍晚沿着河边走了一圈。#河岸');
      await shot('create');
      await click(panel.locator('[data-create]'));
      await page.locator('.note-entry-label-options label').filter({ hasText: '河岸' }).waitFor();
      assert.equal(await editor.inputValue(), '傍晚沿着河边走了一圈。');
      await click(page.locator('.note-entry-label-options label').filter({ hasText: '散步' }));
      await page.mouse.click(4, 4);
      assert(!(await panel.isVisible()));
      await click(editor);
      await editor.fill('正文＃旅');
      await click(panel.locator('[data-choice=旅行]'));
      assert.equal(await editor.inputValue(), '正文');
      await editor.dispatchEvent('compositionstart');
      await page.keyboard.press('Escape');
      assert(await panel.isVisible());
      await editor.dispatchEvent('compositionend');
      if (width < 500) {
        await page.setViewportSize({ width, height: 420 });
        await shot('keyboard');
      }
      await click(panel.locator('[data-choice=测试29]'));
      assert.equal(reads, before);
      await page.setViewportSize({ width, height: 800 });
      for (const mode of ['续写', '失焦', '换稿']) {
        const original = '测试正文#' + mode;
        await editor.fill(original);
        let release;
        hold = new Promise((resolve) => {
          release = resolve;
        });
        const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/note-entries/labels'));
        await click(panel.locator('[data-create]'));
        await sent;
        if (mode === '续写') await editor.fill(original + ' 继续写');
        if (mode === '失焦') await editor.blur();
        if (mode === '换稿') {
          const old = await editor.getAttribute('id');
          await click(page.locator('[data-notes-action=collapse]'));
          await page.evaluate(() => document.querySelector('[data-notes-action=new]').click());
          await editor.fill('另一篇正文');
          assert.notEqual(await editor.getAttribute('id'), old);
        }
        const expected = await editor.inputValue();
        const focus = await page.evaluate(() => document.activeElement.id);
        release();
        await page.locator('.note-entry-label-options input[value="' + mode + '"]').waitFor({ state: 'attached' });
        assert.equal(await editor.inputValue(), expected);
        assert.equal(await page.evaluate(() => document.activeElement.id), focus);
        assert(!(await page.locator('.note-entry-label-options input[value="' + mode + '"]').isChecked()));
      }
      assert.deepEqual(errors, []);
      console.log(width, 'pass', await page.locator('.note-entry-label-options').innerText());
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
