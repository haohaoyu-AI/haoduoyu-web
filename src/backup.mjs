import {createHash} from 'node:crypto';
import {validateBodyBackup} from './diary-body.mjs';
import {validateHeartBackup} from './heart-dialogue.mjs';
import {diaryTitleText} from './diary-titles.mjs';
import { digest,fail } from '../shared/auth.mjs';
import { consistentRead,ensureControl,statement } from './storage.mjs';
import { stable } from './security.mjs';
import {ARTICLE_PIPELINE_FIELDS,LEGACY_ARTICLE_PIPELINE_DEFAULTS,validateArticlePipelineFields} from './article-pipeline-fields.mjs';
import {normalizeAccountProfile} from './account-profiles.mjs';
import {NOTE_ENTRY_LIMITS,noteEntryId,noteEntryCategory,noteLabel} from './note-entry-validation.mjs';
import {WORK_REMINDER_LIMITS,workReminderId,workReminderSourceKey,workReminderSummary} from './work-reminders.mjs';
import {snapshotDate} from './business-snapshot.mjs';
import {reportText} from './ai-reports.mjs';
import {RECURRENCES} from '../shared/todo-period.mjs';
import {ensureFocusSchema} from './focus-schema.mjs';
import {ensureRecordingSchema} from './recording-schema.mjs';
import {scopedRecordingReceipts} from './recording-links.mjs';

// Explicit columns/order prevent a supplied backup from injecting identifiers.
// Sessions and throttle windows are intentionally not restored: restored users
// must log in again, and no old session capability is resurrected.
const v5Columns={
  accounts:['id','platform','name','active','created_at'],
  users:['id','username','password_hash','created_at'],
  todos:['user_id','id','date','text','completed','version','created_at','updated_at','deleted_at'],
  todo_templates:['user_id','id','text','version','created_at','updated_at','deleted_at'],
  todo_template_links:['user_id','todo_id','template_id','created_with_todo'],
  todo_preferences:['user_id','completed_mode','version','updated_at'],
  daily_notes:['user_id','date','text','version','change_seq','created_at','updated_at','deleted_at'],
  articles:['id','account_id','title','url','platform_article_id','published_at','started_at','production_mode','summary','notes','version','created_at','updated_at'],
  observations:['id','article_id','as_of','collected_at','kind','metrics_json','source','note','created_at'],
  daily_metrics:['id','account_id','article_id','date','metrics_json','source','updated_at'],
  api_keys:['id','name','token_hash','account_ids_json','permissions_json','created_at','revoked_at','last_used_at'],
  audit:['id','actor','action','entity_id','detail_json','created_at'],
  idempotency:['actor','key','request_hash','response_json','status','created_at'],
};
const v6Columns={...v5Columns,articles:[...v5Columns.articles,...ARTICLE_PIPELINE_FIELDS]};
const memoColumns={
  memo_groups:['user_id','id','title','position','version','change_seq','created_at','updated_at','deleted_at'],
  memo_notes:['user_id','id','group_id','title','body','position','version','change_seq','created_at','updated_at','deleted_at'],
};
const v7Columns={...v6Columns,...memoColumns};
const v8Columns={...v7Columns,daily_work_notes:v5Columns.daily_notes};
const workbenchColumns={
  note_entries:['user_id','id','category','date','text','version','change_seq','created_at','updated_at','deleted_at'],
  work_reminders:['user_id','id','date','source_key','summary','version','change_seq','created_at','updated_at','deleted_at'],
  account_profiles:['account_id','profile_url','platform_identity','created_at','updated_at'],
};
const v9Columns={...v8Columns,...workbenchColumns};
const v10Columns={...v9Columns,
  unscheduled_todos:['user_id','id','text','completed','version','created_at','updated_at','deleted_at'],
  note_labels:['user_id','name','created_at'],
  note_entry_labels:['user_id','entry_id','label'],
};
const v11Columns={...v10Columns,note_entry_label_overrides:['user_id','entry_id','labels_json']};
const v12Columns={...v11Columns,note_entry_label_sets:['user_id','entry_id','labels_json']};
const v13Columns={...v12Columns,note_label_archives:['user_id','name','archived_at']};
const v14Columns={...v13Columns,ai_reports:['user_id','id','author','content','created_at']};
const v15Columns={...v14Columns,todos:[...v14Columns.todos,'note'],todo_templates:[...v14Columns.todo_templates,'archived_at']};
const reviewColumns={
  "review_articles": [
    "user_id",
    "id",
    "account",
    "platform",
    "platform_article_id",
    "title",
    "url",
    "published_at",
    "topic_category",
    "title_pattern",
    "sample_title",
    "sample_url",
    "reference_article_id",
    "image_count",
    "source_chat",
    "created_at",
    "updated_at",
    "playbook_version_used",
    "applied_rule_ids_json"
  ],
  "review_snapshots": [
    "user_id",
    "id",
    "article_id",
    "snapshot_date",
    "age_hours",
    "source",
    "impressions",
    "fan_impressions",
    "reads",
    "fan_reads",
    "ctr",
    "completion_rate",
    "avg_read_seconds",
    "likes",
    "comments",
    "reposts",
    "shares",
    "favorites",
    "revenue",
    "traffic_sources_json",
    "completion_curve_json",
    "audience_json"
  ],
  "review_reports": [
    "user_id",
    "id",
    "account",
    "period_type",
    "period_start",
    "period_end",
    "verdicts_json",
    "findings_json",
    "summary_md",
    "metrics_json",
    "playbook_version",
    "created_at"
  ],
  "review_playbooks": [
    "user_id",
    "id",
    "account",
    "version",
    "published_on",
    "content_md",
    "status",
    "rules_json",
    "changelog_md",
    "sent_to_gemini_at",
    "created_at"
  ],
  "review_benchmark_accounts": [
    "user_id",
    "id",
    "account",
    "platform",
    "name",
    "profile_url",
    "fans",
    "is_featured_author",
    "posting_cadence",
    "topic_focus",
    "title_patterns_json",
    "structure_notes_md",
    "created_at",
    "updated_at",
    "deleted_at"
  ],
  "review_benchmark_articles": [
    "user_id",
    "id",
    "benchmark_account_id",
    "title",
    "url",
    "reads",
    "published_at",
    "title_pattern",
    "topic",
    "news_hook",
    "word_count",
    "image_count",
    "collected_on",
    "created_at",
    "updated_at",
    "deleted_at"
  ],
  "review_notes": [
    "user_id",
    "id",
    "account",
    "note_date",
    "kind",
    "title",
    "body_md",
    "tags_json",
    "related_article_ids_json",
    "related_rule_ids_json",
    "decided_by",
    "created_at",
    "updated_at",
    "deleted_at"
  ],
  "review_account_health": [
    "user_id",
    "id",
    "account",
    "platform",
    "observed_on",
    "impressions_per_day",
    "reads_per_day",
    "ctr",
    "since_date",
    "platform_notice_json",
    "judgement",
    "action",
    "resume_on",
    "created_at",
    "updated_at",
    "deleted_at"
  ],
  "openai_review_config": [
    "user_id",
    "account",
    "instructions",
    "version",
    "updated_at"
  ],
  "openai_review_runs": [
    "user_id",
    "id",
    "account",
    "status",
    "mode",
    "requested_mode",
    "beijing_date",
    "created_at",
    "completed_at",
    "released_at",
    "model",
    "instruction_version",
    "instructions",
    "baseline_run_id",
    "source_revision",
    "source_manifest_json",
    "source_data_json",
    "input_json",
    "report_markdown",
    "summary_json",
    "error_code",
    "error_message",
    "provider_response_id",
    "provider_calls"
  ]
};
const v16Columns={...v15Columns,...reviewColumns};
const promptColumns={review_prompt_versions:['user_id','id','prompt_key','scope','version','status','title','content_md','changelog_md','created_at','updated_at']};
const v17Columns={...v16Columns,...promptColumns};
const scoreColumns={daily_scores:['user_id','date','score','version','created_at','updated_at']};
const diagnosisColumns={review_article_diagnoses:['user_id','article_id','account','prompt_key','prompt_version','prompt_hash','result_text','input_json','created_at','beijing_date']};
const v18Columns={...v17Columns,...scoreColumns,...diagnosisColumns,unscheduled_todos:[...v10Columns.unscheduled_todos,'note']};
const missingReviewDraftFields={publish_status:null,draft_saved_at:null,alternate_titles_json:null};
const missingTodoScheduleFields={period:null,recurrence:null,due_date:null};
const archiveColumns={
  review_archive_items:['user_id','id','kind','production_status','publication_status','association_status','payload_json','verified_json','legacy_id','merged_into','version','created_at','updated_at'],
  review_archive_refs:['user_id','id','item_id','kind','platform_id','role','payload_json','created_at','updated_at'],
  review_archive_snapshots:['user_id','id','item_id','observed_at','source','source_key','metrics_json','created_at'],
  review_archive_events:['user_id','id','entity_type','entity_id','version','action','details_json','created_at'],
  review_archive_imports:['user_id','id','kind','source','source_key','scope_json','started_at','completed_at'],
  review_archive_import_pages:['user_id','run_id','page','request_hash','result_json','committed_at'],
};
const archiveBackupFormat='haoduoyu-matrix-d1-v19';
const v19Columns={...v18Columns,
  review_articles:[...v18Columns.review_articles,...Object.keys(missingReviewDraftFields)],
  unscheduled_todos:[...v18Columns.unscheduled_todos,...Object.keys(missingTodoScheduleFields)],
  ...archiveColumns};
