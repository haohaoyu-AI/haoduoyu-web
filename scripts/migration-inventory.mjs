// Operator-only helpers; not registered as HTTP routes. Keep real inventories private.
import assert from 'node:assert/strict';
import {digest, stable} from '../src/security.mjs';
import {consistentRead} from '../src/storage.mjs';

const v6RestoredTables = Object.freeze([
  'accounts', 'users', 'todos', 'todo_templates', 'todo_template_links', 'todo_preferences', 'daily_notes',
  'articles', 'observations', 'daily_metrics', 'api_keys', 'audit', 'idempotency',
]);
const v7RestoredTables = Object.freeze([...v6RestoredTables, 'memo_groups', 'memo_notes']);
const v8RestoredTables = Object.freeze([...v7RestoredTables, 'daily_work_notes']);
const v9RestoredTables = Object.freeze([...v8RestoredTables, 'note_entries', 'work_reminders', 'account_profiles']);
const v10RestoredTables = Object.freeze([...v9RestoredTables, 'unscheduled_todos', 'note_labels', 'note_entry_labels']);
const v11RestoredTables = Object.freeze([...v10RestoredTables, 'note_entry_label_overrides']);
const v12RestoredTables = Object.freeze([...v11RestoredTables, 'note_entry_label_sets']);
const v13RestoredTables = Object.freeze([...v12RestoredTables, 'note_label_archives']);
const v14RestoredTables = Object.freeze([...v13RestoredTables, 'ai_reports']);
const reviewRestoredTables = Object.freeze([...v14RestoredTables,'review_articles','review_snapshots','review_reports','review_playbooks','review_benchmark_accounts','review_benchmark_articles','review_notes','review_account_health']);
const v16RestoredTables = Object.freeze([...reviewRestoredTables,'openai_review_config','openai_review_runs']);
const v17RestoredTables = Object.freeze([...v16RestoredTables,'review_prompt_versions']);
const scoreRestoredTables = Object.freeze([...v17RestoredTables,'daily_scores']);
const v18RestoredTables = Object.freeze([...scoreRestoredTables,'review_article_diagnoses']);
const v19RestoredTables = Object.freeze([...v18RestoredTables,
  'review_archive_items','review_archive_refs','review_archive_snapshots','review_archive_events',
  'review_archive_imports','review_archive_import_pages']);
const v20RestoredTables=Object.freeze([...v19RestoredTables,'diary_titles']);
export const v21RestoredTables=Object.freeze([...v20RestoredTables,'focus_sessions','widget_settings','todo_tags']);
const v22RestoredTables=Object.freeze([...v21RestoredTables,'recordings','recording_segments']);
const v23RestoredTables=Object.freeze([...v22RestoredTables,'recording_lectures']);
export const restoredTables=Object.freeze([...v23RestoredTables,'heart_dialogue']);
export const resetTables = Object.freeze(['sessions', 'login_attempts', 'control']);
const tableSets = new Map([['haoduoyu-matrix-d1-v6', v6RestoredTables], ['haoduoyu-matrix-d1-v7', v7RestoredTables],
  ['haoduoyu-matrix-d1-v8', v8RestoredTables], ['haoduoyu-matrix-d1-v9', v9RestoredTables],
  ['haoduoyu-matrix-d1-v10', v10RestoredTables], ['haoduoyu-matrix-d1-v11', v11RestoredTables],
  ['haoduoyu-matrix-d1-v12', v12RestoredTables], ['haoduoyu-matrix-d1-v13', v13RestoredTables], ['haoduoyu-matrix-d1-v14', v14RestoredTables], ['haoduoyu-matrix-d1-v15', v14RestoredTables], ['haoduoyu-matrix-d1-v16', v16RestoredTables], ['haoduoyu-matrix-d1-v17', v17RestoredTables], ['haoduoyu-matrix-d1-v18', v18RestoredTables], ['haoduoyu-matrix-d1-v19', v19RestoredTables], ['haoduoyu-matrix-d1-v20', v20RestoredTables], ['haoduoyu-matrix-d1-v21', v21RestoredTables], ['haoduoyu-matrix-d1-v22', v22RestoredTables], ['haoduoyu-matrix-d1-v23', v23RestoredTables], ['haoduoyu-matrix-d1-v24',restoredTables]]);
