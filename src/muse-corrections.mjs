import {reconcileBodies} from './diary-body.mjs';
import {diaryActor} from './muse.mjs';
import {fail,now} from './security.mjs';
import {mutate,storeFor} from './storage.mjs';
import {diaryVersion,visibleDiary} from './muse-week.mjs';
import {touchCatalog} from './diary-catalog.mjs';
import {weekday} from '../shared/drive-archive.mjs';

const key=id=>'muse-index:'+id;
const scope=owner=>'diary-input:'+owner;
const changed=()=>fail(409,'DIARY_CHANGED','原篇已变化，请回读再核对。若已生成 Drive 更正文件，请保留核对');
async function original(store,env,id) {
  const row=await store.get('SELECT id,date,title,fingerprint,body FROM matrix_drive_archive WHERE '+visibleDiary(env)+' AND id=?',id);
  if(!row)throw fail(404,'NOT_FOUND','原篇不可用');
  return row;
}
export async function checkCorrection(db,env,grant,body) {
  const store=storeFor(db);
  const row=await original(store,env,body.source_id);
  if(diaryVersion(row)===body.expected_hash)return;
  const previous=await store.get('SELECT request_hash FROM idempotency WHERE actor=? AND key=?',
    scope(grant.userId),key(body.source_id));
  if(previous?.request_hash!==body.save_id)throw changed();
}

// The correction itself is a separate Drive document. This owner-scoped receipt
// projects its date/title onto the existing entry without touching body or path.
export async function applyCorrection(db,env,grant,body,fileId) {
  await mutate(db,store=>queueCorrection(store,env,grant,body,fileId));
}
export async function queueCorrection(store,env,grant,body,fileId) {
    const {source_id:id,date,title,save_id}=body,actor=scope(grant.userId);
    const row=await original(store,env,id);
    const prior=await store.get('SELECT request_hash FROM idempotency WHERE actor=? AND key=?',actor,key(id));
    if(prior?.request_hash===save_id)return {replayed:true};
    if(diaryVersion(row)!==body.expected_hash)throw changed();
    store.queue('UPDATE matrix_drive_archive SET date=?,weekday=?,title=? WHERE id=? AND fingerprint=?',
      date,weekday(date),title,id,row.fingerprint);
    store.expectChange();
    const receipt=JSON.stringify({date,title,fileId});
    store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)
      ON CONFLICT(actor,key) DO UPDATE SET request_hash=excluded.request_hash,response_json=excluded.response_json,
      created_at=excluded.created_at`,actor,key(id),save_id,receipt,now());
    const changed=[id];
    await reconcileBodies(store,grant.userId,[{...row,date,title}],changed);
    await touchCatalog(store,changed);
    return {actor:diaryActor(grant)};
}

// One lookup per sync batch, including a rebuild after restoring a backup.
export async function applyDiaryIndex(store,owner,items) {
  const keys=items.filter(item=>item.kind==='diary').map(item=>key(item.id));
  if(!owner||!keys.length)return new Map();
  const rows=await store.all('SELECT key,response_json FROM idempotency WHERE actor=? AND key IN (SELECT value FROM json_each(?))',
    scope(owner),JSON.stringify(keys));
  return new Map(rows.map(row=>[row.key.slice('muse-index:'.length),JSON.parse(row.response_json)]));
}
