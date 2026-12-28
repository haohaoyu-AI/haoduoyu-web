import test from 'node:test';
import assert from 'node:assert/strict';
import {verify} from 'node:crypto';
import {handleReading} from '../server/index.mjs';
import {coverUrl} from '../server/cover.mjs';
import {folderType,ownerId,publicKey,secret,sha,simulatedDrive} from './server-drive-fixture.mjs';

let turn=0;
function fixture(t){
  const drive=simulatedDrive();
  // 每个用例换一份等价的密钥文本，避免沿用上个用例留在内存里的令牌和目录。
  const env={DRIVE_ARCHIVE_AUDIO:secret+' '.repeat(++turn)};
  t.mock.method(globalThis,'fetch',(url,init)=>drive.reply(new Request(url,init)));
  drive.call=async(path='drive',extra=env,owner=ownerId)=>{
    const response=await handleReading(new Request('https://fixture.invalid/api/reading/'+path),extra,{ownerId:owner});
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    assert.equal(response.headers.has('access-control-allow-origin'),false);
    return response;
  };
  drive.list=async()=>(await drive.call()).json();
  return drive;
}

test('没有只读账号或文件夹还没共享时，书架照常打开，只是没有云盘的书',async t=>{
  const drive=fixture(t);
  assert.deepEqual(await (await drive.call('drive',{})).json(),{enabled:false,books:[],problems:[],weread:null});
  assert.equal((await drive.call('weread',{})).status,404);
  assert.equal(drive.calls.length,0);
  drive.nodes.delete('shelf');
  assert.deepEqual(await drive.list(),{enabled:false,books:[],problems:[],weread:null});
  assert.equal((await drive.call('drive/local-'+'0'.repeat(64))).status,404);
  assert.equal((await drive.call('weread')).status,404);
});

test('只认主人自己的那个文件夹：别人共享来的同名文件夹不算，有两个时不猜',async t=>{
  const drive=fixture(t);
  drive.folder('trap','好多鱼书房','',{owners:[{permissionId:'stranger'}]});
  drive.file('bad','外人的书.txt','坏','trap');
  drive.file('good','样书.txt','好');
  assert.deepEqual((await drive.list()).books.map(b=>b.name),['样书.txt']);
  drive.folder('second','好多鱼书房');
  assert.equal((await drive.call()).status,503);
});

test('列出三种能读的格式，一层子文件夹也算；打不开的说明原因；微信读书那个文件夹里的文字不是书',async t=>{
  const drive=fixture(t);
  drive.size=5; // 顺带验证分页
  drive.file('E','甲 - 作者.epub','epub');
  drive.file('P','乙.PDF','%PDF','shelf',{mimeType:'application/pdf'});
  drive.file('T','丙.txt','文');
  drive.file('X','改过名的丙.txt','文');
  drive.folder('sub','小说','shelf');
  drive.file('S','丁.txt','子目录里的书','sub');
  drive.folder('deep','更深','sub');
  drive.file('D','戊.txt','再下一层','deep');
  drive.file('M','己.mobi','x');drive.file('A','庚.azw3','x');
  drive.file('Z','辛.txt','','shelf');
  drive.file('B','壬.epub','x','shelf',{size:String(129*1024*1024)});
  drive.file('N','癸.pdf','x','shelf',{capabilities:{canDownload:false}});
  drive.file('I','截图.png','x');
  drive.add('G',{name:'快捷方式.epub',mimeType:'application/vnd.google-apps.shortcut',parents:['shelf'],size:'3'});
  drive.folder('away','微信读书','shelf');
  drive.file('W','books.json','[]','away');
  drive.file('note','某本书.txt','划线不是书','away');
  const data=await drive.list();
  assert.equal(data.enabled,true);
  assert.deepEqual(data.books.map(b=>b.name).sort(),['丁.txt','丙.txt','乙.PDF','甲 - 作者.epub'].sort());
  assert.deepEqual(data.books.find(b=>b.name==='丁.txt'),{id:'local-'+sha('子目录里的书'),name:'丁.txt',format:'txt',size:18});
  assert.deepEqual(Object.fromEntries(data.problems.map(p=>[p.name,p.problem])),
    {'己.mobi':'format','庚.azw3':'format','辛.txt':'empty','壬.epub':'size','癸.pdf':'file','快捷方式.epub':'file'});
  assert.deepEqual(data.weread,{version:sha('[]'),size:2});
  assert.ok(!JSON.stringify(data).includes('"W"')&&!JSON.stringify(data).includes('"away"'),'不把云盘编号给页面');
  assert.equal(await (await drive.call('weread')).text(),'[]');
});

