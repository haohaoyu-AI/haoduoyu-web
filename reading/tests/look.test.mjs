import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {readLook,sizeChoices,usual,writeLook} from '../ui/look.mjs';
import {splitTitle} from '../ui/heading.mjs';

// 上一版读设置的办法，原样抄在这里：退回去时要照常能用。
const old=saved=>({theme:'paper',size:20,line:1.95,zoom:100,script:'original',...saved});
const now=(saved,phone=false)=>{const {rest,look}=readLook(saved);return {rest,shown:{...usual(phone),...look},look};};

test('老设置：三项都是老默认的换成新默认，改过的那几项留着',()=>{
  assert.deepEqual(now(undefined).shown,{theme:'white',font:'sans',size:21,line:1.95});
  assert.deepEqual(now({},true).shown,{theme:'white',font:'sans',size:19,line:1.95});
  // 夜航皮肤下默认夜间纸；本人选过的，哪张都算数，白纸也是。
  assert.equal(usual(false,true).theme,'night');
  for(const theme of ['white','paper','sage'])assert.equal({...usual(false,true),...readLook(writeLook({},{theme})).look}.theme,theme);
  // 老版本翻一次书就会把整份设置写回去，里面这三个值不是本人选的。
  const untouched={theme:'paper',size:20,line:1.95,zoom:100,script:'original',selectionHints:3,local:{'甲':'7'}};
  assert.deepEqual(now(untouched).look,{});
  assert.deepEqual(now(untouched).rest,{zoom:100,script:'original',selectionHints:3,local:{'甲':'7'}},'别的设置一样不少');
  assert.deepEqual(now({...untouched,theme:'night'}).shown,{theme:'night',font:'sans',size:21,line:1.95});
  assert.deepEqual(now({...untouched,size:24,line:2.35}).shown,{theme:'white',font:'sans',size:24,line:2.35});
  assert.deepEqual(now({...untouched,theme:'sage',size:16}).shown,{theme:'sage',font:'sans',size:16,line:1.95});
});
test('存了再读一样；坏的值不认；没选过的不写',()=>{
  for(const look of [{},{theme:'paper'},{size:20},{theme:'night',font:'serif',size:20,line:1.95},{theme:'white',size:28},{line:1.6}]){
    const saved=JSON.parse(JSON.stringify(writeLook({zoom:125,script:'cn'},look)));
    assert.deepEqual(readLook(saved),{rest:{zoom:125,script:'cn'},look},JSON.stringify(look));
  }
  assert.deepEqual(readLook({look:{theme:'紫',size:'大',line:-1,font:9},theme:'green',size:null,line:99}).look,{});
});
test('退回上一版照常能用，选过的还在；在上一版里又改了，回来也认',()=>{
  // 白是新加的，上一版没有，用它自己的默认。
  const white=writeLook({zoom:100,script:'original'},{theme:'white'});
  assert.equal(old(white).theme,'paper');
  assert.equal(old(white).size,20);
  const mine=writeLook({zoom:100,script:'original'},{theme:'night',font:'serif',size:24});
  assert.deepEqual([old(mine).theme,old(mine).size,old(mine).line],['night',24,1.95]);
  // 上一版把整份写回来：没动过的，回来还是原来那样。
  assert.deepEqual(readLook(old(mine)).look,{theme:'night',font:'serif',size:24});
  assert.deepEqual(readLook(old(white)).look,{theme:'white'});
  assert.deepEqual(readLook({...old(mine),theme:'sage'}).look,{theme:'sage',font:'serif',size:24});
  assert.deepEqual(readLook({...old(white),size:28}).look,{theme:'white',size:28});
});
test('字号从小到大排，里面有一个「默认」',()=>{
  assert.deepEqual(sizeChoices(false).map(([,name])=>name),['16','18','20','默认','24','28']);
  assert.deepEqual(sizeChoices(true).map(([,name])=>name),['16','18','默认','20','24','28']);
});
test('章名开头的号拆出来，拼起来和原来一字不差',()=>{
  const near=['第一章 退潮','十四 归港','六 旧网'];
  for(const [title,no,rest] of [['六 旧网','六','旧网'],['第六章 旧网','六','旧网'],['6 旧网','6','旧网'],['第 12 章　旧网','12','旧网'],['第十四回：旧网','十四','旧网'],
    ['6. 旧网','6','旧网'],['十四、旧网','十四','旧网'],['第三节 旧网','三','旧网'],['Chapter 6 The Net','6','The Net'],['chapter iv: The Net','IV','The Net'],['第六章旧网','六','旧网']]){
    const parts=splitTitle(title,near);
    assert.deepEqual([parts?.no,parts?.rest],[no,rest],title);
    assert.equal(parts.lead+parts.rest,title);
  }
});
test('没有号、只有号、说的是数量的，都照原样显示',()=>{
  for(const title of ['旧网','序','','第六章','六','1984','3.14 的故事','一个人的海','十年','第一次出海','第一卷 风起 · 第六章 旧网','24 小时','3 个人','第一部分'])
    assert.equal(splitTitle(title,['第一章 退潮','旧网']),null,title);
  // 前后真有挨着的号，才当成章号。
  assert.equal(splitTitle('3 个人',['2 海上','3 个人','4 回家'])?.no,'3');
  assert.equal(splitTitle('24 小时',['23 海上','24 小时'])?.no,'24');
});

test('夜间纸外面借的颜色和工作台夜航皮肤一模一样',async()=>{
  const lines=s=>s.trim().split(/;\s*/).filter(Boolean).map(l=>l.trim());
  const night=(await readFile(new URL('../../public/tokens.css',import.meta.url),'utf8')).match(/:root\[data-skin="night"\] \{([^}]*)\}/)[1];
  const ours=(await readFile(new URL('../ui/style.css',import.meta.url),'utf8')).match(/:host\(\.reading-night\),\.reading-night\{([^}]*)\}/)[1];
  assert.ok(lines(night).length>30);
  assert.deepEqual(lines(ours),lines(night));
});
