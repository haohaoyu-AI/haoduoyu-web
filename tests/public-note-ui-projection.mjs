import {projectReconciliation} from './reconciliation-ui-projection.mjs';
import assert from 'node:assert/strict';
import {projectWorkbenchRound3} from './workbench-round3-projection.mjs';
import {projectWorkbenchRound4} from './workbench-round4-projection.mjs';
import {projectWorkbenchFrontend} from './workbench-ui-projection.mjs';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {frontendBundle} from '../scripts/frontend-build.mjs';
const root=new URL('../',import.meta.url);
const manifest=JSON.parse(await readFile(new URL('./public-note-ui-delta.json',import.meta.url),'utf8'));
const hash=value=>createHash('sha256').update(value).digest('hex');
export async function projectPublicNoteFrontend(file,source) {
  const original=source;
  const expected=manifest.files[file];
  // The original public-edit checkpoint precedes the later workbench inverses.
  if(!expected||hash(source)!==expected.after_sha256) {
    source=projectReconciliation(file,source);
    if(file!=='public/app.js')source=await projectWorkbenchFrontend(file,source);
  }
  if(expected) {
    assert.equal(hash(source),expected.after_sha256,'exact accepted memo module bytes / approved public note UI delta: '+file);
    const before=execFileSync('git',['show',manifest.baseline+':'+file],{cwd:root,encoding:'utf8'});
    assert.equal(hash(before),expected.before_sha256,'public edit baseline remains exact: '+file);
    return before;
  }
  if(file==='public/app.js') {
    assert.equal(original,Buffer.from(await frontendBundle(fileURLToPath(root))).toString('utf8'),'public edit bundle matches actual source');
    return execFileSync('git',['show',manifest.baseline+':'+file],{cwd:root,encoding:'utf8',maxBuffer:2*1024*1024});
  }
  return source;
}
export async function projectPublicNoteBackend(file,source) {
  const expected=manifest.backend[file];
  if(!expected)return source;
  // Replay only the reviewed assistant change before checking the historical public actor.
  if(file==='src/public-note-access.mjs'&&hash(source)==='d2889270e569a2b6dfba0e1a11db972ea7588e5b45f9a4587d8db39ab943a192') {
    source=execFileSync('git',['show','247fa7ae0ae1f3759fcf02ef71fd44b5d5935445:'+file],{cwd:root,encoding:'utf8'});
    assert.equal(hash(source),'70bddf4960df9010e033c0d1c6b4e3786b4e599bfd3811b86c21728530c9ac6b');
  }
  source=projectWorkbenchRound4(file,source);
  if(hash(source)!==expected.after_sha256)source=projectWorkbenchRound3(file,source);
  assert.equal(hash(source),expected.after_sha256,'exact approved public note backend delta: '+file);
  if(expected.before_sha256===null)return '';
  const before=execFileSync('git',['show',manifest.baseline+':'+file],{cwd:root,encoding:'utf8'});
  assert.equal(hash(before),expected.before_sha256);
  return before;
}
