// node --test tests/answer.test.mjs  回答怎么拆开显示、问法有没有守规矩。全是现编的文字。
import test from 'node:test';
import assert from 'node:assert/strict';
import {halfway,readAnswer,tidy} from '../ui/answer-view.mjs';
import {deep,earlier,prompts} from '../ui/prompts.mjs';
import {readingQuestion} from '../question.mjs';

// 露出来的和收起来的合在一起，除了要点前的记号和空白，一个字都不能少。
const bare=text=>text.replace(/^[ \t]*(?:[·•]|\d{1,2}[.、])\s*/gm,'').replace(/[\s：:]/g,'');
const whole=(text,shape)=>{const {blocks,rest}=readAnswer(text,shape);return bare([...blocks.map(([,words,term=''])=>term+words),rest].join('\n'));};
const kinds=(text,shape)=>readAnswer(text,shape).blocks.map(b=>b[0].split(' ')[0]);

test('按格式写的：一句话最醒目，要点紧跟，空一行以后的收起来',()=>{
  const {blocks,rest,label}=readAnswer('潮水涨满，两岸显得更开阔。\n· 「潮平」是水面和岸齐平\n· 「一帆悬」是帆正正地挂着\n\n这两句写的是顺风顺水的早晨。\n\n后面还有一段。');
  assert.deepEqual(blocks,[['core','潮水涨满，两岸显得更开阔。'],['point','「潮平」是水面和岸齐平'],['point','「一帆悬」是帆正正地挂着']]);
  assert.equal(rest,'这两句写的是顺风顺水的早晨。\n\n后面还有一段。');
  assert.equal(label,'展开看看');
  assert.deepEqual(readAnswer('只有一句。'),{blocks:[['core','只有一句。']],rest:'',label:'展开看看'});
  assert.deepEqual(kinds('先说结论。\n\n· 要点隔了一行\n\n· 又隔一行\n\n展开的话。'),['core','point','point']);
});
test('没按格式写的照常露出来，不丢字：整段、不空行、旧回答、只有要点、带编号',()=>{
  const long='这句写的是江上清晨的开阔，水面和岸齐平，船帆正正地挂着。后半句说风向正好，不用费力就能走。作者写到这里，心里是松快的。';
  let read=readAnswer(long);
  assert.deepEqual(read.blocks,[['core',long.slice(0,28)],['line',long.slice(28)]]);
  assert.equal(read.rest,'');
  read=readAnswer('江水涨平，风也正好。\n难懂的是「悬」，意思是高高挂着。\n整句是写景，也写心情。');
  assert.deepEqual(read.blocks.map(b=>b[0]),['core','line','line']);
  assert.equal(read.rest,'');
  assert.deepEqual(kinds('· 第一点\n· 第二点'),['point','point']);
  assert.deepEqual(readAnswer('总的说。\n1. 先退潮\n2、再点灯\n3.5 米高的灯塔').blocks.map(b=>b[1]),['总的说。','先退潮','再点灯','3.5 米高的灯塔']);
  assert.deepEqual(kinds('他说「慢一点，海不会跑。」意思是做事别急，急了反而看不清路。再往后就没有了。'),['core','line']);
  assert.equal(readAnswer('他说「慢一点，海不会跑。」意思是做事别急，急了反而看不清路。再往后就没有了。').blocks[0][1],'他说「慢一点，海不会跑。」意思是做事别急，急了反而看不清路。');
  assert.equal(readAnswer('字'.repeat(120)).blocks[0][0],'core long');
  for(const text of [long,'一。\n\n二。\n三。\n\n· 四\n· 五','· 一\n· 二\n· 三\n· 四\n· 五\n· 六\n· 七','甲\n乙\n\n丙','\n\n  前面空着。'])
    for(const shape of ['core','word','list','asks','whole'])assert.equal(whole(text,shape),bare(text),shape+'：'+text);
});
test('查词先露读音和句里的意思，新旧两种写法都认；没写读音就按普通的来',()=>{
  for(const text of ['jì\n雨停了，天放晴。\n\n平常指雨雪停止。','jì\n雨停了，天放晴。\n平常指雨雪停止。']){
    const {blocks,rest,label}=readAnswer(text,'word');
    assert.deepEqual(blocks,[['sound','jì'],['core','雨停了，天放晴。']]);
    assert.deepEqual([rest,label],['平常指雨雪停止。','平常的意思']);
  }
  assert.deepEqual(kinds('/ˈæŋkʃəs/\n心里着急','word'),['sound','core']);
  assert.deepEqual(kinds('这个字读 jì，意思是雨停。\n放在这里说天晴了。','word'),['core','line']);
  assert.deepEqual(kinds('读音拿不准。\n大概是雨停。','word'),['core','line']);
});
test('一行一个的先露四个；问题全露；读后感整段照放',()=>{
  const {blocks,rest,label}=readAnswer('霁：jì，雨停\n舷：xián，船边\n没有记号的一行\n潴：zhū，积水\n滩涂：tān tú，泥滩\n汊：chà，河岔','list');
  assert.deepEqual(blocks[0],['item','jì，雨停','霁']);
  assert.deepEqual(blocks.map(b=>b[0]),['item','item','line','item']);
  assert.equal(rest,'滩涂：tān tú，泥滩\n汊：chà，河岔');
  assert.equal(label,'其余的');
  assert.deepEqual(kinds('老周为什么不急？\n\n换了你会等吗？','asks'),['core','core']);
  assert.deepEqual(readAnswer('第一段。\n\n第二段。','whole').blocks,[['line','第一段。\n\n第二段。']]);
});
test('边写边显示：已经露出来的只往后长，不会忽大忽小、忽然收走',()=>{
  const answers=[['潮水涨满，两岸更开阔。顺风时船帆高高挂起。\n· 「潮平」是水面和岸齐平\n· 「悬」是高挂\n\n**这两句**写的是早晨。\n- 先写水\n- 再写风','core'],
    ['jì\n雨停了，天放晴。\n\n平常指雨雪停止。','word'],['霁：jì，雨停\n舷：xián，船边\n潴：zhū\n汊：chà\n滩：tān','list'],['老周为什么不急？\n换了你呢？','asks']];
  for(const [text,shape] of answers){
    let before={blocks:[],rest:''};
    for(let n=1;n<=text.length;n++){
      const now=readAnswer(halfway(text.slice(0,n)),shape);
      assert.doesNotMatch(now.blocks.map(b=>b[1]).join('\n')+now.rest,/\*|^#|\n·$/,'半个符号不露出来');
      if(shape==='core')for(const [i,[kind,words]] of before.blocks.entries()){
        assert.equal(now.blocks[i]?.[0],kind,'第 '+n+' 个字');
        assert.ok(now.blocks[i][1].startsWith(words),'第 '+n+' 个字：'+words+' → '+now.blocks[i][1]);
      }
      assert.ok(now.blocks.length>=before.blocks.length);
      assert.ok(now.rest.length>=before.rest.length-2);
      before=now;
    }
    assert.deepEqual(before,readAnswer(tidy(text),shape),'写完和最终内容一样');
  }
  assert.equal(halfway('好\ud83d'),'好');
  assert.equal(halfway('说到 **潮平'),'说到 潮平');
});
test('问法都放得下最长的追问，写明拿不准就直说；上一版的原话没有动',async()=>{
  const call=(words,...args)=>typeof words==='function'?words(...args):words;
  for(const [name,table] of Object.entries({prompts,deep,earlier}))for(const [key,words] of Object.entries(table)){
    const question=call(words,'问'.repeat(key==='follow'?500:12),999);
    assert.ok(readingQuestion({title:'书',chapterTitle:'章',quote:'句',question}),name+'.'+key+' '+question.length);
  }
  for(const key of ['ask','passage','part','story','who','guide','recap','follow'])for(const table of [prompts,deep]){
    const words=call(table[key],'老周',3);
    assert.match(words,/不剧透|不透露|不要提摘录之后|不提后面/,key);
    assert.match(words,/拿不准|不确定|看不出来|只根据摘录/,key);
  }
  // 编号由这些字算出来。改动其中一个字，主人以前答过的就都认不出来了。
  const {createHash}=await import('node:crypto');
  const mark=createHash('sha256').update(Object.keys(earlier).sort().map(key=>key+call(earlier[key],'甲',2)).join('\n')).digest('hex').slice(0,16);
  assert.equal(mark,'56704048886ae96a');
});
