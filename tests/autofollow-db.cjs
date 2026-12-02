const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {chromium} = require('playwright-core');

async function main() {
  const browser = await chromium.launch({executablePath: process.env.TEST_CHROMIUM_PATH});
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => {
      const module = new URL(route.request().url()).pathname === '/db.mjs';
      return route.fulfill({contentType: module ? 'text/javascript' : 'text/html',
        body: module ? readFileSync('web/offline/db.mjs') : '<title>隔离数据库演练</title>'});
    });
    await page.goto('https://fixture.invalid/');
    await page.evaluate(async () => {
      const {openOfflineDB} = await import('/db.mjs');
      (await openOfflineDB()).close();
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('haoduoyu-offline', 3);
        req.onupgradeneeded = () => {
          req.result.createObjectStore('future-only');
          req.transaction.objectStore('meta').put({key:'draft', text:'候选草稿'});
          req.transaction.objectStore('outbox').put({key:'future', protocol:99});
        };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => { req.result.close(); resolve(); };
      });
    });
    for (let boot = 0; boot < 2; boot++) {
      await page.reload();
      const result = await page.evaluate(async () => {
        const {openOfflineDB} = await import('/db.mjs');
        const db = await openOfflineDB();
        try {
          return await db.transaction(['meta','outbox'], 'readonly', async tx =>
            [await tx.get('meta','draft'), await tx.get('outbox','future')]);
        } finally { db.close(); }
      });
      assert.deepEqual(result, [{key:'draft', text:'候选草稿'}, {key:'future', protocol:99}]);
    }
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
