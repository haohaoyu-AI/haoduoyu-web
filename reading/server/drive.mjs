// 书房只读云盘里的一个固定目录：根目录「好多鱼书房」。身份沿用录音回听的只读账号，没有写权限。
// 书只按流转给登录后的浏览器，网站不留副本，也不把云盘文件编号、书名写进日志。
import {audioConfigs,bookDrive} from '../../src/drive-archive-audio.mjs';
import {json, missing, privateHeaders} from './http.mjs';

export const bookFolder = '好多鱼书房';
export const wereadFolder = '微信读书';
// 东京的收件程序把合并好的进度、划线和笔记写在这里，网站只读。
export const recordsFolder = '阅读记录';
const files = 'https://www.googleapis.com/drive/v3/files';
const folderType = 'application/vnd.google-apps.folder';
const fields = 'id,name,mimeType,parents,trashed,size,version,sha256Checksum,owners(permissionId),capabilities(canDownload)';
const mime = {txt: 'text/plain', epub: 'application/epub+zip', pdf: 'application/pdf'};
const driveId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,180}$/.test(value);
const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const unavailable = () => new Error('DRIVE_UNAVAILABLE');
const MiB = 1024 * 1024;
const wereadLimit = 24 * MiB;
// 东京核对好的封面地址，和微信读书记录放在一起。只有地址，没有图，几十千字节。
const coversLimit = MiB;
// 每日金句，也由东京写好放在一起。
const quotesLimit = MiB;
// 整本取的上限，和按段取时每一段的上限。图片 EPUB 常在一百兆上下，只按段取，不整本搬。
const wholeLimit = 128 * MiB, partLimit = 24 * MiB;
const sizeLimit = {txt: 16 * MiB, pdf: wholeLimit, epub: 512 * MiB};
// 主人可能放进来、但书房打不开的电子书。列出来说明原因，免得以为没有同步到。
const foreign = /\.(mobi|azw|azw3|kfx|prc|djvu|cbz|cbr|docx?|rtf|zip|rar|7z)$/i;

export const driveReady = env => audioConfigs(env || {}).has('haoduoyu');
const clean = name => name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();
const fileOf = (file, parents) => driveId(file?.id) && typeof file.name === 'string' && file.trashed === false &&
  Array.isArray(file.parents) && file.parents.length === 1 && parents.has(file.parents[0]);

// 编号就是文件内容的摘要，和本机导入同一个文件时算出的编号相同。改名、移动、重新上传都不换编号，
// 进度和笔记不会断；浏览器收完还会再算一遍，对不上就不打开。
function bookOf(file) {
  const name = clean(file.name), format = /\.(txt|pdf|epub)$/i.exec(name)?.[1].toLowerCase();
  const size = Number(file.size);
  if (!format) return foreign.test(name) ? {name, problem: 'format'} : null;
  if (!Number.isSafeInteger(size) || size < 1) return {name, problem: 'empty'};
  if (size > sizeLimit[format]) return {name, problem: 'size'};
  if (file.capabilities?.canDownload !== true || !sha(file.sha256Checksum) ||
      ![mime[format], 'application/octet-stream'].includes(file.mimeType)) return {name, problem: 'file'};
  return {id: 'local-' + file.sha256Checksum, name, format, size};
}

async function listAll(drive, q) {
  const found = [], seen = new Set();
  const params = new URLSearchParams({q: 'trashed = false and (' + q + ')', pageSize: '1000', spaces: 'drive',
    fields: 'nextPageToken,incompleteSearch,files(' + fields + ')'});
  for (;;) {
    const page = await drive.json(files + '?' + params);
    if (!Array.isArray(page.files) || page.incompleteSearch) throw unavailable();
    found.push(...page.files);
    const token = page.nextPageToken;
    if (!token) return found;
    if (typeof token !== 'string' || seen.has(token) || seen.size >= 5) throw unavailable();
    seen.add(token);
    params.set('pageToken', token);
  }
}

// 只认与「好多鱼录音」同一位主人的那个文件夹。别人共享来的同名文件夹不算，有两个时不猜。
async function findFolder(drive) {
  const [root, found] = await Promise.all([
    drive.json(files + '/' + drive.root + '?fields=id,trashed,mimeType,owners(permissionId)'),
    listAll(drive, "name = '" + bookFolder + "' and mimeType = '" + folderType + "'")
  ]);
  const owner = root.owners?.length === 1 && root.owners[0].permissionId;
  if (root.id !== drive.root || root.trashed !== false || !owner) throw unavailable();
  const mine = found.filter(f => driveId(f.id) && f.name === bookFolder && f.mimeType === folderType &&
    f.trashed === false && f.owners?.length === 1 && f.owners[0].permissionId === owner);
  if (mine.length > 1) throw unavailable();
  return mine[0]?.id;
}

