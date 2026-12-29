// Every save still advances the global concurrency and backup fence. The
// workbench can skip an uninterrupted sequence of *known* unrelated changes.
// A different writer (including older servers) leaves a gap, forcing a refresh.
// One fixed metadata row. No account, document, title or event history.
const id='workbench:page-revision';
export function notePageChange(store,kind) {
  if(!['reading','delivery-pulse','focus'].includes(kind))throw new TypeError('unknown page change');
  // In the same atomic commit, just after the global revision increments.
  // The review page's focus clock has its own independent polling.
  store.queue(`INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at)
    SELECT ?,'workbench','workbench.refresh',?,json_object('revision',revision,
      'workbench',revision-?, 'review',revision-1),? FROM matrix_control WHERE id=1
    ON CONFLICT(id) DO UPDATE SET detail_json=CASE
      WHEN NOT json_valid(detail_json) THEN excluded.detail_json
      WHEN json_extract(detail_json,'$.revision')=json_extract(excluded.detail_json,'$.revision')-1
      THEN json_set(detail_json,'$.revision',json_extract(excluded.detail_json,'$.revision'),
        '$.workbench',CASE WHEN ?=1 THEN json_extract(excluded.detail_json,'$.revision')
          ELSE json_extract(detail_json,'$.workbench') END)
      ELSE excluded.detail_json END`,id,id,kind==='focus'?0:1,new Date().toISOString(),kind==='focus'?1:0);
}
export async function pageRevision(db,scope,revision) {
  if(scope!=='workbench'&&scope!=='review')return {revision};
  const row=await db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind(id).first();
  let marker;
  try {
    const saved=JSON.parse(row?.detail_json??'null');
    if(saved?.revision===revision)marker=saved[scope];
  } catch {}
  return {revision,page_revision:Number.isSafeInteger(marker)&&marker>=0&&marker<=revision?marker:revision};
}
