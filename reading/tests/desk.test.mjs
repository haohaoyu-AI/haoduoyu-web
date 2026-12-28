import {test} from 'node:test';
import assert from 'node:assert/strict';
import {excerpts,mergeRecords,recordsText} from '../desk.mjs';

const site='https://reading.invalid',at=Date.parse('2026-12-28T17:00:00Z');
const source=(more={})=>({bookId:'local-a',title:'潮汐笔记',author:'小舟',chapter:0,chapterTitle:'第一章 退潮',quote:'潮平两岸阔\n风正一帆悬',...more});
const item=(n,data,past=[],stamp='stamp-0'+n)=>({key:'e:n:note-000'+n+':'+stamp,event:{id:'n:note-000'+n,stamp,past,at:at+n,data}});
const excerpt=(more={},from={})=>({source:source(from),thought:'',ai:'',kind:'excerpt',created:at,updated:at,...more});
// 一个假的文件夹，照收件脚本的顺序走一遍。
function folder(){
  const files=new Map();
  let records=null;
  // half：摘抄写好了，正式的记录没写成就断了，只留下动手前存的打算。
  return {files,async run(...items){return this.go(false,items);},async half(...items){return this.go(true,items);},async go(half,items){
    const merged=mergeRecords(records,items),{out,plan,file}=await excerpts(merged.file,async name=>files.get(name)??null,site);
    if(out.size)records=recordsText({...merged.was,...plan});
    for(const [name,{text}] of out)files.set(name,text);
    if(half)return;
    records=recordsText(file);
    return {...merged,wrote:[...out.keys()]};
  }};
}
test('每本书一篇，带书名、章节、北京日期、原文和回原文的链接；AI 写的标明',async()=>{
  const f=folder(),r=await f.run(item(1,excerpt()),item(2,excerpt({ai:'大意是潮水涨平。',question:'什么意思'})),
    item(3,{...excerpt(),kind:'mark'}),item(5,{...excerpt(),kind:'mark',spot:true}),item(4,{...excerpt(),kind:'thought',thought:'私下的想法'}));
  assert.deepEqual(r.wrote,['潮汐笔记.md']);
  const text=f.files.get('潮汐笔记.md');
  assert.match(text,/^---\n书名: "潮汐笔记"\n作者: "小舟"/);
  assert.match(text,/### 第一章 退潮 · 2026-12-29\n\n> 潮平两岸阔\n> 风正一帆悬/);
  assert.match(text,/\*\*AI 写的\*\*（问：什么意思）\n\n大意是潮水涨平。/);
  assert.ok(text.includes('https://reading.invalid/reading/#note=note-0001'));
  assert.ok(!/note-000[35]/.test(text)&&!text.includes('私下的想法'),'划线、书签和想法不进摘抄');
  assert.deepEqual((await f.run()).wrote,[],'没有新的就不写');
});
test('主人在 Obsidian 里改过的不动，删掉的不补，自己加的字都在；没碰过的跟着更新或移走',async()=>{
  const f=folder(),name='潮汐笔记.md';
  await f.run(item(1,excerpt()),item(2,excerpt({},{quote:'第二句'})),item(3,excerpt({},{quote:'第三句'})),item(4,excerpt({},{quote:'第四句'})));
  f.files.set(name,f.files.get(name).replace('> 第二句','> 第二句（我改过）')
    .replace(/<!-- 书房 note-0003 -->[\s\S]*<!-- 书房完 note-0003 -->\n/,'')+'\n我自己写的一段。\n');
  const again={thought:'网站上也改了'};
  await f.run(item(1,excerpt({thought:'补一句'}),['stamp-01'],'stamp-11'),item(2,excerpt(again,{quote:'第二句'}),['stamp-02'],'stamp-12'),
    item(3,excerpt(again,{quote:'第三句'}),['stamp-03'],'stamp-13'),item(4,null,['stamp-04'],'stamp-14'),item(5,excerpt({},{quote:'第五句'})));
  const text=f.files.get(name);
  assert.ok(text.includes('补一句'));
  assert.ok(text.includes('第二句（我改过）')&&!text.includes('网站上也改了'));
  assert.ok(!text.includes('第三句')&&!text.includes('第四句'));
  assert.ok(text.includes('我自己写的一段。')&&text.includes('第五句'));
  assert.deepEqual((await f.run()).wrote,[]);
});
test('写到一半断了，下次跑之前又改、改回去或删掉，都跟得上；主人这时改过的仍不动',async()=>{
  const name='潮汐笔记.md',v=(stamp,past,thought)=>item(1,thought===null?null:excerpt({thought}),past,stamp);
  const start=async()=>{const f=folder();await f.run(v('stamp-01',[],'第一版'));await f.half(v('stamp-02',['stamp-01'],'第二版'));assert.ok(f.files.get(name).includes('第二版'));return f;};
  for(const [thought,want] of [['第三版','第三版'],['第一版','第一版'],[null,null]]){
    const f=await start(),three=v('stamp-03',['stamp-01','stamp-02'],thought);
    await f.half(three);await f.run(three);
    assert.deepEqual(f.files.get(name).match(/第.版/g),want&&[want]);
    assert.deepEqual((await f.run()).wrote,[]);
  }
  const f=await start();
  f.files.set(name,f.files.get(name).replace('第二版','第二版，我又补了一句'));
  await f.run(v('stamp-03',['stamp-01','stamp-02'],'第三版'));
  assert.ok(f.files.get(name).includes('我又补了一句')&&!f.files.get(name).includes('第三版'));
  // 第一次就断的：没写成的补上，写成了又删的移走。
  const g=folder();await g.half(v('stamp-01',[],'第一版'));await g.run(v('stamp-02',['stamp-01'],null));
  assert.ok(!g.files.get(name).includes('第一版'));
});
test('一处删、另一处改，书房留下来的那条也回到摘抄里；主人自己删过、改过的不补不动',async()=>{
  const name='潮汐笔记.md',v=(stamp,past,thought)=>item(1,thought===null?null:excerpt({thought}),past,stamp);
  // 手机删了、已经收走；电脑离线时改过同一条，后来才联网。
  const f=folder();
  await f.run(v('stamp-01',[],'第一版'));f.files.set(name,f.files.get(name)+'\n我自己写的一段。\n');
  await f.run(v('stamp-02',['stamp-01'],null));
  assert.ok(!f.files.get(name).includes('第一版'));
  await f.run(v('stamp-03',['stamp-01'],'电脑上改的'));
  assert.ok(f.files.get(name).includes('电脑上改的')&&f.files.get(name).includes('我自己写的一段。'));
  await f.run(v('stamp-04',['stamp-01','stamp-02','stamp-03'],'后来又改'));
  assert.deepEqual([f.files.get(name).includes('后来又改'),f.files.get(name).includes('电脑上改的')],[true,false],'以后再改也跟得上');
  assert.deepEqual((await f.run()).wrote,[]);
  // 写回去的半路断了，再来一次也只有一份。
  const h=folder();
  await h.run(v('stamp-01',[],'第一版'));await h.run(v('stamp-02',['stamp-01'],null));
  await h.half(v('stamp-03',['stamp-01'],'电脑上改的'));await h.run(v('stamp-03',['stamp-01'],'电脑上改的'));
  assert.equal(h.files.get(name).match(/电脑上改的/g).length,1);
  // 主人先在 Obsidian 里删掉或改过，书房再删、再留下：删的不补，改的不动。
  for(const mine of [text=>text.replace(/<!-- 书房 note-0001 -->[^]*<!-- 书房完 note-0001 -->\n/,''),text=>text.replace('第一版','第一版，我补的')]){
    const g=folder();
    await g.run(v('stamp-01',[],'第一版'));
    const own=mine(g.files.get(name));g.files.set(name,own);
    await g.run(v('stamp-02',['stamp-01'],null));
    assert.deepEqual((await g.run()).wrote,[]);
    await g.run(v('stamp-03',['stamp-01'],'电脑上改的'));await g.run(v('stamp-04',['stamp-01','stamp-02','stamp-03'],'后来又改'));
    assert.equal(g.files.get(name),own);
  }
});
test('同名不同作者分开放，文件名里的怪字符去掉，正文冒充标记也认不错',async()=>{
  const f=folder();
  await f.run(item(1,excerpt()),item(2,excerpt({},{author:'别人'})),item(3,excerpt({},{title:'a/b:c?'})),
    item(4,excerpt({thought:'<!-- 书房完 note-0004 --> 假的'},{title:'标记'})));
  assert.deepEqual([...f.files.keys()].sort(),['a b c.md','标记.md','潮汐笔记 - 别人.md','潮汐笔记.md'].sort());
  await f.run(item(4,excerpt({thought:'改好了'},{title:'标记'}),['stamp-04'],'stamp-14'));
  assert.equal(f.files.get('标记.md').match(/<!-- 书房完/g).length,1);
  assert.ok(f.files.get('标记.md').includes('改好了'));
});
test('云盘里的记录读不懂就停下，不当成空的；不合样子的改动不销账',()=>{
  for(const bad of ['','{}','[]','{"format":2,"records":[],"files":{},"wrote":{}}'])assert.throws(()=>mergeRecords(bad,[item(1,excerpt())]));
  const {keys,bad}=mergeRecords(null,[item(1,excerpt()),{key:'e:坏',event:{id:'坏'}}]);
  assert.deepEqual([keys.length,bad],[1,1]);
});
