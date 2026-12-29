import {notePageChange} from '../../src/page-revision.mjs';
// 小书童找书的中转站。网站自己不去外面找，也不写云盘：这里只排队，东京去找、去存，再把结果和回执送回来。
// 不加表：用现有的回执表，一次搜索一行，要存的每本一行。几天后自动清掉，不留书单。
import {bodyFor, fail, now} from '../../src/security.mjs';
import {mutate, storeFor} from '../../src/storage.mjs';
import {json, missing, privateHeaders} from './http.mjs';
import {deskOwner, syncReady} from './sync.mjs';

export const finderPath = '/api/reading/finder';
const actorOf = owner => 'reading-find:' + owner;
const keep = 12, days = 3;
const formats = ['epub', 'pdf', 'txt', 'other'], sources = ['drive', 'wikisource', 'gutenberg'];
// 东京只能从这几个原因里挑一个，不把报错原文带进网站。
const reasons = ['gone', 'format', 'locked', 'size', 'busy', 'offline', 'drive'];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const only = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
const line = (value, max, min = 0) => typeof value === 'string' && value.length >= min && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);

const validBook = book => only(book, ['ref', 'title', 'author', 'language', 'format', 'size', 'source', 'edition', 'have']) &&
  /^[dgw]:[\w-]{1,64}$/.test(book.ref) && line(book.title, 200, 1) && line(book.author, 200) && line(book.language, 20) && line(book.edition, 120) &&
  formats.includes(book.format) && sources.includes(book.source) && Number.isSafeInteger(book.size) && book.size >= 0 && typeof book.have === 'boolean';
const validFound = reply => only(reply, ['books', 'down']) && Array.isArray(reply.books) && reply.books.length <= 20 && reply.books.every(validBook) &&
  new Set(reply.books.map(book => book.ref)).size === reply.books.length && Array.isArray(reply.down) && reply.down.length <= 3 && reply.down.every(name => sources.includes(name));
// missing 是这本缺几篇，存好或已经有的才会带；篇名写在书的最后一页，不送到网站。
const validSaved = reply => only(reply, ['done', 'reason', 'missing']) && (['saved', 'have'].includes(reply.done) && reply.reason === undefined &&
  (reply.missing === undefined || Number.isSafeInteger(reply.missing) && reply.missing > 0 && reply.missing < 10000) ||
  reply.done === 'failed' && reply.missing === undefined && reasons.includes(reply.reason));

const rowsOf = (store, actor) => store.all('SELECT key,response_json,status,created_at FROM idempotency WHERE actor=? ORDER BY created_at,key', actor);
const put = (store, actor, key, value) => store.queue('INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,202,?)',
  actor, key, '', JSON.stringify(value), now());

// 202 是等东京来取，200 是有结果了。
function shown(rows) {
  const saves = new Map(rows.filter(row => row.key.startsWith('s:')).map(row => [row.key, row]));
  return rows.filter(row => row.key.startsWith('f:')).map(row => {
    const id = row.key.slice(2), {text, got, books = [], down = []} = JSON.parse(row.response_json);
    return {id, text, at: row.created_at, got, waiting: row.status === 202, down, books: books.map(book => {
      const save = saves.get('s:' + id + ':' + book.ref);
      return {...book, save: save ? save.status === 202 ? {waiting: true, at: save.created_at} : JSON.parse(save.response_json).reply : null};
    })};
  }).reverse();
}

