// 第10项：仅 Z-Library 搜新书全链路测试（合法公版样本 + 隔离目录 + 无结果 + 异常 + 凭据隔离）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {catalog} from '../server/catalog.mjs';
import {createZlibBridgeServer} from '../server/zlib-bridge.mjs';

test('Z-Library 搜新书全链路：实搜公版书、语言/格式筛选、无结果、异常、凭据隔离与隔离下载',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'hdy-zlib-isolated-'));
  const token=randomBytes(24).toString('hex');
  const server=createZlibBridgeServer({token,downloadDir:dir});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const {port}=server.address();
  const bridgeUrl=`http://127.0.0.1:${port}`;
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    await rm(dir,{recursive:true,force:true});
  });

  const env={ZLIB_BRIDGE_URL:bridgeUrl,ZLIB_BRIDGE_TOKEN:token};
  const req=(method,body)=>new Request('https://example.test/api/reading/catalog',{
    method,
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body),
  });

  // 1. 凭据隔离：未授权直连桥接被 401 拒绝
  const unauth=await fetch(bridgeUrl+'/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({q:'Pride'})});
  assert.equal(unauth.status,401);

  // 2. 桥接未配置时返回 503 ZLIB_UNAVAILABLE，绝不降级到其他书源
  const unconf=await catalog(req('PUT',{q:'Pride and Prejudice'}),{});
  assert.equal(unconf.status,503);
  const unconfData=await unconf.json();
  assert.equal(unconfData.error,'ZLIB_UNAVAILABLE');
  assert.equal(unconfData.source,'zlib');

  // 3. 实搜合法公版书 + 语言/格式筛选（英文 + EPUB）
  const searchRes=await catalog(req('PUT',{q:'Pride and Prejudice Jane Austen',lang:'英文',ext:'epub'}),env);
  assert.equal(searchRes.status,200);
  const searchData=await searchRes.json();
  assert.equal(searchData.source,'zlib');
  assert.ok(searchData.books.length>0,'应搜到公版书 Pride and Prejudice');
  for(const b of searchData.books) {
    assert.equal(b.via,'zlib');
    assert.equal(b.format,'EPUB');
    assert.equal(b.language,'英文');
    assert.match(b.id,/^\d+:[a-z0-9]+$/i);
  }

  // 4. 无结果测试
  const emptyRes=await catalog(req('PUT',{q:'zzzznonexistentbook99999999xyz'}),env);
  assert.equal(emptyRes.status,200);
  const emptyData=await emptyRes.json();
  assert.equal(emptyData.source,'zlib');
  assert.deepEqual(emptyData.books,[]);

  // 5. 参数校验异常
  assert.equal((await catalog(req('PUT',{q:''}),env)).status,400);
  assert.equal((await catalog(req('PUT',{q:'test',ext:'exe'}),env)).status,400);
  assert.equal((await catalog(req('POST',{id:'bad-id'}),env)).status,400);

  // 6. 实测下载合法公版书到隔离目录，验证 EPUB(ZIP) 文件头，不触碰生产书架
  const pick=searchData.books[0];
  const saveRes=await catalog(req('POST',{id:pick.id,title:pick.title,author:pick.author,format:pick.format}),env);
  assert.equal(saveRes.status,200);
  const saveData=await saveRes.json();
  assert.equal(saveData.status,'saved');
  assert.equal(saveData.book.zlibId,pick.id);
  const bytes=Buffer.from(saveData.book.contentBase64,'base64');
  assert.ok(bytes.length>1024,'下载的 EPUB 应为非空文件');
  assert.equal(bytes[0],0x50,'EPUB(ZIP) 魔数 P');
  assert.equal(bytes[1],0x4b,'EPUB(ZIP) 魔数 K');
});
