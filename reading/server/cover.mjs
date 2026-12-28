// 微信读书的封面图经网站转一手：浏览器不直接连第三方，对方也看不到是谁在看哪本书。
// 只认腾讯这几个图片域名，不带任何身份，只收图片。
import {json, missing, privateHeaders} from './http.mjs';

const hosts = /^(?:[a-z0-9-]+\.weread\.qq\.com|(?:wfqqreader|weread)-\d+\.(?:image|file)\.myqcloud\.com)$/;
// 自己传进微信读书的书，封面地址会跳到腾讯云上的一个临时地址，十分钟就过期，所以存不下来，每次都得从原地址走。
// 只有这一种地址跟着跳一次，而且必须跳到这一个域名、同一个编号；页面也不能直接拿它来取。
const imported = /^https:\/\/res\.weread\.qq\.com\/wrepub\/(CB_[A-Za-z0-9]+)_parsecover$/;
const store = 'wrco-40036.sh.gfp.tencent-cloud.com';
const limit = 2 * 1024 * 1024;
// 有的封面被标成通用二进制，只看文件开头认图片，不信对方写的类型。
function imageType(bytes) {
  const head = Array.from(bytes.subarray(0, 12), b => String.fromCharCode(b)).join('');
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (head.startsWith('\x89PNG\r\n')) return 'image/png';
  if (head.startsWith('GIF8')) return 'image/gif';
  return head.startsWith('RIFF') && head.slice(8) === 'WEBP' ? 'image/webp' : '';
}
const plain = url => url.protocol === 'https:' && !url.port && !url.username && !url.password;

export function coverUrl(id) {
  try {
    const url = new URL(atob(id.replaceAll('-', '+').replaceAll('_', '/')));
    if (url.protocol === 'http:') url.protocol = 'https:';
    if (!plain(url) || !hosts.test(url.hostname)) return null;
    url.hash = '';
    return url.href;
  } catch { return null; }
}
// 从 from 跳到 to 能不能跟。能跟就给出地址，不能就是 null。
export function coverJump(from, to) {
  try {
    const book = imported.exec(from)?.[1], url = new URL(to);
    return book && plain(url) && url.hostname === store && url.pathname === '/' + book + '/parsecover' ? url.href : null;
  } catch { return null; }
}

// 对方没写长度时也只收到上限为止，再多就断开，返回 null。
async function take(body) {
  const reader = body?.getReader(), parts = [];
  let size = 0;
  if (!reader) return null;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel(); return null; }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { bytes.set(part, at); at += part.byteLength; }
  return bytes;
}

// 502 是这个地址现在给不出图，页面记下来隔几天再试；503 是一时没连上。
const unavailable = status => json({error: 'COVER_UNAVAILABLE'}, status);
export async function handleCover(request, id) {
  const url = coverUrl(id);
  if (!url) return missing();
  try {
    const options = {redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(9000)])};
    // 跳转里带着会过期的签名，不能让中间的缓存留着。
    let response = await fetch(url, imported.test(url) ? options : {...options, cf: {cacheEverything: true, cacheTtlByStatus: {200: 604800}}});
    if (response.status === 302) {
      const next = coverJump(url, response.headers.get('location'));
      await response.body?.cancel();
      if (!next) return unavailable(502);
      response = await fetch(next, options);
    }
    if (response.status !== 200 || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel();
      return unavailable(response.status >= 500 || response.status === 429 ? 503 : 502);
    }
    const bytes = await take(response.body), type = bytes && imageType(bytes);
    if (!type) return unavailable(502);
    return new Response(bytes, {headers: {...privateHeaders, 'Content-Type': type}});
  } catch { return unavailable(503); }
}
