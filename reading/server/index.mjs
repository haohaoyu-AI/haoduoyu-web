import {guide} from './guide.mjs';
import {json, missing} from './http.mjs';
import {handleCover} from './cover.mjs';
import {handleDrive} from './drive.mjs';
import {lifeContext} from './nearby.mjs';
import {catalog} from './catalog.mjs';
import {preferences} from './preferences.mjs';
import {handleSync} from './sync.mjs';
import {handleFinder} from './finder.mjs';

const columns = 'id, saved, chapter, offset, progress, updated_at AS updatedAt, revision';
const toItem = row => ({...row, saved: row.saved === 1});
const validFraction = (value, max) => Number.isFinite(value) && value >= 0 && value <= max;
const natural = n => Number.isSafeInteger(n) && n >= 0;

function validUpdate(body) {
  return body && typeof body === 'object' && !Array.isArray(body) &&
    Object.keys(body).length === 5 && typeof body.saved === 'boolean' &&
    natural(body.chapter) && validFraction(body.offset, 1) && validFraction(body.progress, 100) &&
    natural(body.revision) && body.revision < Number.MAX_SAFE_INTEGER;
}

// 只接受很小的 JSON。流式计数，不能只信 Content-Length。
async function readUpdate(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
    return json({error: 'JSON_REQUIRED'}, 415);
  const limit = 4096;
  const tooLarge = () => json({error: 'TOO_LARGE'}, 413);
  if (Number(request.headers.get('content-length')) > limit) return tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return json({error: 'INVALID_STATE'}, 400);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, {once: true});
  const bytes = new Uint8Array(limit);
  let size = 0;
  try {
    while (!signal.aborted) {
      const {done, value} = await reader.read();
      if (done) break;
      if (size + value.byteLength > limit) {
        cancel();
        return tooLarge();
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    if (signal.aborted) return json({error: 'REQUEST_TIMEOUT'}, 408);
    const data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(0, size)));
    if (validUpdate(data)) return data;
  } catch { /* 不回显请求内容 */ }
  finally { signal.removeEventListener('abort', cancel); }
  return json({error: 'INVALID_STATE'}, 400);
}

async function state(request, db, owner, id) {
  if (!id) {
    const {results} = await db.prepare(`SELECT ${columns} FROM reading_state
      WHERE owner_id = ? ORDER BY updated_at DESC, id`).bind(owner).all();
    return json({items: results.map(toItem)});
  }
  const change = await readUpdate(request);
  if (change instanceof Response) return change;
  const {saved, chapter, offset, progress, revision} = change;
  const values = [Number(saved), chapter, offset, progress, Date.now()];
  // 初次写入和修改各用一条条件语句。旧版本永远不能覆盖别的设备刚写入的进度。
  const written = revision === 0
    ? await db.prepare(`INSERT INTO reading_state
        (owner_id, id, saved, chapter, offset, progress, updated_at, revision)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT (owner_id, id) DO NOTHING RETURNING ${columns}`)
      .bind(owner, id, ...values).first()
    : await db.prepare(`UPDATE reading_state SET saved = ?, chapter = ?, offset = ?, progress = ?,
        updated_at = max(updated_at + 1, ?), revision = revision + 1
        WHERE owner_id = ? AND id = ? AND revision = ? RETURNING ${columns}`)
      .bind(...values, owner, id, revision).first();
  if (written) return json({item: toItem(written)});
  const current = await db.prepare(`SELECT ${columns} FROM reading_state WHERE owner_id = ? AND id = ?`)
    .bind(owner, id).first();
  return json({item: current ? toItem(current) : {
    id, saved: false, chapter: 0, offset: 0, progress: 0, updatedAt: 0, revision: 0
  }}, 409);
}

// 只信上游核验的主人身份。上游还须在交给本模块前校验写请求的来源与 CSRF 令牌。
export async function handleReading(request, env, context) {
  const owner = context?.ownerId;
  if (typeof owner !== 'string' || !owner.trim() || owner.includes('\0'))
    return json({error: 'OWNER_REQUIRED'}, 403);
  const {pathname, search} = new URL(request.url);
  if(pathname==='/api/reading/guide'&&!search)return guide(request,env,owner);
  const route = /^\/api\/reading\/(state|drive|weread|covers|quotes|records|sync|wishes|preferences|catalog|nearby|cover)(?:\/([A-Za-z0-9_-]{1,300}))?$/.exec(pathname);
  if (!route || search) return missing();
  const [, area, id] = route;
  if (area === 'cover' ? !id : ['weread', 'covers', 'quotes', 'records', 'sync', 'wishes', 'preferences', 'catalog', 'nearby'].includes(area) ? id : area === 'drive' && id && !/^local-[0-9a-f]{64}$/.test(id)) return missing();
  if (area === 'nearby') return lifeContext(request,env,owner);
  if (area === 'catalog') return catalog(request, env);
  if (area === 'preferences') return preferences(request, env, owner);
  if (area === 'sync') return handleSync(request, env, owner);
  if (area === 'wishes') return handleFinder(request, env, owner);
  const method = area === 'state' && id ? 'PUT' : 'GET';
  if (request.method !== method) return json({error: 'METHOD_NOT_ALLOWED'}, 405, {Allow: method});
  if (area === 'cover') return handleCover(request, id);
  if (area !== 'state') {
    try {
      return await handleDrive(request, env, area, id);
    } catch {
      return json({error: 'DRIVE_UNAVAILABLE'}, 503);
    }
  }
  if (id && !/^(?=.{1,90}$)(lib|drive|local)-[a-z0-9-]+$/.test(id)) return missing();
  try {
    return await state(request, env?.READING_DB, owner, id);
  } catch {
    return json({error: 'STATE_UNAVAILABLE'}, 503);
  }
}
