// 微信读书的封面图经网站转一手：浏览器不直接连第三方，对方也看不到是谁在看哪本书。
// 只认腾讯这几个图片域名，不带任何身份，不跟随跳转，只收图片。
import {json, missing, privateHeaders} from './http.mjs';

const hosts = /^(?:[a-z0-9-]+\.weread\.qq\.com|(?:wfqqreader|weread)-\d+\.(?:image|file)\.myqcloud\.com)$/;
const limit = 2 * 1024 * 1024;
// 有的封面被标成通用二进制，只看文件开头认图片，不信对方写的类型。
function imageType(bytes) {
  const head = Array.from(bytes.subarray(0, 12), b => String.fromCharCode(b)).join('');
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (head.startsWith('\x89PNG\r\n')) return 'image/png';
  if (head.startsWith('GIF8')) return 'image/gif';
  return head.startsWith('RIFF') && head.slice(8) === 'WEBP' ? 'image/webp' : '';
}

export function coverUrl(id) {
  try {
    const url = new URL(atob(id.replaceAll('-', '+').replaceAll('_', '/')));
    if (url.protocol === 'http:') url.protocol = 'https:';
    if (url.protocol !== 'https:' || url.port || url.username || url.password || !hosts.test(url.hostname)) return null;
    url.hash = '';
    return url.href;
  } catch { return null; }
}

export async function handleCover(request, id) {
  const url = coverUrl(id);
  if (!url) return missing();
  try {
    const response = await fetch(url, {redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(9000)]),
      cf: {cacheEverything: true, cacheTtlByStatus: {200: 604800}}});
    if (response.status !== 200 || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel();
      return json({error: 'COVER_UNAVAILABLE'}, 502);
    }
    const bytes = new Uint8Array(await response.arrayBuffer()), type = imageType(bytes);
    if (!type || bytes.byteLength > limit) return json({error: 'COVER_UNAVAILABLE'}, 502);
    return new Response(bytes, {headers: {...privateHeaders, 'Content-Type': type}});
  } catch { return json({error: 'COVER_UNAVAILABLE'}, 502); }
}