const diaryBackupFormat='haoduoyu-matrix-d1-v20';
const v20Columns={...v19Columns,diary_titles:['user_id','date','title','version','created_at','updated_at']};
// v21（迁移 0032）：专注记录、挂件标签设置、待办标签。
const focusBackupFormat='haoduoyu-matrix-d1-v21';
const focusColumns={
  focus_sessions:['user_id','id','status','label','todo_id','todo_text','planned_seconds','segments_json','started_at','ended_at','device','version','created_at','updated_at','deleted_at'],
  widget_settings:['user_id','tags_json','version','updated_at'],
  todo_tags:['user_id','todo_id','tag','updated_at'],
};
const v21Columns={...v20Columns,...focusColumns};
// v22（迁移 0033）：录音目录和分段。音频字节在另一份库里，不进这份备份。
const recordingBackupFormat='haoduoyu-matrix-d1-v22';
const recordingColumns={
  recordings:['id','user_id','mode','source','title','started_at','duration_ms','business_day','day_basis','status','error','attempts','transcript','organized','note_entry_id','audio_store','audio_type','audio_bytes','drive_state','drive_path','version','created_at','updated_at','deleted_at'],
  recording_segments:['recording_id','seq','start_ms','duration_ms','audio_key','bytes','status','transcript','model','attempts','error','updated_at'],
};
const v22Columns={...v21Columns,...recordingColumns};
const lectureBackupFormat='haoduoyu-matrix-d1-v23';
const columns={...v22Columns,recording_lectures:['recording_id','final_count']};
const privateTables=new Set(['diary_titles','todos','todo_templates','todo_template_links','todo_preferences','daily_notes','daily_work_notes','memo_groups','memo_notes',
  'note_entries','work_reminders','unscheduled_todos','note_labels','note_entry_labels','note_entry_label_overrides','note_entry_label_sets','note_label_archives','ai_reports','recordings',...Object.keys(focusColumns),...Object.keys(reviewColumns),...Object.keys(promptColumns),...Object.keys(scoreColumns),...Object.keys(diagnosisColumns),...Object.keys(archiveColumns)]);
// 分段没有 user_id，不能放进 privateTables，否则会按不存在的列去圈定。表名仍要带 matrix_ 前缀。
const backupTable=name=>name==='recording_segments'||name==='recording_lectures'||privateTables.has(name)||name==='account_profiles'?'matrix_'+name:name;
const v4Columns=Object.fromEntries(Object.entries(v5Columns).filter(([name])=>name!=='daily_notes'));
const legacyColumns=Object.fromEntries(Object.entries(v5Columns).filter(([name])=>!privateTables.has(name)));
const v3Columns=Object.fromEntries(Object.entries(v4Columns).filter(([name])=>name!=='todo_preferences')
  .map(([name,fields])=>[name,name==='todos'?fields.filter(field=>field!=='deleted_at'):
    name==='todo_template_links'?fields.filter(field=>field!=='created_with_todo'):fields]));
