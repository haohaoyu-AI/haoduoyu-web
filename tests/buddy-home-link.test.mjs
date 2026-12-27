import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

test('同一位助手换修订，先中断迟到的读取，另一位不受影响，再恢复原修订也重新查',async t=>{
  const calls=[],arrived=Array.from({length:4},()=>Promise.withResolvers());
  globalThis.__homeNetwork=async(path,options)=>{
    const wait=Promise.withResolvers();
    calls.push({path,options,wait});
    arrived[calls.length-1].resolve();
    return wait.promise;
  };
  const hook=registerHooks({resolve(specifier,ctx,next){
    if(specifier!=='./core/api.mjs'||!ctx.parentURL?.endsWith('buddy-home-link.mjs'))return next(specifier,ctx);
    const source='export const apiNetwork=globalThis.__homeNetwork';
    return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
  }});
  t.after(()=>{hook.deregister();delete globalThis.__homeNetwork;});
  const {readBuddyHome,clearBuddyHome}=await import('../web/buddy-home-link.mjs');
  t.after(clearBuddyHome);
  const start=(who,rev)=>readBuddyHome({who,grant:'demo',version:'a'.repeat(64),revision:rev.repeat(64)});
  const first=start('aya','b');
  await arrived[0].promise;
  const other=start('erha','b');
  await arrived[1].promise;
  assert.equal(await start('aya','b'),null);
  const next=start('aya','c');
  assert.equal(calls[0].options.signal.aborted,true);
  assert.equal(calls[1].options.signal.aborted,false);
  await arrived[2].promise;
  assert.equal(calls[2].options.body.revision,'c'.repeat(64));
  const again=start('aya','b');
  assert.equal(calls[2].options.signal.aborted,true);
  await arrived[3].promise;
  assert.equal(calls[3].options.body.revision,'b'.repeat(64));
  assert.notEqual(calls[3].options.body.id,calls[0].options.body.id);
  const stopped=p=>assert.rejects(p,{name:'AbortError'});
  const done=Promise.all([first,next,other,again].map(stopped));
  clearBuddyHome();
  for(const call of calls)call.wait.resolve({id:call.options.body.id,pending:true});
  await done;
});
