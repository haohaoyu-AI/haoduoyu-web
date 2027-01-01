import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildOpening,normalizeAnnotations} from '../ui/tutor-opening.mjs';

test('normalizeAnnotations 兼容对象、数组与思理解拓译音字符串，不猜测不丢有效项',()=>{
  const point={paragraph:2,quote:'科举考试的事告一段落，苏轼又得考虑自己的出处了。'};
  const items=normalizeAnnotations([
    {paragraph:1,text:'解：上一段的注解'},
    {paragraph:2,quote:point.quote,items:[{kind:'思',text:'去留背后是担当与自保的权衡'},{kind:'音',text:'处读 chǔ，指退处'},{kind:'解',text:'出指出仕，处指退隐'}],拓:'可对照前后去留心境'}
  ],point);
  assert.deepEqual(items,[
    {kind:'思',text:'去留背后是担当与自保的权衡'},
    {kind:'音',text:'处读 chǔ，指退处'},
    {kind:'解',text:'出指出仕，处指退隐'},
    {kind:'拓',text:'可对照前后去留心境'}
  ]);
});

test('buildOpening 优先复用思/理/解与真实同名/转折/笔记线索，不硬凑套话',()=>{
  const point={
    chapter:2,
    chapterTitle:'金莲烛',
    paragraph:3,
    quote:'去年冬季，赵君锡提出改官案，邓温伯弹劾苏轼的廖正一案，苏轼没有急着辩白。'
  };
  const opening=buildOpening({
    point,
    bookTitle:'苏东坡新传',
    previousText:'前一章，苏轼在衡量别人的文章，反复斟酌去取。',
    annotations:[{paragraph:3,quote:point.quote,思:'把回应指责与决定去留分开看，心态更稳。',解:'回应指责与决定留下做什么，苏轼把两件事分开了。',音:'劾读 hé，弹劾。'}]
  });
  assert.ok(opening);
  assert.equal(opening.modeLabel,'随读');
  assert.match(opening.subtitle,/苏东坡新传.*金莲烛/);
  assert.match(opening.insight,/心态更稳/,'应优先复用「思」');
  assert.ok(opening.connection,'前文与当前段同提「苏轼」，应生成真实前后联系');
  assert.match(opening.connection,/苏轼/);
  assert.deepEqual(opening.facets.map(f=>f.kind),['音','解']);
  assert.ok(opening.questions.length>=2&&opening.questions.length<=3,'问题数量应为2-3个');
  assert.ok(opening.questions.every(q=>q.prompt.includes('不剧透')));
});

test('buildOpening 无有价值材料时 insight 和 connection 为 null，宁可只给具体问题',()=>{
  assert.equal(buildOpening({point:{quote:'   '}}),null);
  const opening=buildOpening({
    point:{chapter:1,chapterTitle:'第二章',paragraph:0,quote:'窗外下着细雨，屋里很安静。'},
    previousText:'昨天集市上人声鼎沸，买卖热闹。',
    bookTitle:'测试书'
  });
  assert.ok(opening);
  assert.equal(opening.insight,null,'无译注和关联笔记时不写通用套话');
  assert.equal(opening.connection,null,'无同名/转折/笔记线索时不硬凑前后联系');
  assert.equal(opening.facets.length,0);
  assert.ok(opening.questions.length>=2&&opening.questions.length<=3);
});

test('buildOpening 从译音解拓进入时不重复已展示内容，有真实转折或已读笔记才给联系',()=>{
  const point={
    chapter:2,
    chapterTitle:'金莲烛',
    paragraph:3,
    quote:'众人以为他会立刻上书反驳，但他却一言不发地收拾书卷。',
    kind:'解',
    gloss:'他没有急着反驳，而是先稳住自己的节奏。'
  };
  const opening=buildOpening({
    point,
    guidePick:{kind:'解',gloss:'他没有急着反驳，而是先稳住自己的节奏。'},
    previousText:'朝堂上争论愈演愈烈，大家都等着看他表态。',
    annotations:[{paragraph:3,quote:point.quote,解:'他没有急着反驳，而是先稳住自己的节奏。',拓:'历史上类似处境往往越辩越乱。'}],
    notes:[{thought:'遇到争议时先沉默观察，比急着反驳更有力量。'}]
  });
  assert.equal(opening.modeLabel,'追问 · 解');
  assert.match(opening.insight,/越辩越乱/,'只补充未重复的拓，不重复已展示的解');
  assert.deepEqual(opening.facets.map(f=>f.kind),['拓'],'分项追问不重复已进入的解');
  assert.ok(opening.connection&&opening.connection.includes('转折'),'有明确转折词「却」时生成转折前后联系');
});

test('开场只取当前段包含的原句，忽略其他段、未读句和个人回答',()=>{
  const point={paragraph:1,quote:'潮水落了。'};
  const other={...point,解:'不该出现'};
  assert.deepEqual(normalizeAnnotations([{...other,paragraph:2},{...other,quote:'船靠岸了。'},
    {...other,personal:true},{...other,private:true},'别处的话'],point),[]);
  const opening=buildOpening({point,annotations:[{...point,解:'合成译注文字'}]});
  for(const q of [...opening.facets,...opening.questions])assert.ok(!q.prompt.includes('合成译注文字'));
});