test('只用只读权限签名，取书前再核对一次，原样流给浏览器',async t=>{
  const drive=fixture(t);
  drive.file('one','样书.txt','整本正文');
  const {books:[book]}=await drive.list();
  const [header,claims,signature]=drive.tokens[0].get('assertion').split('.');
  assert.ok(verify('sha256',Buffer.from(header+'.'+claims),publicKey,Buffer.from(signature,'base64url')));
  assert.equal(JSON.parse(Buffer.from(claims,'base64url')).scope,'https://www.googleapis.com/auth/drive.readonly');
  const before=drive.calls.length,response=await drive.call('drive/'+book.id);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('x-reading-size'),'12');
  assert.equal(await response.text(),'整本正文');
  assert.deepEqual(drive.calls.slice(before).map(c=>c.url.searchParams.get('alt')||'info'),['info','media'],'刚看过书架时不重复列目录');
  assert.ok(drive.calls.every(c=>c.method==='GET'||c.url.hostname==='oauth2.googleapis.com'),'从不写云盘');
});

test('改名、移动、重新上传同一个文件，编号不变；内容换了、移出或删掉就取不到旧的',async t=>{
  const drive=fixture(t);
  const node=drive.file('one','样书.txt','原文');
  const {books:[{id}]}=await drive.list();
  Object.assign(node,{name:'换个名字.txt',version:'9'});
  assert.equal((await drive.list()).books[0].id,id);
  assert.equal((await drive.call('drive/'+id)).status,200);
  drive.nodes.delete('one');
  drive.file('again','样书.txt','原文');
  assert.equal(await (await drive.call('drive/'+id)).text(),'原文','旧目录还留在内存里也能找到新位置');
  drive.nodes.get('again').parents=['elsewhere'];
  assert.equal((await drive.call('drive/'+id)).status,404);
  drive.file('again','样书.txt','改过的原文');
  assert.equal((await drive.call('drive/'+id)).status,404);
});

test('半截文件会中断，云盘出错回 503，地址参数和别的编号一律不认',async t=>{
  const drive=fixture(t);
  drive.file('one','样书.txt','一二三四');
  const {books:[{id}]}=await drive.list();
  drive.media=()=>new Response('一二');
  await assert.rejects((await drive.call('drive/'+id)).text());
  drive.media=()=>new Response('一二三四五');
  await assert.rejects((await drive.call('drive/'+id)).text());
  drive.media=()=>new Response(null,{status:500});
  assert.equal((await drive.call('drive/'+id)).status,503);
  for(const path of ['drive/one','drive/local-abc','drive/'+id+'?alt=1','drive?q=1','weread/x','cover'])assert.equal((await drive.call(path)).status,404,path);
  assert.equal((await handleReading(new Request('https://fixture.invalid/api/reading/drive',{method:'PUT',body:'{}'}),{},{ownerId})).status,405);
  assert.equal((await drive.call('drive',{},'')).status,403);
});

test('封面只转微信读书的图片，不带身份，不认别的地址',async t=>{
  const drive=fixture(t),key=url=>Buffer.from(url).toString('base64url');
  const asked=[];
  const jpeg=Buffer.from([255,216,255,224,1,2,3]);
  drive.other=request=>{asked.push([request.url,request.headers.get('authorization'),request.headers.get('cookie')]);
    return new Response(request.url.includes('html')?'<html>':jpeg,{headers:{'content-type':'application/octet-stream'}});};
  const good='https://cdn.weread.qq.com/weread/cover/1/x.jpg';
  const response=await drive.call('cover/'+key(good));
  assert.equal(response.headers.get('content-type'),'image/jpeg');
  assert.deepEqual(asked,[[good,null,null]]);
  assert.equal((await drive.call('cover/'+key('https://cdn.weread.qq.com/html'))).status,502);
  for(const url of ['https://example.com/a.jpg','https://weread.qq.com.example.com/a.jpg','https://bucket-1.cos.myqcloud.com/a.jpg','file:///etc/passwd',
    'https://cdn.weread.qq.com:8443/a.jpg','https://a:b@cdn.weread.qq.com/a.jpg','不是地址']){
    assert.equal(coverUrl(key(url)),null,url);
    assert.equal((await drive.call('cover/'+key(url))).status,404);
  }
  assert.equal(asked.length,2);
});
