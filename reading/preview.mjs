// Loopback-only development server. Only synthetic in-memory data. No process.env bindings to Drive or the workbench.
import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {openReadingDB} from './tests/server-db.mjs';
import {handleReadingAPI} from './gateway.mjs';
import {digest} from '../src/security.mjs';
import {secret,simulatedDrive} from './tests/server-drive-fixture.mjs';
import {fillShelf,simulatedTutor} from './tests/sample-shelf.mjs';

const types = {html:'text/html; charset=utf-8',js:'text/javascript',mjs:'text/javascript',svg:'image/svg+xml',
  css:'text/css',wasm:'application/wasm',txt:'text/plain',ttf:'font/ttf'};
const policy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; worker-src 'self'; "+
  "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
export function syntheticEnvironment(origin) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE matrix_users(id TEXT PRIMARY KEY);
    CREATE TABLE matrix_sessions(token_hash TEXT, user_id TEXT, expires_at TEXT);
    CREATE TABLE matrix_control(id INTEGER, initialized INTEGER, revision INTEGER);
    INSERT INTO matrix_control VALUES (1,1,1);`);
  const token = randomBytes(32).toString('hex');
  const owner = '01111111-1111-4111-8111-111111111111';
  const createSession = (id, key) => {
    db.prepare('INSERT INTO matrix_users VALUES (?)').run(id);
    db.prepare('INSERT INTO matrix_sessions VALUES (?,?,?)').run(digest(key),id,new Date(Date.now()+365*86400000).toISOString());
  };
  createSession(owner,token);
  const DB = {prepare(sql){
    const stmt=db.prepare(sql);
    return {bind(...args){return {all:()=>stmt.all(...args)};},all:()=>stmt.all()};
  },batch:stmts=>stmts.map(stmt=>({results:stmt.all()}))};
  const books = openReadingDB();
  const env = {DB, READING_DB: books, SITE_ORIGIN:origin, DAILY_NOTES_OWNER_ID:owner, LOGIN_REQUIRED:'1', READING_ENABLED:'1'};
  return {env,cookie:'matrix_session='+token,createOther(key){createSession(randomUUID(),key);},
    close(){db.close();books.close();}};
}
// 假云盘、假问答都只活在这个进程里。书、划线和回答全是现编的。
export async function startPreview(port=0,{cloud=true,answer}={}) {
  let origin, test;
  const drive=simulatedDrive(),tutor=simulatedTutor(answer);
  if(cloud){
    await fillShelf(drive);
    const real=globalThis.fetch;
    globalThis.fetch=(url,init)=>new URL(url.url||url).hostname==='127.0.0.1'?real(url,init):drive.reply(new Request(url,init));
  }
  const server = createServer(async (req,res)=>{
    try {
      if (req.headers.host !== new URL(origin).host || req.url.startsWith('//')) return res.writeHead(403).end();
      const path = new URL(req.url,origin).pathname;
      if (path==='/api/v1/buddy/chat/reader') {
        const chunks=[];
        for await(const chunk of req)chunks.push(chunk);
        const {status,data}=tutor.reply(req.method,new URL(req.url,origin).searchParams,chunks.length?JSON.parse(Buffer.concat(chunks)):null);
        return res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data));
      }
      if (path.startsWith('/api/reading/')) {
        const abort = new AbortController();
        res.on('close',()=>{if(!res.writableFinished) abort.abort();});
        const request=new Request(origin+req.url,{method:req.method,headers:req.headers,signal:abort.signal,
          ...(['GET','HEAD'].includes(req.method)?{}:{body:Readable.toWeb(req),duplex:'half'})});
        const result=await handleReadingAPI(request,test.env);
        res.writeHead(result.status,Object.fromEntries(result.headers));
        if (!result.body) return res.end();
        return Readable.fromWeb(result.body).on('error',()=>res.destroy()).pipe(res);
      }
      if (path==='/'||path==='/reading') return res.writeHead(302,{Location:'/reading/'}).end();
      if (!/^\/reading\/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]*$/.test(path) || path.includes('..')) return res.writeHead(404).end();
      const file = path==='/reading/'?'/reading/index.html':path;
      const content = await readFile(new URL('./dist'+file,import.meta.url));
      if (file==='/reading/index.html') res.setHeader('Set-Cookie',test.cookie+'; HttpOnly; SameSite=Strict; Path=/');
      res.writeHead(200,{'Content-Type':types[file.split('.').pop()]||'application/octet-stream',
        'Content-Security-Policy':policy,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
      res.end(content);
    } catch {if (!res.headersSent) res.writeHead(404);res.end();}
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
  test=syntheticEnvironment(origin);
  if(cloud)test.env.DRIVE_ARCHIVE_AUDIO=secret;
  delete test.env.READING_DB;
  return {origin,drive,tutor,close(){server.closeAllConnections();server.close();test.close();}};
}
if (import.meta.url === pathToFileURL(process.argv[1]||'').href) {
  const {origin} = await startPreview(Number(process.env.PORT||8797));
  console.log('好多鱼书房 · 本机合成账号预览 '+origin+'/reading/');
}
