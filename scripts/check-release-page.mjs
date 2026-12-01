import {createHash} from 'node:crypto';

const files = {'/app.js':'js', '/mobile.css':'css'};
const hash = body => createHash('sha256').update(body).digest('hex');
// Cloudflare Web Analytics inserts this tag into HTML served to browsers; it is not part of the Worker's bytes.
const beacon = /<script[^>]*src="https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js[^"]*"[^>]*><\/script>\s*/g;
export const releaseHtml = body => Buffer.from(Buffer.from(body).toString('utf8').replace(beacon, ''), 'utf8');

export async function readReleaseNavigation(page, url, report, timeout) {
  const replies = new Map(), frame = page.mainFrame();
  const remember = response => {
    const address = new URL(response.url());
    if (address.origin !== new URL(url).origin || response.request().frame() !== frame) return;
    if (response.request().isNavigationRequest()) {
      replies.clear();
      replies.set('html', response);
    } else if (Object.hasOwn(files, address.pathname)) replies.set(files[address.pathname], response);
  };
  page.on('response', remember);
  try {
    const response = await page.goto(url, {waitUntil:'domcontentloaded', timeout});
    if (!response || response.url() !== url) throw new Error('Unexpected release page or redirect');
    report.marker = await page.evaluate(() => document.querySelector('meta[name="haoduoyu-shell-version"]')?.content ?? null);
  } finally {
    page.off('response', remember);
    const reads = await Promise.allSettled(['html','js','css'].map(async key => {
      const response = replies.get(key);
      if (!response) return;
      const asset = report.assets[key] = {
        sha256:null, status:response.status(), fromServiceWorker:response.fromServiceWorker(),
        shell:new URL(response.url()).searchParams.get('__shell')
      };
      const body = await response.body();
      asset.rawSha256 = hash(body);
      asset.sha256 = key === 'html' ? hash(releaseHtml(body)) : asset.rawSha256;
    }));
    const failure = reads.find(read=>read.status==='rejected');
    if (failure) throw failure.reason;
  }
  for (const key of ['html','js','css']) {
    const asset = report.assets[key];
    if (!asset || asset.status !== 200 || asset.fromServiceWorker)
      throw new Error('Missing or unhealthy network response for '+key);
  }
}

// navigate must load a fresh document. inspect checks existing behavior even on mixed assets.
// Throw for a regression; return the names of missing enhancements for retryable observations.
export async function checkReleasePage({url, expected, cutoverAt, timeoutMs=180_000,
  navigate, inspect, record, sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}) {
  const deadline = Date.parse(cutoverAt) + timeoutMs;
  if (!Number.isFinite(deadline) || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 ||
      !['html','js','css','marker'].every(key => /^[0-9a-f]{64}$/.test(expected[key])))
    throw new Error('Invalid deployment timestamp, timeout or expected release digests');
  let lastMatchedFailure = false;
  for (let attempt=0; attempt<=3 && Date.now()<deadline; attempt++) {
    const visit = {url, attempt:attempt+1, at:new Date().toISOString(), marker:null,
      assets:{html:null,js:null,css:null}, observations:{}, missing:[]};
    let timer, expiredVisit = false;
    const visitPage = async () => {
      const remaining = Math.max(1,deadline-Date.now());
      await navigate(visit,remaining);
      if (expiredVisit) return;
      visit.matched = visit.marker === expected.marker && ['html','js','css'].every(key=>
        visit.assets[key]?.sha256 === expected[key] && (key==='html' || visit.assets[key].shell === expected.marker));
      record(visit);
      visit.missing = await inspect(visit);
      if (!Array.isArray(visit.missing)) throw new Error('Expected a list of missing feedback checks');
    };
    const expired = Symbol('deadline');
    try {
      const outcome = await Promise.race([visitPage(),new Promise(resolve=>{
        timer=setTimeout(()=>resolve(expired),Math.max(1,deadline-Date.now()));
      })]);
      if (outcome === expired) {
        expiredVisit=true; lastMatchedFailure=false;
        visit.verdict='timed-out'; record(visit);
        break;
      }
    } catch (error) {
      visit.verdict='regression'; visit.error=error.message; record(visit);
      throw error;
    } finally {clearTimeout(timer);}
    if (visit.matched && !visit.missing.length) {
      visit.verdict='passed'; record(visit); return 'passed';
    }
    lastMatchedFailure = visit.matched && visit.missing.length > 0;
    visit.verdict = visit.matched ? 'missing-feedback' : 'version-pending';
    record(visit);
    if (attempt < 3 && Date.now() < deadline) {
      // Allow propagation between independent navigations while reserving time for the final checks.
      await sleep(Math.min(30_000, Math.max(1,Math.floor((deadline-Date.now())/(4-attempt)))));
    }
  }
  if (lastMatchedFailure) throw new Error('Feedback still missing on verified release assets: '+url);
  return 'unconfirmed';
}
