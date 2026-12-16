// Two real browser sessions against tests/auto-sync-browser-server.mjs (loopback, synthetic data only):
// A saves, B follows within a minute or at once when its window comes back; B's half-typed text survives.
// Usage: node tests/browser-auto-sync.cjs <origin> <screenshot-dir>   (needs playwright-core and a Chromium)
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const origin = process.argv[2] || 'http://127.0.0.1:8811', out = process.argv[3] || 'artifacts/auto-sync';
const fast = process.env.AUTO_SYNC_FAST === '1';
const run = Date.now().toString(36).slice(-4);
const T = text => text + ' #' + run;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function device(browser, name, viewport, isMobile = false) {
  const context = await browser.newContext({viewport, isMobile, hasTouch: isMobile, serviceWorkers: 'block'});
  const page = await context.newPage();
  page.api = [];
  page.on('request', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/v1/')) page.api.push({t: Date.now(), m: r.method(), p: u.pathname + u.search}); });
  page.on('pageerror', e => log(name, 'pageerror', e.message));
  // Public workspace, as in production: no sign-in.
  await page.goto(origin + '/?page=todos');
  await page.waitForSelector('#todo-text');
  await page.waitForFunction(() => [...document.querySelectorAll('.sync-status')].some(n => n.textContent.includes('同步')), null, {timeout: 15000});
  page.label = name;
  return page;
}
const texts = page => page.$$eval('#daily-todos .daily-todo-text, .daily-todo-text', ns => ns.map(n => n.textContent.trim()));
async function addTodo(page, text) {
  await page.fill('#todo-text', text);
  await page.press('#todo-text', 'Enter');
  await page.waitForFunction(t => [...document.querySelectorAll('.daily-todo-text')].some(n => n.textContent.includes(t)), text);
}
// Another device saving, without leaving the page it is on.
async function addTodoVia(page, text) {
  await page.evaluate(async t => {
    const date = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const r = await fetch('/api/v1/todos', {method: 'POST', credentials: 'same-origin',
      headers: {'Content-Type': 'application/json', 'X-Public-Business': '1'}, body: JSON.stringify({id: crypto.randomUUID(), date, text: t})});
    if (!r.ok) throw new Error('save ' + r.status);
  }, text);
}
async function waitFor(page, text, ms) {
  const start = Date.now();
  await page.waitForFunction(t => [...document.querySelectorAll('.daily-todo-text,.todo-future-text,[data-future-todo-id]')]
    .some(n => (n.textContent || n.closest('li')?.textContent || '').includes(t)) ||
    document.body.innerText.includes(t), text, {timeout: ms});
  return Date.now() - start;
}
async function away(page) {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'hidden'});
    document.dispatchEvent(new Event('visibilitychange'));
  });
}
async function back(page) {
  // Triggers closer than 5 s to the last check count as the same return (focus + visibilitychange arrive together).
  await page.waitForTimeout(5500);
  const at = Date.now();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'visible'});
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  return at;
}
(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
  const report = {};
  try {
    const a = await device(browser, 'A-desktop', {width: 1440, height: 900});
    const b = await device(browser, 'B-phone', {width: 390, height: 844}, true);
    await b.screenshot({path: out + '/b-390-start.png'});
    await a.screenshot({path: out + '/a-1440-start.png'});

    // 1. Within a minute, B doing nothing.
    if (!fast) {
      await addTodo(a, T('电脑上加的一条'));
      const ms = await waitFor(b, T('电脑上加的一条'), 70000);
      report.intervalFollowMs = ms; log('B followed A on its own in', ms, 'ms');
    }
    // 2. Window comes back: immediately.
    await away(b);
    await addTodo(a, T('切回窗口就看到'));
    await b.waitForTimeout(1500);
    assert.ok(!(await texts(b)).includes(T('切回窗口就看到')), 'hidden window does not update');
    const t0 = await back(b);
    await waitFor(b, T('切回窗口就看到'), 5000);
    report.returnFollowMs = Date.now() - t0; log('B caught up on return in', report.returnFollowMs, 'ms');

    // 3. B typing: never overwritten, caret kept; the update lands after.
    await b.click('#todo-text'); await b.type('#todo-text', '写了一半');
    await b.evaluate(() => { const i = document.querySelector('#todo-text'); i.setSelectionRange(2, 2); });
    await addTodo(a, T('打字时别处加的'));
    await back(b); // a return check while typing
    await b.waitForTimeout(3000);
    const typing = await b.evaluate(() => ({value: document.querySelector('#todo-text').value, focused: document.activeElement?.id,
      caret: document.querySelector('#todo-text').selectionStart, status: document.querySelector('.sync-status')?.textContent}));
    log('while typing', typing);
    assert.equal(typing.value, '写了一半'); assert.equal(typing.focused, 'todo-text'); assert.equal(typing.caret, 2);
    assert.ok(!(await texts(b)).includes(T('打字时别处加的')), 'no repaint under the cursor');
    await b.screenshot({path: out + '/b-390-typing.png'});
    await b.evaluate(() => document.activeElement.blur());
    await waitFor(b, T('打字时别处加的'), 5000);
    assert.equal(await b.inputValue('#todo-text'), '写了一半', 'draft kept after the update');
    report.typingSafe = true;
    await b.fill('#todo-text', '');

    // 4. 未来待办 on both.
    await a.goto(origin + '/?page=todos&todo_panel=future'); await a.waitForSelector('#todo-future-text');
    await b.goto(origin + '/?page=todos&todo_panel=future'); await b.waitForSelector('#todo-future-text');
    await b.waitForTimeout(1000);
    await a.fill('#todo-future-text', T('未来待办同步测试')); await a.press('#todo-future-text', 'Enter');
    await a.waitForFunction(t => document.body.innerText.includes(t), T('未来待办同步测试'));
    await away(b); await back(b);
    await waitFor(b, T('未来待办同步测试'), 5000); report.future = true; log('未来待办 followed');

    // 4b. 碎碎念: A sends one, B follows on return; B's half-written entry is kept until B sends it.
    const notesText = page => page.evaluate(() => document.querySelector('#daily-notes')?.innerText || '');
    async function sendNote(page, text) {
      await page.click('[data-notes-action=new]');
      await page.keyboard.type(text);
      await page.click('.note-entry-editing:not([hidden]) [data-note-entry-action=save]');
      await page.waitForFunction(t => [...document.querySelectorAll('.note-entry-saved')].some(n => n.innerText.includes(t)), text);
    }
    await a.goto(origin + '/?page=notes'); await a.waitForSelector('[data-notes-action=new]:not([hidden])');
    await b.goto(origin + '/?page=notes'); await b.waitForSelector('[data-notes-action=new]:not([hidden])');
    await sendNote(a, T('碎碎念同步'));
    await back(b);
    await b.waitForFunction(t => document.querySelector('#daily-notes')?.innerText.includes(t), T('碎碎念同步'), {timeout: 5000});
    log('碎碎念 followed');
    await b.click('[data-notes-action=new]'); await b.keyboard.type('B 写到一半');
    await sendNote(a, T('B 编辑时 A 发的'));
    await back(b); await b.waitForTimeout(3000);
    const bNotes = await notesText(b);
    assert.ok(!bNotes.includes(T('B 编辑时 A 发的')), 'open editor is not repainted');
    assert.equal(await b.evaluate(() => document.activeElement?.value), 'B 写到一半');
    await b.screenshot({path: out + '/b-390-notes-editing.png'});
    await b.click('.note-entry-editing:not([hidden]) [data-note-entry-action=save]');
    await b.waitForFunction(t => document.querySelector('#daily-notes')?.innerText.includes(t), T('B 编辑时 A 发的'), {timeout: 70000});
    assert.ok((await notesText(b)).includes('B 写到一半'));
    report.notes = true; log('碎碎念 kept the draft, then merged');
    // 4c. 想法池 re-reads when something changed.
    await b.goto(origin + '/?page=ideas'); await b.waitForSelector('.ideas-page');
    await addTodoVia(a, T('想法池页也要跟上'));
    b.api.length = 0; await back(b); await b.waitForTimeout(2000);
    assert.ok(b.api.some(r => r.p === '/api/v1/ideas'), '想法池 re-read after a change');
    report.ideas = true; log('想法池 re-read');

    // 5. Idle cost on B (todos page, nothing changes).
    await b.goto(origin + '/?page=todos'); await b.waitForSelector('#todo-text'); await b.waitForTimeout(3000);
    const from = Date.now(); b.api.length = 0;
    const idle = fast ? 65000 : 185000;
    await b.waitForTimeout(idle);
    const counts = {};
    for (const r of b.api) counts[r.m + ' ' + r.p.split('?')[0]] = (counts[r.m + ' ' + r.p.split('?')[0]] || 0) + 1;
    report.idle = {minutes: (Date.now() - from) / 60000, counts};
    log('idle requests', JSON.stringify(report.idle));

    for (const [page, w] of [[b, 390], [b, 412], [a, 1440]]) {
      await page.setViewportSize({width: w, height: w > 500 ? 900 : 844});
      await page.goto(origin + '/?page=todos'); await page.waitForSelector('#todo-text');
      await page.waitForSelector('.daily-todo-text');
      await page.waitForFunction(() => [...document.querySelectorAll('.sync-status')].some(n => n.offsetParent && n.textContent));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(overflow, false, 'no horizontal scroll at ' + w);
      await page.screenshot({path: `${out}/${page.label}-${w}.png`});
    }
    // 6. Offline label (no popup).
    await b.context().setOffline(true);
    await b.evaluate(() => window.dispatchEvent(new Event('offline')));
    await b.waitForFunction(() => document.querySelector('.sync-status')?.textContent === '离线，会自动重试');
    await b.screenshot({path: out + '/b-412-offline.png'});
    await b.context().setOffline(false);
    console.log(JSON.stringify(report));
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
