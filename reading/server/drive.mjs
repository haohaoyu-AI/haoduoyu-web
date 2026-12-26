import {json, missing, privateHeaders} from './http.mjs';

const audience = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/drive.readonly';
const files = 'https://www.googleapis.com/drive/v3/files';
const folderType = 'application/vnd.google-apps.folder';
const fields = 'id,name,mimeType,parents,trashed,size,version,capabilities(canDownload)';
const mime = {txt: 'text/plain', epub: 'application/epub+zip', pdf: 'application/pdf'};
const driveId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,180}$/.test(value);
const positive = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const encode = value => new TextEncoder().encode(value);
const unavailable = () => new Error('DRIVE_UNAVAILABLE');

// 专用 Secret。绝不借用站内日记、录音或用户登录的凭据。
function configuration(raw, owner) {
  if (typeof raw !== 'string' || !raw) return null;
  let cfg;
  try { cfg = JSON.parse(raw); } catch { return null; }
  if (cfg?.owner_id !== owner || !driveId(cfg.folder_id) || cfg.folder_id === 'root' ||
      cfg.type !== 'service_account' || cfg.sub || cfg.refresh_token || typeof cfg.client_email !== 'string' ||
      (cfg.private_key_id !== undefined && !driveId(cfg.private_key_id)) ||
      !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(cfg.client_email) ||
      typeof cfg.private_key !== 'string') return null;
  // Accept a single PKCS#8 block, never a bundle or trailing material.
  const block = /^-----BEGIN PRIVATE KEY-----\n([A-Za-z0-9+/\n]+={0,2})\n-----END PRIVATE KEY-----$/.exec(
    cfg.private_key.trim().replaceAll('\r\n', '\n'));
  if (!block) return null;
  return {...cfg, private_key: block[1].replaceAll('\n', '')};
}

async function discard(response) {
  await response.body?.cancel().catch(() => {});
}

async function readJson(response) {
  if (response.status !== 200) {
    await discard(response);
    throw unavailable();
  }
  return response.json();
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function authorize(config, signal) {
  const iat = Math.floor(Date.now() / 1000);
  const encoded = value => base64url(encode(JSON.stringify(value)));
  const header = encoded({alg: 'RS256', typ: 'JWT', kid: config.private_key_id});
  const claims = encoded({iss: config.client_email, scope, aud: audience, iat, exp: iat + 300});
  const unsigned = header + '.' + claims;
  const der = Uint8Array.from(atob(config.private_key), c => c.charCodeAt(0));
  const algorithm = 'RSASSA-PKCS1-v1_5';
  const key = await crypto.subtle.importKey('pkcs8', der, {name: algorithm, hash: 'SHA-256'}, false, ['sign']);
  const signature = await crypto.subtle.sign(algorithm, key, encode(unsigned));
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: unsigned + '.' + base64url(new Uint8Array(signature))
  });
  const token = await readJson(await fetch(audience, {
    method: 'POST', redirect: 'manual', cache: 'no-store', signal,
    headers: {'content-type': 'application/x-www-form-urlencoded'}, body: body.toString()
  }));
  if (typeof token.access_token !== 'string' || !/^\S+$/.test(token.access_token) ||
      (token.scope !== undefined && token.scope !== scope)) throw unavailable();
  return 'Bearer ' + token.access_token;
}

// 只允许 Google 的媒体下载跳转。离开 Drive API 后永远不再附带授权。
async function media(url, authorization, signal) {
  const headers = {authorization, 'Accept-Encoding': 'identity'};
  for (let hop = 0; hop <= 3; hop++) {
    const response = await fetch(url, {headers: {...headers}, signal, redirect: 'manual', cache: 'no-store'});
    if (response.status === 200 && response.body) return response;
    await discard(response);
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) throw unavailable();
    const next = new URL(location, url);
    if (next.protocol !== 'https:' || next.port || next.username || next.password ||
        !(next.hostname.endsWith('.googleusercontent.com') || next.hostname === 'drive.usercontent.google.com'))
      throw unavailable();
    delete headers.authorization;
    url = next.href;
  }
  throw unavailable();
}

