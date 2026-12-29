import test from 'node:test';
import assert from 'node:assert/strict';
import {noteWhen,splitNote,sketchPlan,selectedWords,notePart,nextIdeaAction,taskDraft,taskAnchor} from '../web/core/note-segments.mjs';

const day='2026-12-27';
test('Chinese speech: grouped actions share one date, even without commas before the next topic',()=>{
  const text='今天我读完了《史记》，我想写一篇读后感。明天买花、寄书，后天给爸爸打电话。今天很开心。';
  const items=splitNote(text,day);
  assert.deepEqual(items.map(p=>p.kind),['book','writing','todo','todo','todo','diary']);
  assert.deepEqual(items.slice(2,5).map(p=>p.date),['2026-12-28','2026-12-28','2026-12-29']);
  for(const p of items)assert.equal(p.quote,text.slice(p.start,p.end));
  assert.equal(items.map(p=>p.quote).join(''),text);
  const long=splitNote('明天上午记得把书还给小王下周一去跑步，另外想写一篇讲春天的文章。',day);
  assert.deepEqual(long.map(p=>p.kind),['todo','todo','writing']);
  assert.equal(long[0].date,'2026-12-28');
  assert.equal(long[1].date,'2026-12-28');
  assert.equal(noteWhen('星期二',day),'2026-12-29');
  assert.equal(noteWhen('明晚','2026-12-31'),'2027-01-01');
  assert.equal(noteWhen('2028年2月29日发布',day),'2028-02-29');
  assert.equal(noteWhen('2月30号',day),null);
  assert.equal(noteWhen('下个星期',day),null);
  assert.deepEqual(splitNote('还有一个想法：给书桌做盏阅读灯。',day).map(p=>p.kind),['idea']);
});
test('do not turn the sentence of an unrelated topic into a task or silently forward it',()=>{
  const text='🍀 读到一句话，心情很好。\n 这里不能发。  明天去打印海报！';
  const note={text,date:day};
  const parts=splitNote(text,day);
  assert.equal(parts[0].quote,'🍀 读到一句话，心情很好。');
  assert.equal(parts.at(-1).kind,'todo');
  assert.equal(parts[1].kind,'');
  assert.equal(selectedWords(note,[parts.at(-1),parts[0],parts[0]]),'🍀 读到一句话，心情很好。\n\n明天去打印海报！');
  const first=notePart(text,0,3,day);
  assert.equal(first.quote,'🍀');
  assert.equal(selectedWords(note,[first]),'🍀');
  assert.throws(()=>selectedWords(note,[{...first,quote:'不同的原文'}]));
  assert.throws(()=>selectedWords(note,[]));
});
test('suggestions preserve the literal passage and the same model answer is reused',()=>{
  const note={date:day,text:'蔚蓝的窗户。明天去商店买菜。还想换个杯子。'};
  const plan=sketchPlan(note,{uses:[['book','蔚蓝的窗户'],['diary','原文没有的句子']],
    todos:[{text:'买菜',when:'day',date:'2026-12-28'},{text:'换个杯子',when:'deadline',due_date:'2027-01-10'}]},day);
  assert.equal(plan[0].kind,'book');
  assert.equal(plan[0].ai,true);
  assert.equal(plan[1].text,'买菜');
  assert.equal(plan[1].quote,'明天去商店买菜。');
  assert.equal(plan[2].quote,'还想换个杯子。');
  assert.equal(plan.at(-1).due_date,'2027-01-10');
  const repeated=splitNote('相同句子。相同句子。',day,[['book','相同句子']]);
  assert.ok(!repeated.some(p=>p.ai));
});

test('the next step always uses the selected idea, keeps the original and skips a used suggestion',()=>{
  const part={quote:'还有一个想法：给书桌做盏阅读灯。'};
  const suggestion={next:['给书桌做盏','量一下桌面能留多宽的位置']};
  const first=nextIdeaAction(part,suggestion);
  assert.equal(first.text,suggestion.next[1]);
  assert.equal(first.ai,true);
  const second=nextIdeaAction(part,suggestion,[first]);
  assert.match(second.text,/给书桌做盏阅读灯.*草图/);
  assert.equal(second.ai,false);
  assert.equal(nextIdeaAction(part,{next:['另一个想法','无关']}).text,second.text);
  assert.match(nextIdeaAction(part,suggestion,[first,second]).text,/材料/);
  assert.equal(part.quote,'还有一个想法：给书桌做盏阅读灯。');
});

test('转待办优先带出同条记录里明确要做的事，改写标题保留对应原话',()=>{
  const note={date:day,text:'今天路过旧书店，门前的树有些发黄了。明天把借来的书还回去。'};
  const chosen=taskDraft({note,tasks:[]},{mode:'todo'},null,null,day);
  assert.equal(chosen.text,'把借来的书还回去');
  assert.equal(chosen.date,'2026-12-28');
  const source=taskAnchor(note,chosen,'归还借来的书');
  assert.equal(note.text.slice(source.start,source.end),'明天把借来的书还回去。');
});
test('多个待办按原句顺序预填，改写后的旧待办不占用下一条，重名时不猜另一句',()=>{
  const note={date:day,text:'今天寄书。明天寄书。后天买花。'};
  const first=taskDraft({note,tasks:[]},{mode:'todo'},null,null,day);
  assert.equal(first.date,day);
  const next=taskDraft({note,tasks:[{...first,text:'把新书寄给朋友'}]},{mode:'todo'},null,null,day);
  assert.equal(next.quote,'明天寄书。');
  assert.equal(taskAnchor(note,next,'买花').quote,'后天买花。');
  assert.equal(taskAnchor(note,next,'买花',next).quote,'明天寄书。');
  assert.equal(taskAnchor(note,next,'寄书').quote,'明天寄书。');
});