/** Format-scoped restore inventory; live HEAD may expose later tables via restoredTables. */
export function restoredTablesForFormat(format) {
  const tables = tableSets.get(format);
  if (!tables) throw new Error('MIGRATION_INVENTORY_MISMATCH');
  return tables;
}
const checksum = rows => digest(JSON.stringify(rows.map(row => JSON.stringify(stable(row))).sort()));
const fail = () => {throw new Error('MIGRATION_INVENTORY_MISMATCH');};

// Run against the complete source DB under an approved export process.
// Do not construct this inventory from the user-scoped HTTP backup itself.
export async function createSourceInventory(db) {
  return consistentRead(db, async (store, sourceRevision) => {
    const schema = (await db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'matrix_%'").all()).results;
    // Empty optional Android table produces a v22 backup, just as before Android support.
    const hasLectures = schema.some(row => row.name === 'matrix_recording_lectures') &&
      !!await store.get('SELECT recording_id FROM matrix_recording_lectures LIMIT 1');
    const hasHeart = schema.some(row => row.name === 'matrix_heart_dialogue') &&
      !!await store.get('SELECT id FROM matrix_heart_dialogue LIMIT 1');
    const restored = hasHeart ? restoredTables : hasLectures ? v23RestoredTables : schema.some(row => row.name === 'matrix_recordings') && schema.some(row => row.name === 'matrix_recording_segments') ? v22RestoredTables :
      schema.some(row => row.name === 'matrix_focus_sessions') ? v21RestoredTables :
      schema.some(row => row.name === 'matrix_diary_titles') ? v20RestoredTables :
      schema.some(row => row.name === 'matrix_review_archive_items') ? v19RestoredTables :
      schema.some(row => row.name === 'matrix_review_article_diagnoses') ? v18RestoredTables :
      schema.some(row => row.name === 'matrix_daily_scores') ? scoreRestoredTables :
      schema.some(row => row.name === 'matrix_review_prompt_versions') ? v17RestoredTables :
      schema.some(row => row.name === 'matrix_openai_review_runs') ? v16RestoredTables :
      schema.some(row => row.name === 'matrix_review_notes') ? reviewRestoredTables :
      schema.some(row => row.name === 'matrix_ai_reports') ? v14RestoredTables :
      schema.some(row => row.name === 'matrix_note_label_archives') ? v13RestoredTables :
      schema.some(row => row.name === 'matrix_note_entry_label_sets') ? v12RestoredTables :
      schema.some(row => row.name === 'matrix_note_entry_label_overrides') ? v11RestoredTables :
      schema.some(row => row.name === 'matrix_unscheduled_todos') ? v10RestoredTables :
      schema.some(row => row.name === 'matrix_note_entries') ? v9RestoredTables :
      schema.some(row => row.name === 'matrix_daily_work_notes') ? v8RestoredTables :
      schema.some(row => row.name === 'matrix_memo_groups') ? v7RestoredTables : v6RestoredTables;
    const tables = [...restored, ...resetTables];
    // Drive mirrors stay outside business backups. Only populated lectures require v23.
    const exported = schema.map(row => row.name).filter(name =>
      name !== 'matrix_private_one_page' && name !== 'matrix_drive_archive' &&
      (hasHeart || name !== 'matrix_heart_dialogue') && (hasHeart || hasLectures || name !== 'matrix_recording_lectures'));
    // v24 includes the optional Android lecture projection even before Android has created its table.
    const virtualLectures=hasHeart&&!exported.includes('matrix_recording_lectures');
    if(virtualLectures)exported.push('matrix_recording_lectures');
    assert.deepEqual(exported.sort(), tables.map(name => 'matrix_' + name).sort(), 'Unexpected source schema');
    const result = {};
    for (const name of tables) {
      const rows = name==='recording_lectures'&&virtualLectures?[]:(await db.prepare('SELECT * FROM matrix_' + name).all()).results;
      result[name] = {policy: restored.includes(name) ? 'restore' : 'reset',
        count: rows.length, sha256: checksum(rows)};
    }
    return {format: 'haoduoyu-migration-inventory-v1', source_revision: sourceRevision, tables: result};
  });
}

export function verifyBackupInventory(backup, inventory) {
  const restored = tableSets.get(backup?.data?.format), tables = [...(restored || []), ...resetTables];
  if (!restored ||
      backup.sha256 !== digest(JSON.stringify(stable(backup.data))) ||
      inventory?.format !== 'haoduoyu-migration-inventory-v1' ||
      !Number.isSafeInteger(inventory.source_revision) || inventory.source_revision < 0 ||
      inventory.source_revision > Number.MAX_SAFE_INTEGER - 2 ||
      backup.data.source_revision !== inventory.source_revision) fail();
  if (JSON.stringify(Object.keys(backup.data.tables || {}).sort()) !== JSON.stringify([...restored].sort()) ||
      JSON.stringify(Object.keys(inventory.tables || {}).sort()) !== JSON.stringify([...tables].sort())) fail();
  for (const name of tables) {
    const item = inventory.tables[name], policy = restored.includes(name) ? 'restore' : 'reset';
    if (item?.policy !== policy || !Number.isSafeInteger(item.count) || item.count < 0 || !/^[a-f0-9]{64}$/.test(item.sha256)) fail();
    if (policy === 'restore') {
      const rows = backup.data.tables[name];
      if (!Array.isArray(rows) || rows.length !== item.count || checksum(rows) !== item.sha256) fail();
    }
  }
  return {verified: true, restored_tables: restored.length, reset_tables: resetTables.length};
}

export async function verifyRestoredInventory(db, backup, sourceInventory) {
  const result = verifyBackupInventory(backup, sourceInventory);
  const target = await createSourceInventory(db);
  const restored = tableSets.get(backup.data.format);
  for (const name of restored) {
    const actual = target.tables[name], expected = sourceInventory.tables[name];
    if (actual.count !== expected.count) fail();
    // Older backups predate additive columns (e.g. todo notes in v15). Compare
    // their exact original projection; restore already validates the columns.
    if (actual.sha256 !== expected.sha256) {
      const original=backup.data.tables[name];
      if (!original.length) fail();
      const fields=Object.keys(original[0]);
      const rows=(await db.prepare('SELECT * FROM matrix_'+name).all()).results;
      const defaults=name==='todos'?{note:''}:name==='unscheduled_todos'?{note:'',period:null,recurrence:null,due_date:null}:
        name==='todo_templates'?{archived_at:null}:
        name==='review_articles'?{publish_status:null,draft_saved_at:null,alternate_titles_json:null}:{};
      for(const row of rows)for(const field of Object.keys(row).filter(field=>!fields.includes(field))) {
        if(!Object.hasOwn(defaults,field)||row[field]!==defaults[field])fail();
      }
      if (checksum(rows.map(row=>Object.fromEntries(fields.map(field=>[field,row[field]])))) !== expected.sha256) fail();
    }
  }
  for (const name of restoredTables.filter(name => !restored.includes(name))) {
    if (target.tables[name] && target.tables[name].count !== 0) fail();
  }
  if (target.tables.sessions.count !== 0 || target.tables.login_attempts.count !== 0 || target.tables.control.count !== 1) fail();
  const control = await db.prepare('SELECT initialized,revision FROM matrix_control WHERE id=1').first();
  if (control?.initialized !== 1 || !Number.isSafeInteger(control.revision) ||
      control.revision <= sourceInventory.source_revision) fail();
  const fk = await db.prepare('PRAGMA foreign_key_check').all();
  // D1 exposes quick_check, not SQLite's full integrity_check pragma.
  const integrity = await db.prepare('PRAGMA quick_check').all();
  if (fk.results.length || integrity.results.length !== 1 || Object.values(integrity.results[0])[0] !== 'ok') fail();
  return result;
}
