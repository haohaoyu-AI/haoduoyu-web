import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {secret, sha, simulatedDrive} from './server-drive-fixture.mjs';

// Miniflare 使用仓库根目录已有的开发依赖。单独取出 reading/ 时仍可运行其余 Node 测试。
let installed = false;
try { installed = Boolean(import.meta.resolve('miniflare')); } catch {}
test('本地 Worker 与 D1 联调，验证真实并发写入、目录与下载流', {
  skip: installed ? false : '需先安装仓库根目录的开发依赖 miniflare'
}, async t => {
  const {Miniflare} = await import('miniflare');
  const drive = simulatedDrive();
  drive.file('one', '潮汐笔记 - 小舟.txt', 'book');
  const bundle = await build({
    bundle: true, write: false, platform: 'browser', format: 'esm', external: ['node:*'],
    stdin: {
      contents: `import {handleReading} from './index.mjs';
        export default {fetch(request, env) {
          return handleReading(request, env, {ownerId: 'synthetic-owner'});
        }};`,
      resolveDir: fileURLToPath(new URL('../server/', import.meta.url))
    }
  });
  const mf = new Miniflare({
    modules: true, cf: false, host: '127.0.0.1', port: 0, script: bundle.outputFiles[0].text,
    compatibilityDate: '2026-07-30', compatibilityFlags: ['nodejs_compat', 'enable_request_signal'],
    d1Databases: ['READING_DB'], d1Persist: false,
    bindings: {DRIVE_ARCHIVE_AUDIO: secret},
    outboundService: request => drive.reply(request)
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('READING_DB');
  await db.prepare(await readFile(new URL('../server/schema.sql', import.meta.url), 'utf8')).run();
  const call = (path, body) => mf.dispatchFetch('https://fixture.invalid/api/reading/' + path, body ? {
    method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
  } : {});
  const listed = await call('drive');
  assert.equal(listed.status, 200);
  const {books: [{id}]} = await listed.json();
  assert.equal(id, 'local-' + sha('book'));
  const downloaded = await call('drive/' + id);
  assert.equal(downloaded.status, 200);
  assert.equal(await downloaded.text(), 'book');
  for (const revision of [0, 1]) {
    const attempts = await Promise.all([1, 2, 3].map(chapter =>
      call('state/' + id, {chapter, revision, offset: 0.5, progress: 2.25, saved: true})
        .then(async response=>({status:response.status,body:await response.json()}))));
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409, 409]);
    const {items: [current]} = await (await call('state')).json();
    assert.equal(current.revision, revision + 1);
    assert.equal(current.saved, true);
    for (const response of attempts) assert.deepEqual(response.body, {item: current});
  }
});

test('合成登录、独立书架、撤下的书源和撤销会话通过同一 Worker 入口', {
  skip: installed ? false : '需要根目录的 miniflare'
}, async t => {
  const {Miniflare} = await import('miniflare');
  const {randomBytes} = await import('node:crypto');
  const {digest} = await import('../../src/security.mjs');
  const origin='https://reading.invalid';
  const owner='01111111-1111-4111-8111-111111111111';
  const token=randomBytes(32).toString('hex');
  const bundle=await build({
    bundle:true, write:false, platform:'browser', format:'esm',external:['node:*'],
    stdin:{contents:"import {handleReadingAPI} from './gateway.mjs';export default {fetch:handleReadingAPI};",
      resolveDir:fileURLToPath(new URL('../',import.meta.url))}
  });
  const outside=[];
  const mf=new Miniflare({
    cf:false,host:'127.0.0.1',port:0,modules:true,script:bundle.outputFiles[0].text,
    compatibilityDate:'2026-07-30',compatibilityFlags:['nodejs_compat','enable_request_signal'],
    d1Databases:['DB','READING_DB'],d1Persist:false,
    bindings:{SITE_ORIGIN:origin,DAILY_NOTES_OWNER_ID:owner,LOGIN_REQUIRED:'1',READING_ENABLED:'1'},
    outboundService(request) {
      outside.push(request.url);
      return new Response(null,{status:404});
    }
  });
  t.after(()=>mf.dispose());
  const auth=await mf.getD1Database('DB');
  const books=await mf.getD1Database('READING_DB');
  await books.prepare(await readFile(new URL('../server/schema.sql',import.meta.url),'utf8')).run();
  await auth.batch([
    auth.prepare('CREATE TABLE matrix_users(id TEXT PRIMARY KEY)'),
    auth.prepare('CREATE TABLE matrix_sessions(token_hash TEXT, user_id TEXT, expires_at TEXT)'),
    auth.prepare('CREATE TABLE matrix_control(id INTEGER, initialized INTEGER, revision INTEGER)'),
    auth.prepare('INSERT INTO matrix_control VALUES (1,1,1)'),
    auth.prepare('INSERT INTO matrix_users VALUES (?)').bind(owner),
    auth.prepare('INSERT INTO matrix_sessions VALUES (?,?,?)').bind(digest(token),owner,new Date(Date.now()+365*86400000).toISOString())
  ]);
  const cookie='matrix_session='+token;
  const api=(path,params={})=>mf.dispatchFetch(origin+'/api/reading/'+path,params);
  const {scope,csrf}=await (await api('session',{headers:{cookie}})).json();
  assert.ok(scope&&csrf);
  const headers={cookie,'x-reading-owner':scope};
  const res=await api('state/lib-24264',{method:'PUT',
    headers:{...headers,'x-csrf-token':csrf,origin,'content-type':'application/json'},
    body:JSON.stringify({chapter:8,revision:0,offset:0.42,progress:7,saved:true})});
  assert.equal(res.status,200);
  assert.equal((await (await api('state',{headers})).json()).items[0].chapter,8);
  assert.equal((await api('public/lib-24264',{headers})).status,404);
  assert.deepEqual(outside,[]);
  await auth.prepare('DELETE FROM matrix_sessions WHERE token_hash=?').bind(digest(token)).run();
  assert.equal((await api('state',{headers})).status,401);
});