const v2Columns=Object.fromEntries(Object.entries(v3Columns).filter(([name])=>!['todo_templates','todo_template_links'].includes(name)));
const versionColumns=new Map([
  ['haoduoyu-matrix-d1-v1',legacyColumns],['haoduoyu-matrix-d1-v2',v2Columns],
  ['haoduoyu-matrix-d1-v3',v3Columns],['haoduoyu-matrix-d1-v4',v4Columns],
  ['haoduoyu-matrix-d1-v5',v5Columns],['haoduoyu-matrix-d1-v6',v6Columns],['haoduoyu-matrix-d1-v7',v7Columns],['haoduoyu-matrix-d1-v8',v8Columns],
  ['haoduoyu-matrix-d1-v9',v9Columns],['haoduoyu-matrix-d1-v10',v10Columns],['haoduoyu-matrix-d1-v11',v11Columns],['haoduoyu-matrix-d1-v12',v12Columns],['haoduoyu-matrix-d1-v13',v13Columns],['haoduoyu-matrix-d1-v14',v14Columns],['haoduoyu-matrix-d1-v15',v15Columns],['haoduoyu-matrix-d1-v16',v16Columns],['haoduoyu-matrix-d1-v17',v17Columns],['haoduoyu-matrix-d1-v18',v18Columns],[archiveBackupFormat,v19Columns],[diaryBackupFormat,v20Columns],[focusBackupFormat,v21Columns],[recordingBackupFormat,v22Columns],[lectureBackupFormat,columns],
]);
function validateMemos(tables,sourceRevision) {
  const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  const users=new Set(tables.users.map(row=>row.id)),groups=new Set(),notes=new Set(),counts=new Map();
  const validText=value=>typeof value==='string'&&value.isWellFormed()&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
  const timestamp=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
  for(const name of Object.keys(memoColumns))for(const row of tables[name]) {
    const key=JSON.stringify([row.user_id,row.id]),seen=name==='memo_groups'?groups:notes;
    const countKey=name+':'+row.user_id,count=(counts.get(countKey)||0)+1;counts.set(countKey,count);
    if(!uuid.test(row.user_id)||!uuid.test(row.id)||!users.has(row.user_id)||seen.has(key)||
      !validText(row.title)||!row.title.trim()||[...row.title].length>120||/[\r\n\t]/.test(row.title)||
      !Number.isSafeInteger(row.position)||row.position<0||row.position>1000000||
      !Number.isSafeInteger(row.version)||row.version<1||!Number.isSafeInteger(row.change_seq)||row.change_seq<1||row.change_seq>sourceRevision||
      !timestamp(row.created_at)||!timestamp(row.updated_at)||row.deleted_at!==null&&!timestamp(row.deleted_at)||
      count>(name==='memo_groups'?32:200))throw fail(400,'INVALID_BACKUP','备忘录字段或归属无效');
    if(name==='memo_notes'&&(!uuid.test(row.group_id)||!groups.has(JSON.stringify([row.user_id,row.group_id]))||
      !validText(row.body)||Buffer.byteLength(row.body,'utf8')>65536))throw fail(400,'INVALID_BACKUP','备忘录笔记或分组归属无效');
    seen.add(key);
  }
}
function validateWorkbench(tables,sourceRevision) {
  const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  const users=new Set(tables.users.map(row=>row.id)),accounts=new Map(tables.accounts.map(row=>[row.id,row]));
  const timestamp=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
  const validText=value=>typeof value==='string'&&value.isWellFormed()&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
  const validTime=row=>timestamp(row.created_at)&&timestamp(row.updated_at)&&row.created_at<=row.updated_at&&
    (row.deleted_at===null||timestamp(row.deleted_at)&&row.deleted_at>=row.created_at&&row.deleted_at<=row.updated_at);
  const invalid=()=>{throw fail(400,'INVALID_BACKUP','工作台记录字段、归属或主页链接无效');};
  for(const name of ['note_entries','work_reminders']) {
    const seen=new Set(),sources=new Set(),counts=new Map();
    for(const row of tables[name]) {
      const key=JSON.stringify([row.user_id,row.id]);
      if(!uuid.test(row.user_id)||!users.has(row.user_id)||seen.has(key)||
        !Number.isSafeInteger(row.version)||row.version<1||!Number.isSafeInteger(row.change_seq)||
        row.change_seq<1||row.change_seq>sourceRevision||!validTime(row))invalid();
      try {
        if((name==='note_entries'?noteEntryId:workReminderId)(row.id)!==row.id)invalid();
        snapshotDate(row.date);
        if(name==='note_entries') {
          noteEntryCategory(row.category);
          if(!validText(row.text)||Buffer.byteLength(row.text,'utf8')>NOTE_ENTRY_LIMITS.text)invalid();
        } else {
          workReminderSourceKey(row.source_key);workReminderSummary(row.summary);
          const source=JSON.stringify([row.user_id,row.date,row.source_key]);
          if(sources.has(source))invalid();sources.add(source);
        }
      } catch {invalid();}
      seen.add(key);
      if(row.deleted_at===null) {
        const day=JSON.stringify([row.user_id,row.date,...(name==='note_entries'?[row.category]:[])]);
        const count=(counts.get(day)||0)+1;counts.set(day,count);
        if(count>(name==='note_entries'?NOTE_ENTRY_LIMITS.per_day:WORK_REMINDER_LIMITS.per_day))invalid();
      }
    }
  }
  const ids=new Set(),urls=new Set(),identities=new Set();
  for(const row of tables.account_profiles) {
    const account=accounts.get(row.account_id);
    if(typeof row.account_id!=='string'||!row.account_id||row.account_id.length>100||!account||ids.has(row.account_id)||
      urls.has(row.profile_url)||identities.has(row.platform_identity)||!timestamp(row.created_at)||!timestamp(row.updated_at)||
      row.created_at>row.updated_at)invalid();
    try {
      const profile=normalizeAccountProfile(row.profile_url,account.platform);
      if(profile.profile_url!==row.profile_url||profile.platform_identity!==row.platform_identity)invalid();
    } catch {invalid();}
    ids.add(row.account_id);urls.add(row.profile_url);identities.add(row.platform_identity);
  }
}
function validateNewWorkbench(tables) {
  const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  const stamp=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&
    Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
  const users=new Set(tables.users.map(row=>row.id));
  const invalid=()=>{throw fail(400,'INVALID_BACKUP','未定日期待办或碎碎念标签无效');};
  const todos=new Set();
  for(const row of tables.unscheduled_todos) {
    const key=JSON.stringify([row.user_id,row.id]);
    if(!uuid.test(row.user_id)||!uuid.test(row.id)||!users.has(row.user_id)||todos.has(key)||
      typeof row.text!=='string'||!row.text.isWellFormed()||!row.text.trim()||row.text!==row.text.trim()||row.text.length>500||
      ![0,1].includes(row.completed)||!Number.isSafeInteger(row.version)||row.version<1||
      !stamp(row.created_at)||!stamp(row.updated_at)||row.updated_at<row.created_at||
      row.deleted_at!==null&&(!stamp(row.deleted_at)||row.deleted_at<row.created_at||row.deleted_at>row.updated_at))invalid();
    todos.add(key);
  }
  const names=new Set(),counts=new Map(),links=new Set(),entries=new Map(tables.note_entries.map(row=>[JSON.stringify([row.user_id,row.id]),row]));
  for(const row of tables.note_labels) {
    const key=JSON.stringify([row.user_id,row.name]),count=(counts.get(row.user_id)||0)+1;
    if(!users.has(row.user_id)||!uuid.test(row.user_id)||typeof row.name!=='string'||!row.name.isWellFormed()||
      row.name!==row.name.trim().normalize('NFC')||![...row.name].length||[...row.name].length>32||
      /[\u0000-\u001f\u007f]/.test(row.name)||['生活','工作'].includes(row.name)||!stamp(row.created_at)||names.has(key)||count>200)invalid();
    names.add(key);counts.set(row.user_id,count);
  }
  for(const row of tables.note_entry_labels) {
    const key=JSON.stringify([row.user_id,row.entry_id]),entry=entries.get(key);
    if(!entry||entry.category!=='life'||links.has(key)||!names.has(JSON.stringify([row.user_id,row.label])))invalid();
    links.add(key);
  }
  const overrides=new Set();
  for(const row of tables.note_entry_label_overrides) {
    const key=JSON.stringify([row.user_id,row.entry_id]),entry=entries.get(key);
    if(!entry||entry.category!=='life'||overrides.has(key)||typeof row.labels_json!=='string')invalid();
    let values;try { values=JSON.parse(row.labels_json); if(!Array.isArray(values)||values.length>200||new Set(values).size!==values.length||values.some(value=>noteLabel(value)!==value||!names.has(JSON.stringify([row.user_id,value]))))invalid(); } catch {invalid();}
    overrides.add(key);
  }
  const archives=new Set();
  for(const row of tables.note_label_archives) {
    const key=JSON.stringify([row.user_id,row.name]);
    try {
      if(!uuid.test(row.user_id)||!users.has(row.user_id)||archives.has(key)||
        noteLabel(row.name,true)!==row.name||!stamp(row.archived_at)||
        !['\u751f\u6d3b','\u5de5\u4f5c'].includes(row.name)&&!names.has(key))invalid();
    } catch {invalid();}
    archives.add(key);
  }
  const sets=new Set();
  for(const row of tables.note_entry_label_sets) {
    const key=JSON.stringify([row.user_id,row.entry_id]);
    if(!entries.has(key)||sets.has(key)||typeof row.labels_json!=='string')invalid();
    try {
      const values=JSON.parse(row.labels_json);
      if(!Array.isArray(values)||values.length>202||new Set(values).size!==values.length||values.some(value=>{
        if(['生活','工作'].includes(value))return false;
        return noteLabel(value)!==value||!names.has(JSON.stringify([row.user_id,value]));
      }))invalid();
    } catch {invalid();}
    sets.add(key);
  }
}
function validateReviewPrompts(tables) {
  const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  const users=new Set(tables.users.map(row=>row.id)),ids=new Set(),versions=new Set(),active=new Set();
  const text=(value,max,required=false)=>typeof value==='string'&&value.isWellFormed()&&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)&&Buffer.byteLength(value,'utf8')<=max&&(!required||!!value.trim());
  const stamp=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
  for(const row of tables.review_prompt_versions) {
    const id=JSON.stringify([row.user_id,row.id]),key=JSON.stringify([row.user_id,row.prompt_key,row.scope]);
    const version=JSON.stringify([row.user_id,row.prompt_key,row.scope,row.version]);
    if(!uuid.test(row.user_id)||!uuid.test(row.id)||!users.has(row.user_id)||ids.has(id)||versions.has(version)||
      typeof row.prompt_key!=='string'||row.prompt_key.length>64||!/^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/.test(row.prompt_key)||
      !['global','toutiao','vzi','yujian','wechat'].includes(row.scope)||!Number.isSafeInteger(row.version)||row.version<1||
      !['draft','active','archived'].includes(row.status)||row.status==='active'&&active.has(key)||
      !text(row.title,500,true)||!text(row.content_md,131072,true)||!text(row.changelog_md,131072)||
      !stamp(row.created_at)||!stamp(row.updated_at)||row.updated_at<row.created_at)
      throw fail(400,'INVALID_BACKUP','复盘提示词版本字段、归属或唯一性无效');
    ids.add(id);versions.add(version);if(row.status==='active')active.add(key);
  }
}
function validateArticleDiagnoses(tables) {
  const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  const users=new Set(tables.users.map(row=>row.id)), seen=new Set();
  const stamp=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
  const text=value=>typeof value==='string'&&value.length>0&&value.length<=8000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
  for(const row of tables.review_article_diagnoses||[]) {
    const key=JSON.stringify([row.user_id,row.article_id]);
    if(!uuid.test(row.user_id)||!uuid.test(row.article_id)||!users.has(row.user_id)||seen.has(key)||
      !text(row.account)||row.prompt_key!=='article_diagnosis'||!Number.isSafeInteger(row.prompt_version)||row.prompt_version<0||
      !/^[a-f0-9]{64}$/.test(row.prompt_hash)||!text(row.result_text)||!text(row.input_json)||!stamp(row.created_at)||
      typeof row.beijing_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(row.beijing_date))
      throw fail(400,'INVALID_BACKUP','文章诊断记录无效');
    seen.add(key);
  }
}
function validateDailyScores(tables) {
  const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  const users=new Set(tables.users.map(row=>row.id)), seen=new Set();
  const stamp=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
  for(const row of tables.daily_scores||[]) {
    const key=JSON.stringify([row.user_id,row.date]);
    if(!uuid.test(row.user_id)||!users.has(row.user_id)||seen.has(key)||
      typeof row.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||row.date!==new Date(row.date+'T00:00:00.000Z').toISOString().slice(0,10)||
      !Number.isSafeInteger(row.score)||row.score<1||row.score>10||
      !Number.isSafeInteger(row.version)||row.version<1||
      !stamp(row.created_at)||!stamp(row.updated_at)||row.updated_at<row.created_at)
      throw fail(400,'INVALID_BACKUP','每日打分记录无效');
    seen.add(key);
  }
}
function validateFocus(tables) {
  const users=new Set(tables.users.map(row=>row.id)),stamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
  const text=(value,max)=>value===null||typeof value==='string'&&value.length>=1&&[...value].length<=max&&value.isWellFormed();
  const list=(value,check)=>{try{const parsed=JSON.parse(value);return Array.isArray(parsed)&&parsed.every(check);}catch{return false;}};
  const keys=new Set(),add=key=>{if(keys.has(key))throw Error();keys.add(key);};
  try {
    for(const row of tables.focus_sessions) {
      add(JSON.stringify(['f',row.user_id,row.id]));
      if(!users.has(row.user_id)||typeof row.id!=='string'||!row.id||!['running','paused','finished'].includes(row.status)||
        !text(row.label,32)||!(row.todo_id===null||typeof row.todo_id==='string'&&row.todo_id)||!text(row.todo_text,500)||!text(row.device,40)||
        !(row.planned_seconds===null||Number.isSafeInteger(row.planned_seconds)&&row.planned_seconds>=60&&row.planned_seconds<=86400)||
        !list(row.segments_json,part=>Array.isArray(part)&&part.length===2&&Number.isSafeInteger(part[0])&&(part[1]===null||Number.isSafeInteger(part[1])))||
        !stamp(row.started_at)||!(row.ended_at===null||stamp(row.ended_at))||!(row.deleted_at===null||stamp(row.deleted_at))||
        !Number.isSafeInteger(row.version)||row.version<1||!stamp(row.created_at)||!stamp(row.updated_at))throw Error();
    }
    for(const row of tables.widget_settings) {
      add(JSON.stringify(['w',row.user_id]));
      if(!users.has(row.user_id)||!list(row.tags_json,tag=>typeof tag==='string'&&text(tag,32))||
        !Number.isSafeInteger(row.version)||row.version<1||!stamp(row.updated_at))throw Error();
    }
    for(const row of tables.todo_tags) {
      add(JSON.stringify(['t',row.user_id,row.todo_id]));
      if(!users.has(row.user_id)||typeof row.todo_id!=='string'||!row.todo_id||typeof row.tag!=='string'||!text(row.tag,32)||!stamp(row.updated_at))throw Error();
    }
  } catch {throw fail(400,'INVALID_BACKUP','专注或标签数据无效');}
}
function validateRecordings(tables) {
  const users=new Set(tables.users.map(row=>row.id)),ids=new Set(),segs=new Set();
  const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  const one=(value,set)=>value==null||set.has(value);
  try {
    for(const row of tables.recordings||[]) {
      if(!users.has(row.user_id)||!uuid.test(row.id)||ids.has(row.id)||!['note','diary','long'].includes(row.mode)||
        !['web','app','desktop'].includes(row.source)||!['recording','transcribing','organizing','done','failed'].includes(row.status)||
        !one(row.day_basis,new Set(['recording','manual']))||!one(row.audio_store,new Set(['r2','buffer','drive','none']))||
        !one(row.drive_state,new Set(['none','pending','done','failed']))||!Number.isSafeInteger(row.version)||row.version<0)throw Error();
      ids.add(row.id);
    }
    const lectures=new Set();
    for(const row of tables.recording_lectures||[]) {
      if(!ids.has(row.recording_id)||lectures.has(row.recording_id)||
        !tables.recordings.some(r=>r.id===row.recording_id&&r.mode==='long'&&r.source==='app')||
        row.final_count!==null&&(!Number.isInteger(row.final_count)||row.final_count<1||row.final_count>64))throw Error();
      lectures.add(row.recording_id);
    }
    for(const row of tables.recording_segments||[]) {
      const key=row.recording_id+':'+row.seq;
      if(!ids.has(row.recording_id)||!Number.isSafeInteger(row.seq)||row.seq<1||segs.has(key)||
        !one(row.status,new Set(['recording','transcribing','done','failed'])))throw Error();
      segs.add(key);
    }
  } catch {throw fail(400,'INVALID_BACKUP','录音库数据无效');}
}
// 一条查询能取回的量有上限：单个值 2 MB，整个结果 50 MB，D1 和 Worker 各自只有 128 MB 内存。本地模拟器只拦第一种。
// 所以不把小表拼成一个 JSON 值，也不整张取大表：按行号分页，一页最多取这么多字节（末行可以超出）、这么多行。
// 各表第一页合成一次批量调用，小表到此读完，大表再逐页往下读。
// octet_length 只看列头，不必把正文读出来就能算大小。
const PAGE_ROWS=2000,FIRST_BYTES=300_000,PAGE_BYTES=4_000_000;
// 对外下载时，读库失败只说在哪一步、哪一类，不带数据库原话、参数和内容，好让备份程序那头一眼看出卡在哪。
const readFailures=[['值超过 2 MB',/TOOBIG|too big/i],['单条结果太大',/response size limit|result size/i],['数据库内存不够',/memory/i],
  ['数据库算力不够',/CPU time/i],['数据库太忙',/overloaded|too many (?:api )?requests/i],['当天额度用完',/daily row/i],['查询太久',/timeout|timed out/i],['连接断开',/network|connection|reset/i]];
