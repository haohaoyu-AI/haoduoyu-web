import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Tests execute the actual committed bundle. These aliases exist only in VM
// harnesses so older assertions retain access to the same live runtime fields.
export async function frontendSource({initialize = false} = {}) {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(source, /init\(\);\s*$/, 'the production entry must initialize once at the end');
  const fields = ['renderVersion', 'lastFocus', 'searchTimer', 'activePopover',
    'popoverId', 'modalRequestVersion', 'menuFocus', 'entryObserver', 'entryBlocks',
    'articleIndexGeneration', 'sessionEpoch'];
  const aliases = `\nfor (const field of ${JSON.stringify(fields)}) {
    if (Object.prototype.hasOwnProperty.call(globalThis, field)) continue;
    Object.defineProperty(globalThis, field, {
      configurable: true, get() { return runtime[field]; },
      set(value) { runtime[field] = value; }
    });
  }\n`;
  return source.replace(/init\(\);\s*$/, '') + aliases + (initialize ? 'init();\n' : '');
}
// 内容复盘一次读完（GET /review/bundle）在假网站里的样子：照真网站，把原来那一类一页页的假答案从第一页接到最后一页。
// 在 VM 里先跑这一段，假的 apiNetwork 碰到 /review/bundle 就用 globalThis.__bundled(path, 原来的假答案) 回答。
export const reviewBundleFake = `globalThis.__bundled=(path,answer)=>{
  const query=new URL('http://fake'+path).searchParams,resources={};let read_revision;
  for(const name of query.get('resources').split(',')){
    const base='/review/'+name+'?'+(name==='playbooks'?'':'account='+encodeURIComponent(query.get('account'))+'&'),items=[];
    for(let offset=0;;offset+=100){
      const page=answer(base+'offset='+offset);items.push(...page.items);read_revision??=page.read_revision;
      if(!page.has_more)break;
    }
    resources[name]=items;
  }
  return {read_revision:read_revision??0,resources};
};`;
