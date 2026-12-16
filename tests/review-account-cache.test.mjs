import test from 'node:test';
import assert from 'node:assert/strict';
import {readContentReviewDataWithRetry} from '../web/review-controller.mjs';

// 2026-12-16：换账号时手册（不分账号、最大的一份）在全站修改号没变时接着用，变了就重读；最后照旧核对同一个修改号。
function site(revisions) {
  const seen = [];
  const read = async path => {
    seen.push(path.split('?')[0]);
    const revision = revisions.shift() ?? revisions.last;
    const name = path.split('?')[0].replace('/review/','');
    const items = name === 'playbooks' ? [{id:'p-new',account:'V字',version:2,published_on:'2026-12-01'}] :
      name === 'articles' ? [{id:'a1',account:'Z极客',title:'合成'}] : [];
    return {items,has_more:false,read_revision:revision};
  };
  return {read, seen};
}
const peer = {items:[{id:'p-old',account:'V字',version:1,published_on:'2026-11-01'}],read_revision:7};

test('same revision: the other account\'s playbooks are reused and not downloaded again', async () => {
  const {read, seen} = site(Object.assign([], {last:7}));
  const data = await readContentReviewDataWithRetry(read,'Z极客',() => true,{playbooks:peer,revisionNow:async () => 7});
  assert.equal(seen.includes('/review/playbooks'), false);
  assert.deepEqual(data.playbooks.map(row => row.id), ['p-old']);
  assert.equal(data.readRevision, 7);
  assert.deepEqual(data.playbooksRead.items.map(row => row.id), ['p-old']);
  assert.equal(Object.keys(data).includes('playbooksRead'), false, 'kept out of the rendered data');
});

test('changed revision: playbooks are read again', async () => {
  const {read, seen} = site(Object.assign([], {last:8}));
  const data = await readContentReviewDataWithRetry(read,'Z极客',() => true,{playbooks:peer,revisionNow:async () => 8});
  assert.equal(seen.filter(path => path === '/review/playbooks').length, 1);
  assert.deepEqual(data.playbooks.map(row => row.id), ['p-new']);
});

test('marker matched but the site changed during the read: everything is read again without reusing', async () => {
  const {read, seen} = site(Object.assign([], {last:9}));
  const data = await readContentReviewDataWithRetry(read,'Z极客',() => true,{playbooks:peer,revisionNow:async () => 7});
  assert.equal(seen.filter(path => path === '/review/playbooks').length, 1);
  assert.equal(seen.filter(path => path === '/review/articles').length, 2);
  assert.deepEqual(data.playbooks.map(row => row.id), ['p-new']);
  assert.equal(data.readRevision, 9);
});

test('an unreadable marker falls back to reading playbooks', async () => {
  const {read, seen} = site(Object.assign([], {last:7}));
  await readContentReviewDataWithRetry(read,'Z极客',() => true,{playbooks:peer,revisionNow:async () => { throw new Error('offline'); }});
  assert.equal(seen.filter(path => path === '/review/playbooks').length, 1);
});
