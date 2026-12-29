import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {classify,plan,selectTests,shard} from '../scripts/ci-scope.mjs';

const all=readdirSync('tests').filter(f=>f.endsWith('.test.mjs')).sort().map(f=>'tests/'+f);
const sections=['reading/ui/reader.mjs','web/pages/todos.mjs','web/notes-cards.mjs','web/diary-book.mjs',
  'web/review-controller.mjs','web/pages/ai-reports.mjs','web/recording-copy.mjs'];
const sameAfter=(a,b)=>(file,normalize)=>normalize(a)===normalize(b);

test('Only copy and styling use the small suite; functional changes include their related tests',()=>{
  const page=['web/pages/todos.mjs','public/app.js','.ci/public-assets.json'];
  const label=classify(page,sameAfter('<button>完成</button>','<button>已完成</button>'));
  assert.equal(label.tier,'quick');
  assert.ok(selectTests(all,label).includes('tests/daily-todos-ui.test.mjs'));
  assert.equal(classify(page,sameAfter('button.textContent="保存"','button.textContent="确定"')).tier,'quick');
  assert.equal(classify(page,sameAfter('button.textContent="保存"','button.textContent=compute()')).tier,'module');
  assert.equal(classify(['public/style.css','README.md']).tier,'quick');
  const combined=classify([...page,'web/notes-cards.mjs','tests/todo-count.test.mjs']);
  assert.equal(combined.tier,'module');
  const files=selectTests(all,combined);
  for(const file of ['todo-count','daily-todos','notes-cards','note-workspace','auto-sync','mcp-life-assistant'])
    assert.ok(files.includes('tests/'+file+'.test.mjs'),file);
  assert.equal(classify([...page,'web/notes-cards.mjs','web/diary-book.mjs']).tier,'full');
});

test('Shared, sensitive, ambiguous and unpaired generated changes always run every test',()=>{
  for(const file of ['src/site-login.mjs','src/mcp.mjs','src/backup.mjs','src/storage.mjs','src/worker.mjs','src/security.mjs',
    'drizzle/0001.sql','reading/server/schema.sql','reading/server/drive.mjs','web/pages/login.mjs','web/diary-session.mjs',
    'web/core/router.mjs','web/core/todo-plan-store.mjs','web/recording-import.mjs','reading/package.json','package-lock.json','public/sw.js','public/index.html',
    'public/app.js','reading/site-assets.json','tests/notes-login-closed.test.mjs','.github/workflows/ci.yml','scripts/ci-scope.mjs','new-feature.mjs']){
    assert.equal(classify(['docs/change.md',file]).tier,'full',file);
  }
  for(const [event,base] of [['pull_request',''],['push','0'.repeat(40)],['other','']])
    assert.equal(plan(event,base,'0'.repeat(40)).tier,'full');
  assert.equal(classify([]).tier,'full');
  const hex='a'.repeat(64);
  assert.equal(classify(['public/index.html'],sameAfter('<script>'+hex+'</script>','<script>'+'b'.repeat(64)+'</script>')).tier,'full');
  const shell='/* HAODUOYU_SHELL_START */ {} /* HAODUOYU_SHELL_END */';
  assert.equal(classify(['public/sw.js'],sameAfter(shell,shell+';init()')).tier,'full');
  for(const event of ['schedule','workflow_dispatch']){
    const serial=plan(event);
    assert.equal(serial.tier,'serial');
    assert.deepEqual(selectTests(all,serial),all);
    assert.equal(serial.reader,true);
  }
});

test('Every selected file runs exactly once across jobs, including any new root test in full mode',()=>{
  const cases=[classify(['docs/note.md']),...sections.map(file=>classify([file])),classify(['src/backup.mjs'])];
  const inventory=[...all,'tests/new-area.test.mjs'];
  assert.deepEqual(selectTests(inventory,cases.at(-1)),inventory);
  for(const p of cases){
    const files=selectTests(inventory,p);
    assert.ok(files.includes('tests/ci-scope.test.mjs'));
    const batches=Array.from({length:p.count},(_,i)=>shard(files,i+1,p.count));
    assert.ok(batches.every(b=>b.length>0));
    assert.deepEqual(batches.flat().sort(),[...files].sort());
  }
  for(const p of cases.slice(1,-1))assert.equal(p.tier,'module');
  assert.throws(()=>shard(all,0,3));
  assert.throws(()=>shard(all,4,3));
});

test('Replay actual reader packaging, a reader feature and a backup change',()=>{
  const stamp=plan('push','83cd76644a73c14c55d95296372cadba86daa0f6','da4958a950160d2f2a410fc2168921fc8433d832');
  assert.equal(stamp.tier,'quick');
  assert.equal(plan('pull_request','541620b2db5f347e6ff078568dc5d0683cd9611d','2fbe45766fdc726bd7822e33c7499804fcace9f7').tier,'full');
  const feature=plan('pull_request','0b7602cc09c88828f66196c65667dca374110ec9','179ddf50a3ef4d46f8d2a6de5f2ffb9a54917bba');
  assert.deepEqual(feature.groups,['reading']);
  assert.equal(feature.reader,true);
  assert.ok(selectTests(all,feature).includes('tests/reading-material.test.mjs'));
  assert.equal(plan('push','5a895afb2e73176f5de65dcc0da66fa9fb5927a5','066dc37bfc9ec60eb2574a18d73577c78ac875fb').tier,'full');
});

test('Scheduled sweep is isolated from pushes; release, touch, build and scan checks remain mandatory',()=>{
  const ci=readFileSync('.github/workflows/ci.yml','utf8');
  assert.match(ci,/cron: '17 18 \* \* \*'/);
  assert.ok(ci.includes('github.event_name }}-'));
  assert.ok(ci.includes('github.event.pull_request.base.sha || github.event.before'));
  assert.ok(ci.includes('fromJSON(needs.scope.outputs.parts)'));
  assert.match(ci,/run: npm test\n +if: .*tier == 'serial'/);
  assert.match(ci,/run: node scripts\/ci-scope.mjs run .*\n +if: .*tier != 'serial'/);
  for(const step of ['secret-scan:','pwa-held-press:','npm run check:artifacts','npm run check:previews','npm run check:web','node site-pack.mjs --check'])
    assert.ok(ci.includes(step),step);
  assert.doesNotMatch(ci,/continue-on-error: true|contents: write/);
});
