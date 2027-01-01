import test from 'node:test';
import assert from 'node:assert/strict';
import {menuPosition} from '../ui/pick-menu.mjs';

const view={left:8,right:382,top:58,bottom:786},bar={width:374,height:62};
const line=(y,x=24,w=38)=>({top:y,bottom:y+22,left:x,right:x+w,width:w});
const check=(lines,area=view,mobile=true,size=bar,screen)=>{
  const pos=menuPosition(lines,size,area,mobile,screen),{x,y}=pos;
  assert.ok(x>=area.left&&x+size.width<=area.right);
  assert.ok(y>=(screen||area).top&&y+size.height<=(screen||area).bottom);
  for(const r of lines)assert.ok(y>=r.bottom||y+size.height<=r.top||x>=r.right||x+size.width<=r.left);
  return pos;
};

test('触屏首行向下，中间和末行向上，收起底栏也不遮字',()=>{
  assert.ok(check([line(76)]).y>=98+34);
  assert.ok(check([line(305,157)]).y+bar.height<=305-64);
  assert.ok(check([line(753)]).y+bar.height<753);
  assert.ok(check([line(809,81)],{...view,top:8,bottom:836}).y+bar.height<809);
});
test('多行按首尾放，忽略矩形顺序，桌面尖角仍指向选词',()=>{
  const lines=[line(220,42),line(205,211),line(490,190)];
  assert.ok(check(lines).y+bar.height<=205);
  assert.ok(check([line(71),line(365)]).y>=387);
  const {x,y,arrow,tail}=check([line(320,700)],{...view,left:50,right:1020},false,{width:404,height:62});
  assert.equal(x+arrow,719);assert.equal(tail,'down');assert.equal(y+62,308);
});
test('短窗借用上下栏，横屏有空白时可停在选区旁边',()=>{
  const area={...view,bottom:145},lines=[line(62),line(111)];
  assert.equal(menuPosition(lines,bar,area,true),null);
  const small={...bar,height:40},screen={top:4,bottom:193};
  check(lines,area,true,small,screen);
  check([line(4),line(171)],{...screen,left:8,right:800},false,small,screen);
});
