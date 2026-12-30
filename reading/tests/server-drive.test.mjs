import test from 'node:test';
import assert from 'node:assert/strict';
import {verify} from 'node:crypto';
import {handleReading} from '../server/index.mjs';
import {coverJump,coverUrl} from '../server/cover.mjs';
import {folderType,ownerId,publicKey,secret,sha,simulatedDrive} from './server-drive-fixture.mjs';

let turn=0;
function fixture(t){
  const drive=simulatedDrive();
  // 每个用例换一份等价的密钥文本，避免沿用上个用例留在内存里的令牌和目录。
  const env={DRIVE_ARCHIVE_AUDIO:secret+' '.repeat(++turn)};
  t.mock.method(globalThis,'fetch',(url,init)=>drive.reply(new Request(url,init)));
  drive.call=async(path='drive',extra=env,owner=ownerId,headers={})=>{
    const response=await handleReading(new Request('https://fixture.invalid/api/reading/'+path,{headers}),extra,{ownerId:owner});
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    assert.equal(response.headers.has('access-control-allow-origin'),false);
    return response;
  };
  drive.list=async()=>(await drive.call()).json();
  return drive;
}

test('没有只读账号或文件夹还没共享时，书架照常打开，只是没有云盘的书',async t=>{
  const drive=fixture(t);
  assert.deepEqual(await (await drive.call('drive',{})).json(),{enabled:false,books:[],problems:[],weread:null,covers:null,quotes:null});
  assert.equal((await drive.call('weread',{})).status,404);
  assert.equal((await drive.call('covers',{})).status,404);
  assert.equal((await drive.call('quotes',{})).status,404);
  assert.equal(drive.calls.length,0);
  drive.nodes.delete('shelf');
  assert.deepEqual(await drive.list(),{enabled:false,books:[],problems:[],weread:null,covers:null,quotes:null});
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
  drive.file('B','壬.pdf','x','shelf',{size:String(129*1024*1024)});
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
    {'己.mobi':'format','庚.azw3':'format','辛.txt':'empty','壬.pdf':'size','癸.pdf':'file','快捷方式.epub':'file'});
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

test('子文件夹整个移出或删掉后，里面的书和微信读书记录马上取不到',async t=>{
  const drive=fixture(t);
  drive.folder('series','一套书','shelf');
  drive.file('one','样书.txt','原文','series');
  drive.folder('weread','微信读书','shelf');
  drive.file('record','books.json','{"books":[]}','weread');
  const {books:[{id}]}=await drive.list();
  const status=async()=>[(await drive.call('drive/'+id)).status,(await drive.call('weread')).status];
  assert.deepEqual(await status(),[200,200]);
  for(const node of ['series','weread'])drive.nodes.get(node).parents=['elsewhere'];
  assert.deepEqual(await status(),[404,404],'目录还留在内存里也不放行');
  for(const node of ['series','weread'])Object.assign(drive.nodes.get(node),{parents:['shelf'],trashed:true});
  assert.deepEqual(await status(),[404,404]);
  for(const node of ['series','weread'])drive.nodes.get(node).trashed=false;
  assert.deepEqual(await status(),[200,200]);
});

test('三十个以上的子文件夹也都列出，实在太多或记录太大就说明',async t=>{
  const drive=fixture(t);
  for(let i=0;i<152;i++){drive.folder('f'+i,'第'+i+'套','shelf');drive.file('b'+i,'书'+i+'.txt','正文'+i,'f'+i);}
  drive.folder('weread','微信读书','shelf');
  drive.file('record','books.json','{}','weread',{size:String(25*1024*1024)});
  const {books,problems,weread}=await drive.list();
  assert.equal(books.length,150);
  assert.equal(weread,null);
  assert.deepEqual(problems.map(p=>p.problem),['folders','folders','record']);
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
  for(const path of ['drive/one','drive/local-abc','drive/'+id+'?alt=1','drive?q=1','weread/x','covers/x','covers?v=1','cover'])assert.equal((await drive.call(path)).status,404,path);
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
  // 没写长度又一直往外送的，收到上限就断开，不会整个装进内存。
  let sent=0,stopped=false;
  drive.other=()=>new Response(new ReadableStream({
    pull(c){sent+=65536;if(sent>32*1048576)c.close();else c.enqueue(sent===65536?Buffer.concat([jpeg,Buffer.alloc(65536-jpeg.length)]):Buffer.alloc(65536));},
    cancel(){stopped=true;}
  }));
  assert.equal((await drive.call('cover/'+key(good))).status,502);
  assert.ok(stopped&&sent<3*1048576,'收了 '+sent);
});

test('EPUB 可以只取一段；范围写错、超出、一次要太多都拒绝，太大的不能整本取',async t=>{
  const drive=fixture(t);
  drive.file('one','样书.epub','0123456789');
  drive.file('two','样书.txt','0123456789甲');
  drive.file('huge','大书.epub','0123',undefined,{size:String(200*1024*1024)});
  const {books}=await drive.list(),id=name=>books.find(b=>b.name===name).id;
  const get=(name,range)=>drive.call('drive/'+id(name),undefined,undefined,range?{range}:{});
  const part=await get('样书.epub','bytes=2-5');
  assert.equal(part.status,206);
  assert.equal(part.headers.get('content-range'),'bytes 2-5/10');
  assert.equal(await part.text(),'2345');
  const before=drive.calls.length;
  await get('样书.epub','bytes=6-9');
  assert.deepEqual(drive.calls.slice(before).map(c=>c.url.searchParams.get('alt')),['media'],'一分钟内不重复核对');
  for(const range of ['bytes=5-2','bytes=0-10','bytes=-3','bytes=3-','bytes=0-1,3-4','items=0-1'])assert.equal((await get('样书.epub',range)).status,416,range);
  assert.equal((await get('大书.epub')).status,416);
  assert.equal((await get('大书.epub','bytes=0-'+(24*1024*1024))).status,416);
  assert.equal((await get('样书.txt','bytes=0-1')).status,200,'别的格式照旧整本取');
  drive.media=node=>new Response(node.body);
  assert.equal((await get('样书.epub','bytes=2-5')).status,503,'云盘没按段给就不转');
});

test('东京核对好的封面地址：列目录时顺带认出，不多问一次；没有、太大、有两份时都当没有',async t=>{
  const drive=fixture(t),lists=()=>drive.calls.filter(c=>c.url.pathname.endsWith('/files')).length;
  drive.folder('away','微信读书','shelf');
  drive.file('record','books.json','[]','away');
  drive.file('one','样书.txt','正文');
  const before=await drive.list(),asked=lists();
  assert.equal(before.covers,null);
  assert.deepEqual(before.weread,{version:sha('[]'),size:2});
  assert.equal((await drive.call('covers')).status,404);
  const text='{"books":{},"reads":{}}',node=drive.file('map','covers.json',text,'away');
  const at=lists(),after=await drive.list();
  assert.equal(lists()-at,asked,'列目录的次数没变');
  assert.deepEqual(after.covers,{version:sha(text),size:text.length});
  assert.deepEqual([after.weread,after.books,after.problems],[before.weread,before.books,before.problems]);
  const reply=await drive.call('covers');
  assert.equal(reply.headers.get('x-reading-version'),sha(text));
  assert.equal(await reply.text(),text);
  // 刚换了新的，内存里还记着旧的那版，也要给新的。
  drive.file('map','covers.json','{"books":{"x":{}}}','away');
  assert.equal(await (await drive.call('covers')).text(),'{"books":{"x":{}}}');
  drive.file('twin','covers.json','{}','away');
  assert.equal((await drive.list()).covers,null,'两份就不猜');
  drive.nodes.delete('twin');
  drive.file('map','covers.json','{}','away',{size:String(2*1024*1024)});
  const huge=await drive.list();
  assert.deepEqual([huge.covers,huge.problems,huge.weread.size],[null,[],2]);
  drive.nodes.delete('map');
  drive.file('stray','covers.json','{}','shelf');
  assert.equal((await drive.list()).covers,null,'放在别处的不算');
  assert.ok(node);
});

test('自己传进微信读书的书：封面跟着跳一次到临时地址；跳去别处、别的编号、再跳一次都不跟',async t=>{
  const drive=fixture(t),key=url=>Buffer.from(url).toString('base64url'),asked=[];
  const from='https://res.weread.qq.com/wrepub/CB_abc123_parsecover',to='https://wrco-40036.sh.gfp.tencent-cloud.com/CB_abc123/parsecover?sign=x%3D1';
  let next=to,last=()=>new Response(Buffer.from([255,216,255,224,1,2,3]));
  const upstream=async request=>{
    asked.push([request.url,request.headers.get('authorization'),request.headers.get('cookie'),request.redirect]);
    return /\/wrepub\/|cdn/.test(request.url)?new Response(null,{status:302,headers:{location:next}}):last();
  };
  drive.other=upstream;
  const good=await drive.call('cover/'+key(from));
  assert.equal(good.status,200);
  assert.equal(good.headers.get('content-type'),'image/jpeg');
  assert.deepEqual(asked,[[from,null,null,'manual'],[to,null,null,'manual']]);
  assert.equal(coverUrl(key(to)),null,'页面不能直接拿临时地址来取');
  assert.equal((await drive.call('cover/'+key(to))).status,404);
  for(next of ['https://example.com/CB_abc123/parsecover','http://wrco-40036.sh.gfp.tencent-cloud.com/CB_abc123/parsecover','https://wrco-1.sh.gfp.tencent-cloud.com/CB_abc123/parsecover',
    'https://wrco-40036.sh.gfp.tencent-cloud.com.example.com/CB_abc123/parsecover','https://wrco-40036.sh.gfp.tencent-cloud.com:8443/CB_abc123/parsecover',
    'https://a@wrco-40036.sh.gfp.tencent-cloud.com/CB_abc123/parsecover','https://wrco-40036.sh.gfp.tencent-cloud.com/CB_other/parsecover','https://wrco-40036.sh.gfp.tencent-cloud.com/',from,'/x','not a url']){
    asked.length=0;
    assert.equal(coverJump(from,next),null,next);
    assert.equal((await drive.call('cover/'+key(from))).status,502,next);
    assert.equal(asked.length,1,'没有跟过去 '+next);
  }
  next=to;asked.length=0;
  assert.equal((await drive.call('cover/'+key('https://cdn.weread.qq.com/weread/cover/1/x.jpg'))).status,502,'平常的封面不跟跳转');
  assert.equal(asked.length,1);
  last=()=>new Response(null,{status:302,headers:{location:to}});
  assert.equal((await drive.call('cover/'+key(from))).status,502,'只跳一次');
  for(const [reply,status] of [[()=>new Response(null,{status:404}),502],[()=>new Response(null,{status:403}),502],[()=>new Response(null,{status:500}),503],[()=>new Response(null,{status:429}),503],
    [()=>{throw new TypeError('断了');},503],[()=>new Response('<html>'),502],[()=>new Response(new Uint8Array(3*1048576)),502]]){
    last=reply;
    assert.equal((await drive.call('cover/'+key(from))).status,status);
  }
});

test('每日金句和封面表并排放：列目录时顺带列出，不多查一次；内容原样给，太大、有两份就当没有',async t=>{
  const drive=fixture(t);
  drive.folder('away','微信读书','shelf');
  assert.equal((await drive.list()).quotes,null);
  const before=drive.calls.length;
  await drive.list();
  const usual=drive.calls.length-before,text='{"kind":"haoduoyu-reading-quotes","version":1,"books":{},"quotes":[]}';
  drive.file('q','quotes.json',text,'away');
  const from=drive.calls.length,{quotes}=await drive.list();
  assert.equal(drive.calls.length-from,usual,'一次也不多问');
  assert.equal(quotes.size,Buffer.byteLength(text));
  const reply=await drive.call('quotes');
  assert.equal(await reply.text(),text);
  assert.equal(reply.headers.get('x-reading-version'),quotes.version);
  assert.equal((await drive.call('quotes/x')).status,404);
  drive.file('q2','quotes.json','{}','away');
  assert.equal((await drive.list()).quotes,null);
  drive.nodes.delete('q2');
  drive.file('q','quotes.json','{}','away',{size:String(2*1024*1024)});
  assert.equal((await drive.list()).quotes,null);
  drive.nodes.delete('q');
  drive.file('stray','quotes.json','{}','shelf');
  assert.equal((await drive.list()).quotes,null,'放错地方的不认');
});