async function bookOf(file, folder, owner) {
  if (!driveId(file?.id) || typeof file.name !== 'string' || file.trashed !== false ||
      !Array.isArray(file.parents) || file.parents.length !== 1 || file.parents[0] !== folder ||
      !positive(file.version) || !positive(file.size) || file.capabilities?.canDownload !== true)
    return null;
  const format = /\.(txt|pdf|epub)$/i.exec(file.name)?.[1].toLowerCase();
  const size = Number(file.size);
  if (!format || size > (format === 'txt' ? 16 : 128) * 1024 * 1024 ||
      ![mime[format], 'application/octet-stream'].includes(file.mimeType)) return null;
  const label = file.name.slice(0, -format.length - 1).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!label) return null;
  const split = label.lastIndexOf(' - ');
  const title = split > 0 ? label.slice(0, split).trim() : label;
  const author = split > 0 ? label.slice(split + 3).trim() : '';
  const version = file.version;
  const digest = await crypto.subtle.digest('SHA-256', encode(JSON.stringify([owner, folder, file.id, version])));
  const id = 'drive-' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  return {id, title, author, format, version, size};
}

// 边读边转发，不把整本书放进内存；上游长度变化或传输中断时让客户端放弃不完整的文件。
function exactStream(body, size) {
  const reader = body.getReader();
  let sent = 0;
  return new ReadableStream({
    async pull(controller) {
      try {
        const {value, done} = await reader.read();
        if (done && sent === size) return controller.close();
        if (done || sent + value.byteLength > size) throw unavailable();
        sent += value.byteLength;
        controller.enqueue(value);
      } catch {
        controller.error(unavailable());
        await reader.cancel().catch(() => {});
      }
    },
    cancel() { return reader.cancel().catch(() => {}); }
  });
}

export async function handleDrive(request, raw, owner, id) {
  if (id && !/^drive-[0-9a-f]{64}$/.test(id)) return missing();
  const config = configuration(raw, owner);
  if (!config) return id ? missing() : json({enabled: false, books: []});
  const folder = config.folder_id;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20000)]);
  const authorization = await authorize(config, signal);
  const get = async url => readJson(await fetch(url, {
    headers: {authorization}, signal, cache: 'no-store', redirect: 'manual'
  }));
  const canList = async () => {
    const root = await get(files + '/' + folder + '?fields=id,mimeType,trashed');
    return root.id === folder && root.trashed === false && root.mimeType === folderType;
  };
  if (!await canList()) throw unavailable();
  const params = new URLSearchParams({
    q: "'" + folder + "' in parents and trashed = false",
    fields: 'nextPageToken,incompleteSearch,files(' + fields + ')',
    pageSize: '500', spaces: 'drive', orderBy: 'name_natural'
  });
  const books = new Map(), seen = new Set();
  let match;
  for (;;) {
    const page = await get(files + '?' + params);
    if (!Array.isArray(page.files) || page.incompleteSearch) throw unavailable();
    for (const file of page.files) {
      const book = await bookOf(file, folder, owner);
      if (!book) continue;
      if (book.id === id) { match = {file, book}; break; }
      if (!id) books.set(book.id, book);
    }
    if (match || !page.nextPageToken) break;
    const token = page.nextPageToken;
    if (typeof token !== 'string' || seen.has(token) || seen.size >= 9) throw unavailable();
    seen.add(token);
    params.set('pageToken', token);
  }
  if (!id) return json({enabled: true, books: [...books.values()]});
  if (!match) return missing();

  // 只从刚才那份目录中取得真实文件编号。先查单个文件，再在转发第一字节前复核位置、权限和版本。
  const {file, book} = match;
  const url = files + '/' + file.id;
  const current = async () => {
    const info = await get(url + '?fields=' + fields);
    const check = await bookOf(info, folder, owner);
    return check?.id === id && check.format === book.format && check.size === book.size;
  };
  if (!await current()) return missing();
  // 等响应头和复核元数据共用短时限，正文单独留出传输时间。
  const stop = new AbortController();
  const abort = () => stop.abort();
  if (signal.aborted) throw unavailable();
  signal.addEventListener('abort', abort, {once: true});
  let download;
  try {
    download = await media(url + '?alt=media', authorization,
      AbortSignal.any([request.signal, stop.signal, AbortSignal.timeout(120000)]));
    const length = download.headers.get('content-length');
    if (length !== null && Number(length) !== book.size) throw unavailable();
    const [sameFile, sameFolder] = await Promise.all([current(), canList()]);
    if (!sameFile || !sameFolder) {
      await discard(download);
      return missing();
    }
    return new Response(exactStream(download.body, book.size), {headers: {
      ...privateHeaders,
      'Content-Type': mime[book.format],
      'Content-Disposition': 'attachment; filename="book.' + book.format + '"'
    }});
  } catch (error) {
    if (download) await discard(download);
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
