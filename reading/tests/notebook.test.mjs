import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bare,kindOf} from '../ui/notebook.mjs';

const legacy={id:'a',revision:1,thought:'',ai:'',source:{quote:'潮平两岸阔'}};
test('正文里的一键「删划线」只对新版的空划线开放，旧笔记和有内容的都不给',()=>{
  assert.equal(bare({...legacy,kind:'mark'}),true);
  // 旧版没有类别：显示上算划线，但不能一键删。
  assert.equal(kindOf(legacy),'mark');
  assert.equal(bare(legacy),false);
  for(const more of [{question:'问到一半'},{pendingChat:{id:'x'}},{delivery:'pending'},{thought:'想法'},{ai:'回答'}])
    assert.equal(bare({...legacy,kind:'mark',...more}),false,JSON.stringify(more));
  for(const kind of ['thought','excerpt'])assert.equal(bare({...legacy,kind}),false);
  assert.equal(bare(undefined),false);
});

test('书签存成带 spot 的空划线，新版单独认，不混进划线；写了想法的就不再当书签',()=>{
  const spot={...legacy,kind:'mark',spot:true};
  assert.equal(kindOf(spot),'bookmark');
  assert.equal(kindOf({...spot,spot:undefined}),'mark');
  // 在旧版页面上给它写了想法，字不能藏起来。
  assert.equal(kindOf({...spot,kind:'thought',thought:'想法'}),'thought');
  assert.equal(kindOf({...spot,ai:'回答'}),'mark');
});
