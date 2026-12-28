import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const code=await readFile(new URL('../formats/old-browser.mjs',import.meta.url),'utf8');
test('旧内核缺的三个函数补上后行为一致，已经有的不动，原样能拼进线程文件',async()=>{
  assert.doesNotMatch(code,/^\s*(import|export)\b/m);
  const signals={abort:AbortSignal.abort.bind(AbortSignal)},own=vm.createContext({AbortController,AbortSignal:signals});
  vm.runInContext('delete Promise.withResolvers;'+code,own);
  assert.equal(await vm.runInContext('{const {promise,resolve}=Promise.withResolvers();resolve(7);promise}',own),7);
  await assert.rejects(vm.runInContext('{const {promise,reject}=Promise.withResolvers();reject(new Error("no"));promise}',own),/no/);
  const a=new AbortController(),b=new AbortController(),any=signals.any([a.signal,b.signal]);
  assert.equal(any.aborted,false);
  b.abort('停');a.abort('晚了');
  assert.equal(any.reason,'停');
  assert.equal(signals.any([AbortSignal.abort('早停')]).reason,'早停');
  // 搬走内存：内容一样，长度按给的来，原来那块不能再用。
  const moved=vm.createContext({AbortController,AbortSignal:signals,structuredClone});
  vm.runInContext('delete ArrayBuffer.prototype.transferToFixedLength;'+code,moved);
  assert.equal(vm.runInContext('const a=new Uint8Array([1,2,3,4]),b=a.buffer.transferToFixedLength(),c=new Uint8Array(b).join();const d=b.transferToFixedLength(2),e=d.transferToFixedLength(5);[c,a.byteLength,b.byteLength,d.byteLength,new Uint8Array(e).join()].join("|")',moved),'1,2,3,4|0|0|0|1,2,0,0,0');
  const kept=()=>{},modern=vm.createContext({AbortController,AbortSignal:{any:kept}});
  vm.runInContext(code,modern);
  assert.equal(modern.AbortSignal.any,kept);
});
