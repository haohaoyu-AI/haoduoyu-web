import {offlineValue} from './db.mjs';

// 全局搜索先翻手机里存着的：待办、未来待办、常用、碎碎念和旧的逐日记录。
// held 是手机上改过、还没传上去的那几条（包括刚删掉的），网站的旧样子不能盖住它们。
const SOURCES = {'todo:': 'todo', 'unscheduled_todo:': 'future', 'template:': 'template', 'note-entry:': 'note',
  'legacy-life:': 'legacyLife', 'legacy-work:': 'legacyWork'};
const IDEA = '想法池';
const usable = entity => entity.dirty || !entity.remote_missing && !entity.window_exclusion;
function searchRow(entity, value, prefix) {
  const kind = SOURCES[prefix], id = entity.entity_id.slice(prefix.length);
  const source = kind === 'note' ? value.category : kind;
  if (!['life', 'work'].includes(source) && kind === 'note') return null;
  if (['todo', 'note'].includes(kind) && !/^\d{4}-\d{2}-\d{2}$/.test(value.date || '')) return null;
  const labels = [value.label, entity.label_evidence?.label, ...(Array.isArray(value.labels) ? value.labels : [])];
  return {source, id, text: value.text, date: kind.startsWith('legacy') ? id : value.date || '', created_at: value.created_at || '',
    ...(value.note ? {note: value.note} : {}), ...(['todo', 'future'].includes(kind) ? {completed: Boolean(value.completed)} : {}),
    ...(value.category || kind.startsWith('legacy') ? {category: value.category || kind.slice(6).toLowerCase()} : {}),
    ...(kind === 'note' && labels.includes(IDEA) ? {idea: true} : {})};
}
export function searchRows(entities) {
  const rows = [], held = new Set();
  for (const entity of entities) {
    const prefix = Object.keys(SOURCES).find(name => entity.entity_id?.startsWith(name)), value = prefix && offlineValue(entity);
    if (!value) continue;
    const row = searchRow(entity, value, prefix);
    if (!row) continue;
    // 碎碎念可能刚在手机上从生活改成工作（或反过来），网站那边还是旧的分类。
    if (entity.dirty) for (const source of ['life', 'work'].includes(row.source) ? ['life', 'work'] : [row.source]) held.add(source + ':' + row.id);
    if (!usable(entity) || value.deleted || value.deleted_at || value.archived_at || typeof row.text !== 'string' || !row.text) continue;
    rows.push(row);
  }
  return {rows, held};
}
