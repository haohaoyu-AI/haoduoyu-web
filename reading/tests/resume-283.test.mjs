import {test} from 'node:test';
import assert from 'node:assert/strict';
import {footprint,passage} from '../ui/resume.mjs';

test('最近二十处按原句去重，不嵌套历史，不写正文',()=>{
  const doc={chapters:[{paragraphs:['前一句。下一句！尾声。']}]};
  let anchor;
  for(let i=0;i<30;i++)anchor=footprint(anchor,{chapter:0,offset:i/40},{paragraph:i,start:4,gap:12},i,'手机');
  anchor=footprint(anchor,{chapter:0,offset:1},{paragraph:15,start:4,gap:12},31,'电脑');
  assert.equal(anchor.history.length,20);
  assert.equal(anchor.history[0].device,'电脑');
  assert.equal(anchor.history.filter(p=>p.paragraph===15).length,1);
  assert.ok(anchor.history.every(p=>!p.history&&!p.quote));
  assert.equal(passage(doc,0,{paragraph:0,start:4}),'下一句！');
  assert.equal(passage(doc,0,{paragraph:0,start:4,length:2}),'下一');
  assert.equal(passage(doc,0,null),'');
});
