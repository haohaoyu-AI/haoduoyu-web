// Loopback-only fixture for tests/browser-auto-sync.cjs: temporary synthetic D1 and the real Worker, configured like
// production's public workspace (PUBLIC_BUSINESS_MODE=1). Run after npm run build; serves until stopped.
// GET /__requests returns how many API requests of each kind reached the Worker.
import {createServer} from 'node:http';
import {fixture} from './harness.mjs';
import worker from '../dist/server/index.js';

const port=Number(process.env.AUTO_SYNC_PORT||8811),origin='http://127.0.0.1:'+port,cleanups=[];
const app=await fixture({after:fn=>cleanups.push(fn)},{origin});
const owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
const accounts=(await app.db.prepare('SELECT id FROM matrix_accounts ORDER BY id').all()).results.map(row=>row.id);
const env={DB:app.db,SITE_ORIGIN:origin,PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,
  PUBLIC_BUSINESS_ACCOUNT_IDS:JSON.stringify(accounts),DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner};
const counts={};
const server=createServer(async(incoming,outgoing)=>{
  try {
    if(incoming.url==='/__requests') {outgoing.writeHead(200,{'Content-Type':'application/json'});outgoing.end(JSON.stringify(counts));return;}
    const chunks=[];for await(const chunk of incoming)chunks.push(chunk);
    const body=Buffer.concat(chunks),path=incoming.url.split('?')[0];
    if(path.startsWith('/api/'))counts[incoming.method+' '+path]=(counts[incoming.method+' '+path]||0)+1;
    const response=await worker.fetch(new Request(new URL(incoming.url,origin),{method:incoming.method,headers:incoming.headers,
      ...(body.length?{body}:{})}),env);
    outgoing.writeHead(response.status,Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch(error) {
    console.error('adapter failure:',error.message);
    if(!outgoing.headersSent)outgoing.writeHead(500);
    outgoing.end();
  }
});
await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));
console.log(JSON.stringify({origin}));
const stop=async()=>{server.closeAllConnections();server.close();for(const fn of cleanups.reverse())await fn();process.exit(0);};
process.on('SIGINT',stop);process.on('SIGTERM',stop);
