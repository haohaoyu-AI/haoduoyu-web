import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';
import {Miniflare} from 'miniflare';
import {roots} from '../shared/drive-archive.mjs';

test('workerd 真实请求经授权、目录核验、下载跳转和范围转发，禁止带凭证跳到其他域',async t=>{
  const runtime=JSON.parse(await readFile(new URL('../runtime.json',import.meta.url),'utf8'));
  const playId='01234567-89ab-4cde-9123-000000000001';
  const origin='http://localhost',path='/api/v1/drive-archive/recordings/r1/audio/'+playId;
  const hosts=['a1','r1','month','category','root'],names=['音频.mp3','模拟','2024-01','01-语音速记',roots.dedao];
  const approvedSha256='a'.repeat(64);
  let mode='direct',downloads=0,leaked=false,upstream=0;
  const options={modules:true,cf:false,scriptPath:fileURLToPath(new URL('../dist/server/index.js',import.meta.url)),
    modulesRoot:fileURLToPath(new URL('../dist/server/',import.meta.url)),d1Databases:['DB'],host:'127.0.0.1',port:0,
    compatibilityDate:runtime.compatibility_date,compatibilityFlags:runtime.compatibility_flags,bindings:{
      SITE_ORIGIN:origin,PUBLIC_BUSINESS_MODE:'1',DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex'),
      DRIVE_ARCHIVE_AUDIO:JSON.stringify({client_id:'client',client_secret:'test',refresh_token:'test',dedao:'root'}),
    },outboundService:async req=>{
      upstream++;
      const url=new URL(req.url),auth=req.headers.get('authorization');
      if(url.hostname==='oauth2.googleapis.com') {
        assert.equal(req.method,'POST');
        assert.equal(new URLSearchParams(await req.text()).get('grant_type'),'refresh_token');
        return Response.json({access_token:'temporary'});
      }
      if(url.hostname==='www.googleapis.com') {
        assert.equal(auth,'Bearer temporary');
        if(!url.searchParams.has('alt')) {
          const i=hosts.indexOf(url.pathname.split('/').at(-1));
          return Response.json({name:names[i],mimeType:i?'application/vnd.google-apps.folder':'audio/mpeg',parents:[hosts[i+1]],
            trashed:false,size:'3',capabilities:{canDownload:true},sha256Checksum:approvedSha256});
        }
        if(mode!=='direct')return Response.redirect(mode==='redirect'?'https://media.googleusercontent.com/sample':
          'https://untrusted.invalid/never',302);
      } else if(url.hostname!=='media.googleusercontent.com'||auth)leaked=true;
      downloads++;
      switch(req.headers.get('range')) {
        case 'bytes=1-2':return new Response('bc',{status:206,headers:{'Content-Range':'bytes 1-2/3'}});
        case 'bytes=5-524292':return new Response(null,{status:416,headers:{'Content-Range':'bytes */3'}});
        default:return new Response('abc');
      }
    }};
  const mf=new Miniflare(options);
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('DB');
  await db.prepare('CREATE TABLE matrix_control(id INTEGER,initialized INTEGER,revision INTEGER)').run();
  await db.prepare('INSERT INTO matrix_control VALUES(1,1,0)').run();
  await db.prepare('CREATE TABLE matrix_idempotency(actor TEXT,key TEXT,request_hash TEXT,response_json TEXT,status INTEGER,created_at TEXT,PRIMARY KEY(actor,key))').run();
  const sql=await readFile(new URL('../drizzle/0034_drive_archive.sql',import.meta.url),'utf8');
  await db.batch(sql.split('--> statement-breakpoint').map(stmt=>db.prepare(stmt.trim())));
  await db.prepare("INSERT INTO matrix_drive_archive(id,kind,source,title,drive_path,audio_json,fingerprint) VALUES('r1','recording','dedao','','得到大脑备份/01-语音速记/2024-01/模拟',?,'test')").bind(
    JSON.stringify([{id:'a1',name:names[0],state:'approved',md5:'a'.repeat(32),playId,approvedSha256}])).run();
  const get=range=>mf.dispatchFetch(origin+path,{headers:range?{Range:range}:{}});
  // 即使库里已有核准的段，默认仍关读。授权回读可以核对同一条记录。
  const base=origin+'/api/v1/drive-archive/';
  assert.equal((await mf.dispatchFetch(base+'recordings')).status,404);
  assert.equal((await get('bytes=1-2')).status,404);
  const review=await mf.dispatchFetch(base+'sync?media=1',{
    headers:{Authorization:'Bearer '+options.bindings.DRIVE_ARCHIVE_SYNC_TOKEN},
  });
  assert.equal(review.status,200);
  assert.equal((await review.json()).data.items[0].audio[0].state,'approved');
  assert.equal(upstream,0);
  await mf.setOptions({...options,bindings:{...options.bindings,DRIVE_ARCHIVE_PUBLIC_READ:'1'}});
  const all=await get();
  assert.equal(all.status,416,'不分块的整份请求不给');
  assert.equal(await all.text(),'');
  assert.equal(upstream,0);
  mode='redirect';
  const part=await get('bytes=1-2');
  assert.equal(part.status,206);
  assert.equal(part.headers.get('Content-Range'),'bytes 1-2/3');
  assert.equal(await part.text(),'bc');
  assert.equal((await get('bytes=5-')).status,416);
  mode='reject';
  assert.equal((await get('bytes=1-2')).status,503);
  assert.equal(leaked,false);
  assert.equal(downloads,2);
});