async function reading(step,read) {
  try {return await read();}
  catch(error) {if(error&&typeof error==='object')error.backupStep??=step;throw error;}
}
function readFailure(error) {
  if(error?.status)return error;
  const reason=readFailures.find(([,pattern])=>pattern.test(String(error?.message)))?.[0]??'其他';
  try {fail(500,'BACKUP_READ_FAILED','备份读取失败');}
  catch(named) {named.message+='：'+(error?.backupStep??'其他步骤')+'，'+reason;return named;}
}
function pageQuery(name,fields,[where,...args],after,bytes) {
  const size=fields.map(field=>`coalesce(octet_length(${field}),0)`).join('+');
  const from=`FROM ${backupTable(name)} WHERE ${where} AND rowid>?`;
  return [`SELECT ${fields.join(',')},rowid AS backup_row,${size} AS backup_size ${from} AND rowid<=(SELECT max(r) FROM (
    SELECT r,sum(n) OVER (ORDER BY r)-n AS seen FROM (SELECT rowid AS r,${size} AS n ${from} ORDER BY rowid LIMIT ${PAGE_ROWS})
    ) WHERE seen<${bytes}) ORDER BY rowid`,...args,after,...args,after];
}
function backupScope(name,{todoUserId,workspaceOwner=false}) {
  if(todoUserId===undefined)return ['1'];
  if(name==='idempotency') {
    // 只接受由服务端写入的完整身份。key、回执内容和任意后缀都不能证明归属。
    // 录音两类还须通过下方 scopedRecordingReceipts 的归属和关联校验。
    if(!workspaceOwner)return ['actor IN (?,?,?,?,?,?,?,?)',
      'user:'+todoUserId,'review-publication:'+todoUserId,'diary-input:'+todoUserId,
      // 保留本账号的删除标记，防止备份恢复后旧请求重新创建已删内容。
      'ai-reports-tombstone:'+todoUserId,'review-tombstones:'+todoUserId,'memo-purged:'+todoUserId,
      'recording-archive-site','recording-archive-folder'];
    const prefix='review-publication:',diary='diary-input:';
    return ['(substr(actor,1,?)<>? OR actor=?) AND (substr(actor,1,?)<>? OR actor=?)',
      prefix.length,prefix,prefix+todoUserId,diary.length,diary,diary+todoUserId];
  }
  if(name==='recording_segments'||name==='recording_lectures')
    return ['recording_id IN (SELECT id FROM matrix_recordings WHERE user_id=?)',todoUserId];
  return privateTables.has(name)?['user_id=?',todoUserId]:['1'];
}
// 逐页给出 [表名, 这一页的行]。表按名字排、列按名字排，正好是校验和要的顺序；空表也给一页空的。
async function* backupPages(store,set,options) {
  const names=Object.keys(set).sort(),fields=Object.fromEntries(names.map(name=>[name,[...set[name]].sort()]));
  const query=(name,after,bytes)=>pageQuery(name,fields[name],backupScope(name,options),after,bytes);
  const receipts=['recording-archive-site','recording-archive-folder'],{todoUserId}=options;
  let allowed=null;
  if(todoUserId!==undefined) {
    // 录音回执要整批互相核对才知道归谁。它们很小，先单独核好，后面分页时照名单留。
    const rows=await reading('receipts',()=>store.all('SELECT actor,key,request_hash,response_json,status FROM idempotency WHERE actor IN (?,?)',...receipts));
    const originals=set.recordings?await reading('recording-owners',()=>store.all('SELECT id,user_id,mode,source FROM matrix_recordings WHERE user_id=?',todoUserId)):[];
    allowed=new Set(scopedRecordingReceipts(rows,originals,todoUserId).map(row=>row.actor+' '+row.key));
  }
  const keep=(name,row)=>!allowed||name!=='idempotency'||!receipts.includes(row.actor)||allowed.has(row.actor+' '+row.key);
  const first=await reading('first-pages',()=>store.batch(names.map(name=>query(name,Number.MIN_SAFE_INTEGER,FIRST_BYTES))));
  for(const [index,name] of names.entries()) {
    let rows=first[index],limit=FIRST_BYTES;first[index]=null;
    for(;;) {
      // 行数和字节数都没到上限，说明这一页后面没有了。字节数用查询自己算的，不在这边另算一套。
      const more=rows.length>=PAGE_ROWS||rows.reduce((sum,row)=>sum+row.backup_size,0)>=limit,last=rows.at(-1)?.backup_row;
      yield [name,rows.filter(row=>keep(name,row)).map(row=>Object.fromEntries(fields[name].map(field=>[field,row[field]])))];
      if(!more)break;
      limit=PAGE_BYTES;rows=await reading(name,()=>store.all(...query(name,last,limit)));
    }
  }
}
async function backupPlan(store,sourceRevision,options) {
  const present=new Set((await store.all("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('matrix_diary_titles','matrix_focus_sessions','matrix_widget_settings','matrix_todo_tags','matrix_recordings','matrix_recording_segments','matrix_recording_lectures')")).map(row=>row.name));
  const hasDiaryTitles=present.has('matrix_diary_titles');
  // 专注三张表、录音两张表都是用到时才建的。缺任何一张就按上一版导出，不能用「凑满几张」来判断。
  const hasFocus=hasDiaryTitles&&present.has('matrix_focus_sessions')&&present.has('matrix_widget_settings')&&present.has('matrix_todo_tags');
  const hasRecordings=hasFocus&&present.has('matrix_recordings')&&present.has('matrix_recording_segments');
  const [where,...args]=backupScope('recording_lectures',options);
  const hasLectures=hasRecordings&&present.has('matrix_recording_lectures')&&
    !!await store.get(`SELECT 1 AS found FROM matrix_recording_lectures WHERE ${where} LIMIT 1`,...args);
  const [format,set]=hasLectures?[lectureBackupFormat,columns]:hasRecordings?[recordingBackupFormat,v22Columns]:
    hasFocus?[focusBackupFormat,v21Columns]:hasDiaryTitles?[diaryBackupFormat,v20Columns]:[archiveBackupFormat,v19Columns];
  return {set,head:{exported_at:new Date().toISOString(),format,source_revision:sourceRevision}};
}
// 下面两个的读取都要由调用方放进一致性核对里。
export async function exportBackupFromRead(store,sourceRevision,options={}) {
  const {set,head}=await backupPlan(store,sourceRevision,options),tables=Object.fromEntries(Object.keys(set).map(name=>[name,[]]));
  for await(const [name,rows] of backupPages(store,set,options))for(const row of rows)tables[name].push(row);
  const data={...head,tables};
  return {data,sha256:digest(JSON.stringify(stable(data)))};
}
// 给下载用：内容和上面那份一样，直接写成算校验和的那段文字（键按名字排），读一页编码一页，不留整份对象。
// 先攒到 READY_BYTES 再回话：在这之前读完的，由外面的一致性核对兜着，数据变了会自动重读，出错照常回错误。
// 更大的边读边发，内存不随总量涨。校验和放最后，发出前用 unchanged 核对全程没有别的改动；
// 中途出错或数据变了就断开，对方收到的是不完整的 JSON，过不了校验，不会当成好备份存下。
const READY_BYTES=24_000_000;
export async function backupStream(store,sourceRevision,options,unchanged) {
  const encoder=new TextEncoder(),hash=createHash('sha256');
  const hashed=text=>{const bytes=encoder.encode(text);hash.update(bytes);return bytes;};
  async function* parts() {
    const {set,head}=await reading('plan',()=>backupPlan(store,sourceRevision,options));
    yield encoder.encode('{"data":{"data":');
    yield hashed(JSON.stringify(head).slice(0,-1)+',"tables":{');
    let current=null,filled=false;
    for await(const [name,rows] of backupPages(store,set,options)) {
      let text='';
      if(name!==current){text=(current===null?'':'],')+JSON.stringify(name)+':[';current=name;filled=false;}
      if(rows.length){text+=(filled?',':'')+JSON.stringify(rows).slice(1,-1);filled=true;}
      if(text)yield hashed(text);
    }
    yield hashed(']}}');
  }
  const body=parts(),ready=[];let size=0,finished=false;
  const next=async()=>{
    const {done,value}=await body.next().catch(error=>{throw readFailure(error);});
    finished=done;
    return done?encoder.encode(',"sha256":"'+hash.digest('hex')+'"}}'):value;
  };
  while(!finished&&size<READY_BYTES){const bytes=await next();size+=bytes.length;ready.push(bytes);}
  return new ReadableStream({
    async pull(controller) {
      try {
        if(ready.length)return controller.enqueue(ready.shift());
        if(finished)return controller.close();
        const bytes=await next();
        if(finished&&!await unchanged())throw fail(503,'BUSY','备份期间数据有更新，请重新备份');
        controller.enqueue(bytes);
      } catch(error) {
        const failure=readFailure(error);
        console.error(JSON.stringify({backup:failure.message}));
        controller.error(failure);
      }
    },
    // 重读时上一轮已经攒的那 24 MB 立刻放掉，不和新一轮同时占着内存。
    async cancel() {ready.length=0;await body.return();},
  },{highWaterMark:0});
}
export function exportBackup(db,options) {
  return consistentRead(db,(store,sourceRevision)=>exportBackupFromRead(store,sourceRevision,options));
}
export async function restoreIntoEmptyDatabase(db,backup,{allowEmptyRestore=false}={}) {
  // Operator-only utility, deliberately not exposed as a Worker HTTP route.
  if(!allowEmptyRestore) throw fail(403,'RESTORE_DISABLED','恢复只允许在显式指定的空隔离数据库执行');
  if(!versionColumns.has(backup?.data?.format)||backup.sha256!==digest(JSON.stringify(stable(backup.data)))) throw fail(400,'INVALID_BACKUP','备份格式或校验和无效');
  const expected=versionColumns.get(backup.data.format);
  const hasSourceRevision=['haoduoyu-matrix-d1-v5','haoduoyu-matrix-d1-v6','haoduoyu-matrix-d1-v7','haoduoyu-matrix-d1-v8','haoduoyu-matrix-d1-v9','haoduoyu-matrix-d1-v10','haoduoyu-matrix-d1-v11','haoduoyu-matrix-d1-v12','haoduoyu-matrix-d1-v13','haoduoyu-matrix-d1-v14'].includes(backup.data.format);
  const hasTodoTombstones=['haoduoyu-matrix-d1-v4','haoduoyu-matrix-d1-v5','haoduoyu-matrix-d1-v6','haoduoyu-matrix-d1-v7','haoduoyu-matrix-d1-v8','haoduoyu-matrix-d1-v9','haoduoyu-matrix-d1-v10','haoduoyu-matrix-d1-v11','haoduoyu-matrix-d1-v12','haoduoyu-matrix-d1-v13','haoduoyu-matrix-d1-v14'].includes(backup.data.format);
  const hasPipeline=['haoduoyu-matrix-d1-v6','haoduoyu-matrix-d1-v7','haoduoyu-matrix-d1-v8','haoduoyu-matrix-d1-v9','haoduoyu-matrix-d1-v10','haoduoyu-matrix-d1-v11','haoduoyu-matrix-d1-v12','haoduoyu-matrix-d1-v13','haoduoyu-matrix-d1-v14'].includes(backup.data.format);
  const currentFormat=['haoduoyu-matrix-d1-v15','haoduoyu-matrix-d1-v16','haoduoyu-matrix-d1-v17','haoduoyu-matrix-d1-v18',archiveBackupFormat,diaryBackupFormat,focusBackupFormat,recordingBackupFormat,lectureBackupFormat].includes(backup.data.format);
  const sourceRevision=(hasSourceRevision||currentFormat)?backup.data.source_revision:0;
  if((hasSourceRevision||currentFormat)&&(!Number.isSafeInteger(sourceRevision)||sourceRevision<0||sourceRevision>Number.MAX_SAFE_INTEGER-2))
    throw fail(400,'INVALID_BACKUP','备份修订号无效');
  const supplied=backup.data.tables;
  if(!supplied||Object.keys(supplied).sort().join(',')!==Object.keys(expected).sort().join(',')) throw fail(400,'INVALID_BACKUP','备份表不完整');
  const tables={diary_titles:[],todos:[],todo_templates:[],todo_template_links:[],todo_preferences:[],daily_notes:[],daily_work_notes:[],memo_groups:[],memo_notes:[],
    note_entries:[],work_reminders:[],account_profiles:[],unscheduled_todos:[],note_labels:[],note_entry_labels:[],note_entry_label_overrides:[],note_entry_label_sets:[],note_label_archives:[],ai_reports:[],focus_sessions:[],widget_settings:[],todo_tags:[],recordings:[],recording_segments:[],recording_lectures:[],...Object.fromEntries(Object.keys({...reviewColumns,...archiveColumns}).map(name=>[name,[]])),review_prompt_versions:[],daily_scores:[],review_article_diagnoses:[],...supplied};
  for(const [name,fields] of Object.entries(expected)) {
    if(!Array.isArray(tables[name])) throw fail(400,'INVALID_BACKUP','备份表格式无效');
    for(const row of tables[name]) {
      if(!row||Object.keys(row).sort().join(',')!==[...fields].sort().join(',')||fields.some(field=>row[field]!==null&&!['string','number'].includes(typeof row[field]))||
        name==='todo_template_links'&&(hasTodoTombstones||currentFormat)&&![0,1].includes(row.created_with_todo)||
        ['daily_notes','daily_work_notes'].includes(name)&&(!Number.isSafeInteger(row.version)||row.version<1||!Number.isSafeInteger(row.change_seq)||row.change_seq<1))
        throw fail(400,'INVALID_BACKUP','备份列格式无效');
      if(name==='articles') {
        if((row.url===null||row.published_at===null)&&!hasPipeline&&!currentFormat)throw fail(400,'INVALID_BACKUP','旧文章备份的链接和发布时间不得为空');
        if(hasPipeline||currentFormat)try{validateArticlePipelineFields(row);}catch{throw fail(400,'INVALID_BACKUP','文章流水线备份无效');}
      }
    }
  }
  if([...tables.daily_notes,...tables.daily_work_notes].some(row=>row.change_seq>sourceRevision))throw fail(400,'INVALID_BACKUP','碎碎念变更号超过源修订号');
  validateMemos(tables,sourceRevision);
  validateWorkbench(tables,sourceRevision);
  validateNewWorkbench(tables);
  validateReviewPrompts(tables);
  validateDailyScores(tables);
  validateHeartBackup(tables);
  validateBodyBackup(tables);
  const titleOwners=new Set(tables.users.map(row=>row.id)),titleKeys=new Set();
  const stamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
  for(const row of tables.diary_titles) {
    const key=JSON.stringify([row.user_id,row.date]),date=Date.parse(row.date+'T00:00:00.000Z');
    try {
      if(!titleOwners.has(row.user_id)||titleKeys.has(key)||!Number.isFinite(date)||new Date(date).toISOString().slice(0,10)!==row.date||
        diaryTitleText(row.title)!==row.title||!Number.isSafeInteger(row.version)||row.version<1||
        !stamp(row.created_at)||!stamp(row.updated_at)||row.updated_at<row.created_at)throw Error();
    } catch {throw fail(400,'INVALID_BACKUP','日记小标题数据无效');}
    titleKeys.add(key);
  }
  validateArticleDiagnoses(tables);
  validateFocus(tables);
  validateRecordings(tables);
  const reportIds=new Set(),reportUsers=new Set(tables.users.map(row=>row.id));
  for(const row of tables.ai_reports) {
    const key=JSON.stringify([row.user_id,row.id]);
    try {
      if(!reportUsers.has(row.user_id)||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(row.id)||reportIds.has(key)||
        reportText(row.author,'author')!==row.author||reportText(row.content,'content')!==row.content||
        typeof row.created_at!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(row.created_at)||
        !Number.isFinite(Date.parse(row.created_at))||new Date(row.created_at).toISOString()!==row.created_at)throw Error();
    } catch {throw fail(400,'INVALID_BACKUP','AI 汇报数据无效');}
    reportIds.add(key);
  }
  // Validate the exact historic columns before introducing compatibility defaults.
  if(!hasTodoTombstones&&!currentFormat) {
    tables.todos=tables.todos.map(row=>({...row,deleted_at:null}));
    tables.todo_template_links=tables.todo_template_links.map(row=>({...row,created_with_todo:1}));
  }
  if(!hasPipeline&&!currentFormat)tables.articles=tables.articles.map(row=>({...LEGACY_ARTICLE_PIPELINE_DEFAULTS,...row}));
  if(!currentFormat) {
    tables.todos=tables.todos.map(row=>({...row,note:''}));
    tables.todo_templates=tables.todo_templates.map(row=>({...row,archived_at:null}));
  }
  if(![archiveBackupFormat,diaryBackupFormat,focusBackupFormat,recordingBackupFormat,lectureBackupFormat].includes(backup.data.format)) {
    tables.review_articles=tables.review_articles.map(row=>({...row,...missingReviewDraftFields}));
    tables.unscheduled_todos=tables.unscheduled_todos.map(row=>({...row,...missingTodoScheduleFields}));
  }
  tables.unscheduled_todos=tables.unscheduled_todos.map(row=>row.note===undefined?{...row,note:''}:row);
  if(tables.unscheduled_todos.some(row=>typeof row.note!=='string'||!row.note.isWellFormed()||row.note.length>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.note)))
    throw fail(400,'INVALID_BACKUP','未来待办备注无效');
  // Match the reviewed SQL constraints and preserve the stored schedule values.
  if(tables.unscheduled_todos.some(({period,recurrence,due_date})=>
    period!==null&&/^\d{4}-(?:W\d{2}|\d{2})$/.exec(period)?.[0]!==period ||
    recurrence!==null&&!RECURRENCES.includes(recurrence) ||
    due_date!==null&&/^\d{4}-\d{2}-\d{2}$/.exec(due_date)?.[0]!==due_date))
    throw fail(400,'INVALID_BACKUP','未来待办排期无效');
  if(tables.todos.some(row=>typeof row.note!=='string'||!row.note.isWellFormed()||row.note.length>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.note)) ||
    tables.todo_templates.some(row=>row.archived_at!==null&&(typeof row.archived_at!=='string'||!Number.isFinite(Date.parse(row.archived_at))||new Date(row.archived_at).toISOString()!==row.archived_at)))
    throw fail(400,'INVALID_BACKUP','待办备注或归档日期无效');
  // 专注三张表和录音两张表都是用到时才建的，目标库里可能还没有：没有就算空，确认为空并占住目标后再建。
  let focusMissing=false,recordingMissing=false;
  for(const name of Object.keys(columns)) {
    let count;
    try {count=await statement(db,`SELECT count(*) AS n FROM ${backupTable(name)}`).first();}
    catch(error) {
      const optional=name==='recording_lectures'||Object.hasOwn(focusColumns,name)||Object.hasOwn(recordingColumns,name);
      if(!optional||!/no such table/i.test(String(error?.message)))throw error;
      if(Object.hasOwn(focusColumns,name))focusMissing=true;else recordingMissing=true;
      continue;
    }
    if(count.n) throw fail(409,'RESTORE_NOT_EMPTY','恢复目标必须为空，禁止覆盖现有数据');
  }
  await ensureControl(db);
  const control=await db.prepare('SELECT * FROM matrix_control WHERE id=1').first();
  if(control.initialized!==0) throw fail(409,'RESTORE_NOT_EMPTY','恢复目标已经初始化或有未完成的恢复');
  // A fenced target never serves business requests during multi-batch import.
  // Failed imports stay fenced and must be discarded, not silently resumed.
  const claim=await db.prepare('UPDATE matrix_control SET initialized=2,revision=revision+1 WHERE id=1 AND initialized=0').run();
  if(claim.meta.changes!==1) throw fail(409,'RESTORE_NOT_EMPTY','恢复目标已被其他操作占用');
  if(focusMissing)await ensureFocusSchema(db);
  if(recordingMissing)await ensureRecordingSchema(db);
  for(const [name,fields] of Object.entries(columns)) {
    for(let offset=0;offset<tables[name].length;offset+=20) {
      const rows=tables[name].slice(offset,offset+20);
      await db.batch(rows.map(row=>statement(db,`INSERT INTO ${backupTable(name)}(${fields.join(',')}) VALUES(${fields.map(()=>'?').join(',')})`,
        ...fields.map(field=>name==='review_archive_items'&&field==='merged_into'?null:row[field]))));
    }
  }
  // Restore links only after all their possible same-owner targets exist.
  const mergedItems=tables.review_archive_items.filter(row=>row.merged_into!==null);
  for(let offset=0;offset<mergedItems.length;offset+=20) {
    await db.batch(mergedItems.slice(offset,offset+20).map(row=>statement(db,
      'UPDATE matrix_review_archive_items SET merged_into=? WHERE user_id=? AND id=?',row.merged_into,row.user_id,row.id)));
  }
  const fk=await db.prepare('PRAGMA foreign_key_check').all();
  if(fk.results.length) throw fail(400,'INVALID_BACKUP','恢复外键校验失败，目标保持隔离');
  // Preserve monotonic note-change cursors even when idempotency sync receipts
  // were restored. Other formats have no notes and retain the historic reset.
  await db.prepare('UPDATE matrix_control SET initialized=1,revision=max(revision+1,?) WHERE id=1 AND initialized=2')
    .bind(sourceRevision+1).run();
  return {restored:true,counts:Object.fromEntries(Object.keys(columns).map(name=>[name,tables[name].length]))};
}