// 目录只在内存里留几分钟，用来省掉打开一本书前的重复查询。取书时仍逐次核对文件本身。
let held = null;
async function scan(env, drive) {
  const folder = await findFolder(drive);
  if (!folder) return {folder: null, parents: new Set(), books: [], problems: [], paths: new Map(), weread: null, covers: null, quotes: null, records: null};
  const top = await listAll(drive, "'" + folder + "' in parents");
  const here = new Set([folder]);
  const folders = top.filter(f => f.mimeType === folderType && fileOf(f, here));
  const special = folders.filter(f => f.name === wereadFolder), kept = folders.filter(f => f.name === recordsFolder);
  // 三十个文件夹一次查，最多查一百五十个；再多就在书架上说明，不悄悄漏掉。
  const all = folders.filter(f => ![wereadFolder, recordsFolder].includes(f.name)), shelves = all.slice(0, 150);
  const groups = Array.from({length: Math.ceil(shelves.length / 30)}, (_, i) => shelves.slice(i * 30, i * 30 + 30));
  const parents = new Set([folder, ...shelves.map(f => f.id)]);
  const [nested, notes, saved] = await Promise.all([
    Promise.all(groups.map(group => listAll(drive, group.map(f => "'" + f.id + "' in parents").join(' or ')))).then(found => found.flat()),
    special.length === 1 ? listAll(drive, "'" + special[0].id + "' in parents and (name = 'books.json' or name = 'covers.json' or name = 'quotes.json')") : [],
    kept.length === 1 ? listAll(drive, "'" + kept[0].id + "' in parents and name = 'records.json'") : []
  ]);
  const books = new Map(), problems = all.slice(150).map(f => ({name: clean(f.name), problem: 'folders'})), paths = new Map();
  for (const file of [...top, ...nested]) {
    if (file.mimeType === folderType || !fileOf(file, parents)) continue;
    const book = bookOf(file);
    if (!book) continue;
    if (book.problem) { problems.push(book); continue; }
    if (books.has(book.id)) continue;
    books.set(book.id, book);
    paths.set(book.id, file.id);
  }
  const beside = (name, limit) => {
    const fit = notes.filter(f => f.name === name && fileOf(f, new Set([special[0].id])) && sha(f.sha256Checksum) &&
      f.capabilities?.canDownload === true && Number(f.size) > 0 && Number(f.size) <= limit);
    return fit.length === 1 ? {file: fit[0].id, folder: special[0].id, version: fit[0].sha256Checksum, size: Number(fit[0].size)} : null;
  };
  if (notes.some(f => f.name === 'books.json' && Number(f.size) > wereadLimit)) problems.push({name: '微信读书记录', problem: 'record'});
  const own = saved.filter(f => fileOf(f, new Set([kept[0].id])) && sha(f.sha256Checksum) && f.capabilities?.canDownload === true);
  const found = {folder, parents, books: [...books.values()], problems, paths,
    records: own.length === 1 ? {file: own[0].id, folder: kept[0].id} : null,
    weread: beside('books.json', wereadLimit), covers: beside('covers.json', coversLimit), quotes: beside('quotes.json', quotesLimit)};
  held = {raw: env.DRIVE_ARCHIVE_AUDIO, until: Date.now() + 5 * 60000, found};
  return found;
}

// 边收边发，长度不符就中断，浏览器会丢掉不完整的文件。Workers 上交给原生流，不占脚本时间。
function exactStream(body, size) {
  if (typeof FixedLengthStream === 'function') {
    const {readable, writable} = new FixedLengthStream(size);
    void body.pipeTo(writable).catch(() => {});
    return readable;
  }
  let sent = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      sent += chunk.byteLength;
      if (sent > size) controller.error(unavailable());
      else controller.enqueue(chunk);
    },
    flush(controller) { if (sent !== size) controller.error(unavailable()); }
  }));
}

// 只认「从哪到哪」都写明的一段。写错或超出就拒绝，不改成整本下载。
function partOf(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d{1,12})-(\d{1,12})$/.exec(header);
  const from = Number(match?.[1]), to = Number(match?.[2]);
  return match && from <= to && to < size && to - from < partLimit ? {from, to, length: to - from + 1} : 'bad';
}

// 翻漫画时一页要取两三段。同一个文件一分钟内核对过就不再问，每段的内容浏览器还会各自校验。
const checked = new Map();
async function confirm(drive, id, {folder: root, parents}, expected, brief) {
  const key = id + expected, old = checked.get(key);
  if (brief && old?.parents === parents && old.until > Date.now()) return old.size;
  const info = await drive.json(files + '/' + id + '?fields=' + fields);
  if (!fileOf(info, parents) || info.sha256Checksum !== expected || info.capabilities?.canDownload !== true) return null;
  // 放在子文件夹里的，还要看这个子文件夹现在是不是仍在书房下面。整个文件夹移走了，里面的书马上就取不到。
  const [parent] = info.parents;
  if (parent !== root) {
    const holder = await drive.json(files + '/' + parent + '?fields=' + fields);
    if (holder?.mimeType !== folderType || !fileOf(holder, new Set([root]))) return null;
  }
  if (checked.size > 50) checked.clear();
  checked.set(key, {parents, size: Number(info.size), until: Date.now() + 60000});
  return Number(info.size);
}

