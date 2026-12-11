// Archived workers run against today's installation. Only the new recording reader and its
// two type packages can be absent from their lockfile; every shared dependency stays pinned.
import assert from 'node:assert/strict';

export function archivedRecordingLock(bytes) {
  const lock=JSON.parse(bytes);
  assert.deepEqual(lock.packages[''].dependencies,{mediabunny:'1.66.7'});
  delete lock.packages[''].dependencies;
  for(const [name,version] of [['mediabunny','1.66.7'],['@types/dom-webcodecs','0.1.13'],['@types/dom-mediacapture-transform','0.1.12']]) {
    assert.equal(lock.packages['node_modules/'+name].version,version);
    delete lock.packages['node_modules/'+name];
  }
  return Buffer.from(JSON.stringify(lock,null,2)+'\n');
}
