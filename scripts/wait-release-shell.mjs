// Call on the actual Playwright page used for production acceptance with serviceWorkers: 'block'.
export async function waitForReleaseShell(page, url, {
  expected, previous, cutoverAt, timeoutMs = 180_000, onSample
}) {
  if (![expected, previous].every(hash => /^[a-f0-9]{64}$/.test(hash)) || expected === previous)
    throw new Error('Expected distinct, verified release and rollback shell digests');
  const started = Date.parse(cutoverAt);
  if (!Number.isFinite(started) || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
    throw new Error('Expected a deployment timestamp and a positive timeout');
  const deadline = started + timeoutMs;
  while (Date.now() < deadline) {
    const response = await page.goto(url, {waitUntil:'domcontentloaded', timeout:Math.max(1, deadline - Date.now())});
    if (!response || response.status() !== 200 || response.fromServiceWorker() || response.url() !== url)
      throw new Error('Expected an HTTP 200 network response for the release page');
    let readTimer, marker;
    try {
      marker = await Promise.race([
        page.evaluate(() => document.querySelector('meta[name="haoduoyu-shell-version"]')?.content),
        new Promise((_, reject) => {
          readTimer = setTimeout(() => reject(new Error('Production shell read exceeded the propagation deadline')), Math.max(1, deadline - Date.now()));
        })
      ]);
    } finally { clearTimeout(readTimer); }
    const now = Date.now();
    onSample?.({at:new Date(now).toISOString(), marker});
    if (now > deadline) break;
    if (marker === expected) return response;
    if (marker !== previous) throw new Error('Unknown or missing production shell marker');
    await page.waitForTimeout(Math.min(5000, deadline - now));
  }
  throw new Error('Production did not serve the expected shell before the propagation deadline');
}
