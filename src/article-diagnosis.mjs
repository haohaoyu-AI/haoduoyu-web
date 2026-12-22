import {bodyFor,digest,fail} from './security.mjs';
import {storeFor} from './storage.mjs';
import {reviewUuid} from './content-review-validation.mjs';
import {withKeys} from "./ai-keys.mjs";
import {reviewAiChoice,askOpenAi,modelFor,effortFor} from './review-ai.mjs';
import {reviewReceiptJoin,reviewCanonicalWhere,reviewReceiptColumns,reviewReceipt} from './review-publication-receipts.mjs';
import {beijingDay} from './lib/time.mjs';
import {ARTICLE_DIAGNOSIS_KEY,articleDiagnosisFacts,diagnosisPromptText,selectDiagnosisPrompt} from '../shared/article-diagnosis.mjs';

const routePattern = /^\/review\/articles\/([^/]+)\/diagnosis$/;
const json = (data,status = 200) => Response.json({data},{status,headers:{'Cache-Control':'no-store'}});
const table = 'matrix_review_article_diagnoses';
export const isArticleDiagnosisRoute = route => routePattern.test(route || '');
function articleId(route) {
  const id = routePattern.exec(route)?.[1] || '';
  if (!reviewUuid.test(id)) throw fail(404,'NOT_FOUND','文章诊断接口不存在');
  return id;
}
function missingTable(error) {
  return /no such table/i.test(String(error?.message || error));
}
async function row(db, sql, ...args) {
  try { return await db.prepare(sql).bind(...args).first(); }
  catch (error) { if (missingTable(error)) throw fail(503,'DIAGNOSIS_UNAVAILABLE','诊断结果表尚未建立，未调用 API'); throw error; }
}
async function rows(db, sql, ...args) {
  try { return (await db.prepare(sql).bind(...args).all()).results; }
  catch (error) { if (missingTable(error)) throw fail(503,'DIAGNOSIS_UNAVAILABLE','诊断结果表尚未建立，未调用 API'); throw error; }
}
function view(article, saved) {
  return {article_id:article, result_text:saved?.result_text || null, created_at:saved?.created_at || null};
}
async function articleFor(db, owner, id) {
  const query = `SELECT a.id,a.account,a.title,a.published_at,${reviewReceiptColumns}
    FROM matrix_review_articles a ${reviewReceiptJoin} WHERE a.user_id=? AND a.id=?`;
  let article = await row(db, query, owner, id);
  const canonical = reviewReceipt(article).canonical_id;
  if (canonical) article = await row(db, query + ' AND ' + reviewCanonicalWhere, owner, canonical);
  if (!article) throw fail(404,'NOT_FOUND','文章不存在');
  return article;
}
async function savedDiagnosis(db, owner, id) {
  return row(db, `SELECT d.article_id,d.result_text,d.created_at FROM ${table} d
    JOIN matrix_review_articles a ON a.user_id=d.user_id AND a.id=d.article_id ${reviewReceiptJoin}
    WHERE d.user_id=? AND (d.article_id=? OR json_extract(receipt.response_json,'$.canonical_id')=?)
    ORDER BY (d.article_id=?) DESC,d.created_at DESC,d.article_id LIMIT 1`, owner, id, id, id);
}
async function accountEvidence(db, owner, account, articleId) {
  const scope = ` WHERE a.user_id=? AND a.account=? AND ${reviewCanonicalWhere}
    AND (COALESCE(a.publish_status,'published')='published' OR a.id=?)`;
  const articles = await rows(db, 'SELECT a.id,a.account,a.title,a.published_at FROM matrix_review_articles a ' + reviewReceiptJoin + scope,
    owner, account, articleId);
  const snapshots = await rows(db,
    `SELECT s.id,s.article_id,s.snapshot_date,s.age_hours,s.impressions,s.reads,s.ctr,s.completion_rate
     FROM matrix_review_snapshots s JOIN matrix_review_articles a ON a.user_id=s.user_id AND a.id=s.article_id ${reviewReceiptJoin}${scope}`,
    owner, account, articleId);
  const prompts = await rows(db,
    `SELECT id,prompt_key,scope,version,status,title,content_md,updated_at FROM matrix_review_prompt_versions
     WHERE user_id=? AND prompt_key=? AND status='active'`, owner, ARTICLE_DIAGNOSIS_KEY);
  return {articles, snapshots, prompts};
}
async function storeResult(db, owner, article, promptRow, prompt, facts, text) {
  const created = new Date().toISOString();
  const version = Number(promptRow?.version);
  const values = [owner, article.id, article.account, ARTICLE_DIAGNOSIS_KEY, Number.isSafeInteger(version) && version > 0 ? version : 0, digest(prompt), text,
    JSON.stringify(facts), created, beijingDay(Date.now())];
  const columns = 'user_id,article_id,account,prompt_key,prompt_version,prompt_hash,result_text,input_json,created_at,beijing_date';
  try {
    await db.prepare(`INSERT INTO ${table}(${columns}) VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(...values).run();
  } catch (error) {
    const saved = await savedDiagnosis(db, owner, article.id);
    if (saved?.result_text) return saved;
    if (missingTable(error)) throw fail(503,'DIAGNOSIS_UNAVAILABLE','诊断结果表尚未建立，未调用 API');
    throw error;
  }
  return {result_text:text, created_at:created};
}
async function createDiagnosis(db, env, owner, article) {
  const saved = await savedDiagnosis(db, owner, article.id);
  if (saved?.result_text) return saved;
  const day = beijingDay(Date.now());
  const used = await row(db, `SELECT count(*) AS n FROM ${table} WHERE user_id=? AND beijing_date=? AND result_text<>''`, owner, day);
  if (Number(used?.n) >= 20) throw fail(429,'DIAGNOSIS_LIMIT','今天的新诊断次数已用完，已保存的结果仍可直接查看');
  const evidence = await accountEvidence(db, owner, article.account, article.id);
  const promptRow = selectDiagnosisPrompt(evidence.prompts, article.account);
  const prompt = diagnosisPromptText(evidence.prompts, article.account);
  const facts = articleDiagnosisFacts(evidence, article);
  const again = await savedDiagnosis(db, owner, article.id);
  if (again?.result_text) return again;
  const choice = await reviewAiChoice(db, owner, env, 'diagnosis').catch(() => ({}));
  const {text}=await withKeys(db,env,'text',async entry=>{
    const model=choice.modelOf?.(entry)??modelFor(entry,choice.model,env),effort=effortFor('diagnosis',entry,choice.effort);
    return {...await askOpenAi({env:{...env,REVIEW_AI_FETCH:env.ARTICLE_DIAGNOSIS_FETCH||env.REVIEW_AI_FETCH},
      ...entry,model,effort,system:prompt,user:facts.text,maxTokens:choice.effort?4000:500,timeoutMs:45000}),model};
  },choice.preferred,2,{prefer:choice.prefer,feature:'diagnosis',settings:choice.providerSettings,route:choice.route});
  const winner = await savedDiagnosis(db, owner, article.id);
  if (winner?.result_text) return winner;
  return storeResult(db, owner, article, promptRow, prompt, facts, text);
}
export async function handleArticleDiagnosis({db,request,route,env,origin,owner,actorFor,writeLimit}) {
  const id = articleId(route), method = request.method, store = storeFor(db);
  if (new URL(request.url).search || !['GET','POST'].includes(method)) throw fail(404,'NOT_FOUND','文章诊断接口不存在');
  const actor = await actorFor(store, request, owner, env, origin, method === 'POST');
  if (method === 'POST') { await bodyFor(request); writeLimit(actor, owner); }
  const article = await articleFor(db, owner, id);
  const saved = method === 'GET' ? await savedDiagnosis(db, owner, article.id) : await createDiagnosis(db, env, owner, article);
  return json(view(article.id, saved));
}