async function download(drive, id, place, expected, type, range) {
  const url = files + '/' + id, size = await confirm(drive, id, place, expected, Boolean(range));
  if (size === null) return missing();
  const part = partOf(range, size);
  if (part === 'bad' || !part && size > wholeLimit) return json({error: '请分段读取'}, 416);
  const response = await drive.media(url + '?alt=media', part && 'bytes=' + part.from + '-' + part.to);
  const length = response.headers.get('content-length'), expect = part ? part.length : size;
  const span = part && 'bytes ' + part.from + '-' + part.to + '/' + size;
  if (!response.body || length !== null && Number(length) !== expect || part && response.headers.get('content-range') !== span) {
    await response.body?.cancel();
    throw unavailable();
  }
  return new Response(exactStream(response.body, expect), {status: part ? 206 : 200, headers: {...privateHeaders, 'Content-Type': type,
    'X-Reading-Size': String(size), ...(part ? {'Content-Range': span} : {})}});
}

// 合并好的记录现在是哪一版。每次都问云盘，不用内存里的旧答案，免得另一台设备刚存的看不到。
async function latest(env, drive) {
  const known = held?.raw === env.DRIVE_ARCHIVE_AUDIO && held.until > Date.now() ? held.found : null;
  // 第一次写进去之前还没有这个文件，那时每次都重新找。
  const list = known?.records ? known : await scan(env, drive);
  if (!list.records) return null;
  const {file, folder} = list.records, place = {folder: list.folder, parents: new Set([folder])};
  const info = await drive.json(files + '/' + file + '?fields=' + fields);
  if (!fileOf(info, place.parents) || !sha(info.sha256Checksum)) { held = null; throw unavailable(); }
  return {file, place, version: info.sha256Checksum, size: Number(info.size)};
}
export async function recordsVersion(env, signal) {
  const found = await latest(env, await bookDrive(env, AbortSignal.any([signal, AbortSignal.timeout(12000)])));
  return found && {version: found.version, size: found.size};
}
async function streamRecords(env, drive) {
  const found = await latest(env, drive);
  if (!found) return missing();
  const reply = await download(drive, found.file, found.place, found.version, 'application/json; charset=utf-8');
  if (reply.status === 200) reply.headers.set('X-Reading-Version', found.version);
  return reply;
}

// 和微信读书记录放在一起的几份：整份取，只给目录里认得出的那一版。
const extras = ['weread', 'covers', 'quotes'];
export async function handleDrive(request, env, area, id) {
  if (!driveReady(env)) return id || extras.includes(area) ? missing() : json({enabled: false, books: [], problems: [], weread: null, covers: null, quotes: null});
  // 查目录和等响应头限 20 秒，正文另计，慢网下大书也能收完。浏览器取消会一起停。
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 20000);
  const body = new AbortController(), cancel = () => body.abort();
  request.signal.addEventListener('abort', cancel, {once: true});
  stop.signal.addEventListener('abort', cancel, {once: true});
  try {
    const drive = await bookDrive(env, body.signal);
    if (area === 'records') return await streamRecords(env, drive);
    if (!id && area === 'drive') {
      const {folder, books, problems, weread, covers, quotes} = await scan(env, drive), about = f => f && {version: f.version, size: f.size};
      return json({enabled: Boolean(folder), books, problems, weread: about(weread), covers: about(covers), quotes: about(quotes)});
    }
    const known = held?.raw === env.DRIVE_ARCHIVE_AUDIO && held.until > Date.now() ? held.found : null;
    for (const found of [known, null]) {
      const list = found || await scan(env, drive);
      if (extras.includes(area)) {
        const kept = list[area];
        if (kept) {
          const reply = await download(drive, kept.file,
            {folder: list.folder, parents: new Set([kept.folder])}, kept.version,
            'application/json; charset=utf-8').catch(error => { if (found && error?.status === 404) return missing(); throw error; });
          if (reply.status === 200) { reply.headers.set('X-Reading-Version', kept.version); return reply; }
        }
      } else if (list.paths.has(id)) {
        const book = list.books.find(b => b.id === id);
        const reply = await download(drive, list.paths.get(id), list, id.slice(6), mime[book.format],
          book.format === 'epub' ? request.headers.get('range') : null)
          .catch(error => { if (found && error?.status === 404) return missing(); throw error; });
        if (reply.status !== 404) return reply;
      }
      if (!found) break;
    }
    return missing();
  } finally { clearTimeout(timer); }
}
