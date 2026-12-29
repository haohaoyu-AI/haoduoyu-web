import {notePageChange} from '../../src/page-revision.mjs';
// 进度、划线和笔记的中转站。正本在云盘「好多鱼书房/阅读记录」，网站没有写云盘的权限：
// 浏览器把改动放进来，东京的收件程序取走、合并、写进云盘，核对写好了再来销账。没销账的一直留着。
// 不加表：用现有的回执表，一条改动一行。这里只核对样子，不合并，也不把内容写进日志。
import {bodyFor, equalSecret, fail, now} from '../../src/security.mjs';
import {mutate, storeFor} from '../../src/storage.mjs';
import {isNote, validEvent} from '../merge.mjs';
import {driveReady, recordsVersion} from './drive.mjs';
import {json, missing, privateHeaders} from './http.mjs';

export const deskPath = '/api/reading/desk';
const actorOf = owner => 'reading-sync:' + owner;
const keyOf = event => 'e:' + event.id + ':' + event.stamp;
const range = `key>='e:' AND key<'e;'`;
// 东京停了很久也不能把数据库撑大。满了就不收，改动仍在设备上，腾出来再补传。
const most = {rows: 4000, bytes: 12 * 1024 * 1024, batch: 100};

// 和碎碎念同一位主人。没有写明归属时当作没开通，不报错，书房照常用。
const ownerOf = env => /^[\w-]{8,64}$/.test(env.DAILY_NOTES_OWNER_ID || '') ? env.DAILY_NOTES_OWNER_ID.toLowerCase() : '';
export const syncReady = (env, owner) => Boolean(env.DB && env.DRIVE_ARCHIVE_SYNC_TOKEN?.length >= 32 && driveReady(env) &&
  owner && owner === ownerOf(env));

async function pending(db, owner) {
  return storeFor(db).all(`SELECT key,response_json,created_at FROM idempotency WHERE actor=? AND ${range} ORDER BY key`, actorOf(owner));
}

async function list(request, env, owner) {
  // 先取还没写进云盘的，再问云盘是哪一版。反过来的话，刚好在中间写好销账的那几条会漏看。
  const rows = await pending(env.DB, owner);
  const file = await recordsVersion(env, request.signal).catch(() => undefined);
  const since = rows.reduce((old, row) => !old || row.created_at < old ? row.created_at : old, null);
  return new Response('{"events":[' + rows.map(row => row.response_json).join(',') + '],"since":' + JSON.stringify(since) +
    ',"file":' + JSON.stringify(file ?? null) + ',"drive":' + (file !== undefined) + '}',
  {headers: {...privateHeaders, 'Content-Type': 'application/json; charset=utf-8'}});
}

async function add(request, env, owner) {
  const body = await bodyFor(request);
  if (Object.keys(body).join() !== 'events' || !Array.isArray(body.events) || !body.events.length ||
    body.events.length > most.batch || !body.events.every(validEvent)) return json({error: 'INVALID_EVENTS'}, 400);
  const actor = actorOf(owner), rows = body.events.map(event => ({key: keyOf(event), stamp: event.stamp, text: JSON.stringify(event)}));
  // 进度改得勤，接着改的就不用再留前一版。笔记一版都不提前清，等收件程序合并完再销。
  const passed = body.events.filter(event => !isNote(event.id)).flatMap(event => event.past.map(stamp => 'e:' + event.id + ':' + stamp));
  await mutate(env.DB, async store => {
    notePageChange(store,'reading');
    const {rows: count, bytes} = await store.get(`SELECT count(*) AS rows,coalesce(sum(octet_length(response_json)),0) AS bytes
      FROM idempotency WHERE actor=? AND ${range}`, actor);
    if (count + rows.length > most.rows || bytes > most.bytes) throw fail(507, 'SYNC_FULL', '云盘还没取走之前的改动，先存在本机');
    store.queue(`INSERT OR IGNORE INTO idempotency(actor,key,request_hash,response_json,status,created_at)
      SELECT ?,json_extract(value,'$.key'),json_extract(value,'$.stamp'),json_extract(value,'$.text'),200,? FROM json_each(?)`,
    actor, now(), JSON.stringify(rows));
    if (passed.length) store.queue('DELETE FROM idempotency WHERE actor=? AND key IN (SELECT value FROM json_each(?))', actor, JSON.stringify(passed));
    return {};
  });
  return json({stored: rows.length});
}

export async function handleSync(request, env, owner) {
  if (!syncReady(env, owner)) return missing();
  // 网站 344 和更早的页面可能还开着没关，云盘坏的时候会把旧稿当成新改动传出来。它们不带这个标记，收和发都先不给：
  // 改动留在那台设备上，重新打开书房换成新页面以后自己补传。以后同步规则再有不兼容的改动，把数字加一。
  if (request.headers.get('X-Reading-Sync') !== '2') return json({error: 'PAGE_OUTDATED'}, 409);
  try {
    if (request.method === 'GET') return await list(request, env, owner);
    if (request.method === 'PUT') return await add(request, env, owner);
    return json({error: 'METHOD_NOT_ALLOWED'}, 405, {Allow: 'GET, PUT'});
  } catch (error) {
    return json({error: error?.status ? error.code : 'SYNC_UNAVAILABLE'}, error?.status || 503);
  }
}

// 东京来的请求凭它自己的密钥，不带登录。对不上就当没有这个地址。
export function deskOwner(request, env) {
  const owner = ownerOf(env);
  return request.method === 'POST' && request.headers.get('X-Reading-Desk') === '1' && !request.headers.has('Origin') &&
    !request.headers.has('Cookie') && !new URL(request.url).search && syncReady(env, owner) &&
    equalSecret(request.headers.get('Authorization'), 'Bearer ' + env.DRIVE_ARCHIVE_SYNC_TOKEN) ? owner : '';
}

// 收件程序：pull 取全部改动，ack 只删它确实写进云盘的那几版。取走以后又改过的是另一行，不会被误删。
export async function handleDesk(request, env) {
  const owner = deskOwner(request, env);
  if (!owner) return missing();
  try {
    const {action, keys} = await bodyFor(request);
    if (action === 'pull') {
      const rows = await pending(env.DB, owner);
      return new Response('{"events":[' + rows.map(row => '{"key":' + JSON.stringify(row.key) + ',"event":' + row.response_json + '}').join(',') + ']}',
        {headers: {...privateHeaders, 'Content-Type': 'application/json; charset=utf-8'}});
    }
    if (action !== 'ack' || !Array.isArray(keys) || !keys.length || keys.length > 1000 ||
      !keys.every(key => typeof key === 'string' && /^e:[\w:-]{10,200}$/.test(key))) return json({error: 'INVALID_REQUEST'}, 400);
    await mutate(env.DB, async store => {
      notePageChange(store,'reading');
      store.queue('DELETE FROM idempotency WHERE actor=? AND key IN (SELECT value FROM json_each(?))', actorOf(owner), JSON.stringify(keys));
      return {};
    });
    return json({done: keys.length});
  } catch (error) {
    return json({error: error?.status ? error.code : 'SYNC_UNAVAILABLE'}, error?.status || 503);
  }
}