async function change(request, env, owner) {
  const body = await bodyFor(request), actor = actorOf(owner);
  const {find, save, drop} = body;
  if (Object.keys(body).length !== 1) return json({error: 'INVALID_REQUEST'}, 400);
  if (find) {
    const text = line(find.text, 80, 1) ? find.text.normalize('NFC').trim() : '';
    if (!only(find, ['id', 'text']) || !uuid.test(find.id) || !text) return json({error: 'INVALID_REQUEST'}, 400);
    await mutate(env.DB, async store => {
      notePageChange(store,'reading');
      const rows = await rowsOf(store, actor), finds = rows.filter(row => row.key.startsWith('f:'));
      if (finds.some(row => row.key === 'f:' + find.id)) return {};                 // 重送的同一次
      const limit = new Date(Date.now() - days * 86400000).toISOString(), old = new Set();
      const saving = id => rows.some(row => row.status === 202 && row.key.startsWith('s:' + id + ':'));
      let waiting = 0;
      // 找到以后过了三天的清掉，里面还有等着存的先留着。同名还在等的就是同一次：多半是回信断了又点，不多排一条。
      for (const row of finds) {
        const was = JSON.parse(row.response_json), id = row.key.slice(2);
        if (row.status === 202) {
          if (was.text === text) return {};
          if (row.created_at >= limit) waiting++;                                  // 排了三天还没人接的不占名额，也不删
        } else if (saving(id)) continue;
        else if ((was.got || row.created_at) < limit) old.add(id);
        else if (was.text === text && !was.books?.length) old.add(id);              // 上次一本也没找到，这次的换掉它
      }
      if (waiting >= 3) throw fail(429, 'FINDER_BUSY', '前面几本还没找完');
      // 最多留十二次，从最早的清起；里面还有等着存的一样先留着。
      for (const row of finds.filter(row => !saving(row.key.slice(2))).slice(0, Math.max(0, finds.length - keep + 1))) old.add(row.key.slice(2));
      for (const id of old) forget(store, actor, id);
      put(store, actor, 'f:' + find.id, {text});
      return {};
    });
  } else if (save) {
    if (!only(save, ['id', 'ref']) || !uuid.test(save.id)) return json({error: 'INVALID_REQUEST'}, 400);
    await mutate(env.DB, async store => {
      notePageChange(store,'reading');
      const rows = await rowsOf(store, actor), row = rows.find(r => r.key === 'f:' + save.id);
      const book = row?.status === 200 && JSON.parse(row.response_json).books.find(b => b.ref === save.ref);
      if (!book || book.format === 'other') throw fail(400, 'NOT_FOUND', '这一本不在刚才找到的里面');
      const key = 's:' + save.id + ':' + save.ref, old = rows.find(r => r.key === key);
      // 等着的、存好的都不重来；没成的可以再试一次。
      if (old && (old.status === 202 || JSON.parse(old.response_json).reply.done !== 'failed')) return {};
      if (old) store.queue('DELETE FROM idempotency WHERE actor=? AND key=?', actor, key);
      put(store, actor, key, {title: book.title, author: book.author, format: book.format, turn: crypto.randomUUID()});
      return {};
    });
  } else if (typeof drop === 'string' && uuid.test(drop)) {
    await mutate(env.DB, async store => {
      notePageChange(store,'reading');
      forget(store, actor, drop); return {};
    });
  } else return json({error: 'INVALID_REQUEST'}, 400);
  return list(env, owner);
}
const forget = (store, actor, id) => store.queue(`DELETE FROM idempotency WHERE actor=? AND (key=? OR key>=? AND key<?)`,
  actor, 'f:' + id, 's:' + id + ':', 's:' + id + ';');
const list = async (env, owner) => json({finds: shown(await rowsOf(storeFor(env.DB), actorOf(owner)))});

export async function handleFinder(request, env, owner) {
  if (!syncReady(env, owner)) return missing();
  try {
    if (request.method === 'GET') return await list(env, owner);
    if (request.method === 'PUT') return await change(request, env, owner);
    return json({error: 'METHOD_NOT_ALLOWED'}, 405, {Allow: 'GET, PUT'});
  } catch (error) {
    return json({error: error?.status ? error.code : 'FINDER_UNAVAILABLE'}, error?.status || 503);
  }
}

// 东京：take 看有什么要做，answer 交结果。只填还在等的那一行；这期间本人删掉或重来的，迟到的结果不算数。
export async function handleFinderDesk(request, env) {
  const owner = deskOwner(request, env);
  if (!owner) return missing();
  const actor = actorOf(owner);
  try {
    const body = await bodyFor(request);
    if (body.action === 'take' && Object.keys(body).length === 1) {
      const rows = await storeFor(env.DB).all(`SELECT key,response_json,created_at FROM idempotency WHERE actor=? AND status=202 ORDER BY created_at,key LIMIT 20`, actor);
      return Response.json({jobs: rows.map(row => ({key: row.key, at: row.created_at, ...JSON.parse(row.response_json)}))}, {headers: privateHeaders});
    }
    const {action, key, at, reply} = body, finding = typeof key === 'string' && key.startsWith('f:');
    if (action !== 'answer' || !only(body, ['action', 'key', 'at', 'reply']) || typeof key !== 'string' || !/^[fs]:[\w:-]{36,110}$/.test(key) ||
      typeof at !== 'string' || !(finding ? validFound(reply) : validSaved(reply))) return json({error: 'INVALID_REQUEST'}, 400);
    let done = false;
    await mutate(env.DB, async store => {
      notePageChange(store,'reading');
      const row = await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=? AND status=202 AND created_at=?', actor, key, at);
      done = Boolean(row);
      if (row) store.queue('UPDATE idempotency SET response_json=?,status=200 WHERE actor=? AND key=?',
        JSON.stringify(finding ? {text: JSON.parse(row.response_json).text, ...reply, got: now()} : {reply}), actor, key);
      return {};
    });
    return json({done});
  } catch (error) {
    return json({error: error?.status ? error.code : 'FINDER_UNAVAILABLE'}, error?.status || 503);
  }
}
