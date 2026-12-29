import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handleContentReview} from '../src/content-review.mjs';
import {digest,csrfFor} from '../src/security.mjs';
import {REVIEW_BUNDLE_RESOURCES} from '../src/review-bundle.mjs';
import {readContentReviewData,readReviewDataOnce} from '../web/review-controller.mjs';

// 内容复盘一次读完（/review/bundle）：每一类给出的东西，必须和原来的列表接口从第一页读到最后一页接起来一模一样。
// 全是合成数据，只在内存里的 SQLite 跑。
function fixture(t) {
  const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');t.after(()=>sql.close());
  const journal=JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json',import.meta.url),'utf8'));
  for(const {tag} of journal.entries)for(const statement of readFileSync(new URL('../drizzle/'+tag+'.sql',import.meta.url),'utf8')
    .split('--> statement-breakpoint').map(value=>value.trim()).filter(Boolean))sql.exec(statement);
  const counter={queries:0};
  const db={prepare(text){let values=[];return {
    bind(...args){assert.ok(args.length<=100,`D1 bind parameter limit exceeded: ${args.length}`);values=args;return this;},
    async first(){counter.queries++;counter.texts?.push(text);return sql.prepare(text).get(...values)||null;},
    async all(){counter.queries++;counter.texts?.push(text);return {results:sql.prepare(text).all(...values)};},
    async run(){counter.queries++;const result=sql.prepare(text).run(...values);return {meta:{changes:Number(result.changes)}};}};},
  async batch(statements){sql.exec('BEGIN');try{for(const statement of statements)await statement.run();sql.exec('COMMIT');}catch(error){sql.exec('ROLLBACK');throw error;}}};
  const owner=randomUUID(),token=randomBytes(32).toString('hex'),origin='http://localhost';
  sql.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) VALUES(?,?,?,?)').run(owner,'owner','synthetic',new Date().toISOString());
  sql.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(digest(token),owner,new Date(Date.now()+60000).toISOString());
  sql.exec('INSERT INTO matrix_control(id,initialized) VALUES(1,1)');
  const env={DAILY_NOTES_OWNER_ID:owner,PUBLIC_BUSINESS_MODE:'1'},publicHeaders={Origin:origin,'X-Public-Business':'1'};
  async function call(path,method='GET',headers=publicHeaders,settings=env) {
    const request=new Request(origin+'/api/v1/review/'+path,{method,headers:new Headers(headers)});
    try{const response=await handleContentReview(db,request,new URL(request.url).pathname.slice('/api/v1'.length),settings,origin);return {status:response.status,...await response.json()};}
    catch(error){if(!error.status)throw error;return {status:error.status,error:{code:error.code,message:error.message}};}
  }
  return {sql,owner,token,env,origin,call,counter,publicHeaders};
}
function insert(sql,table,row) {
  const keys=Object.keys(row);
  sql.prepare('INSERT INTO '+table+'('+keys.join(',')+') VALUES('+keys.map(()=>'?').join(',')+')').run(...Object.values(row));
}
const day=index=>new Date(Date.UTC(2026,0,1)+index*86400000).toISOString().slice(0,10);
const stamp=index=>new Date(Date.UTC(2026,0,1)+index*3600000).toISOString();
// 每一类都超过一页（100 条），带删掉的、别的号的、相同时间的（看排序是不是一样）。
function seed(app,{articles=230,benchmarkArticles=210}={}) {
  const {sql,owner}=app,ids={articles:[],benchmarks:[],bench:[]};
  for(const [account,count] of [['V字',105],['Z极客',2]])for(let i=0;i<count;i++) {
    const id=randomUUID();ids.bench.push({id,account});
    insert(sql,'matrix_review_benchmark_accounts',{user_id:owner,id,account,platform:'toutiao',name:'对标'+String(i%50).padStart(2,'0')+'-'+i,created_at:stamp(i),updated_at:stamp(i),
      deleted_at:account==='V字'&&i===3?stamp(200):null});
  }
  const vBench=ids.bench.filter(row=>row.account==='V字'),zBench=ids.bench.filter(row=>row.account==='Z极客');
  for(let i=0;i<benchmarkArticles+5;i++) {
    const id=randomUUID(),parent=i<benchmarkArticles?vBench[i%vBench.length]:zBench[i%2];ids.benchmarks.push({id,account:parent.account});
    insert(sql,'matrix_review_benchmark_articles',{user_id:owner,id,benchmark_account_id:parent.id,title:'对标文章 '+i,url:'https://example.com/b/'+i,
      reads:i%9===0?null:1000+(i%13)*10,collected_on:i%4===0?null:day(i%20),created_at:stamp(i),updated_at:stamp(i),deleted_at:i===7?stamp(300):null});
  }
  for(const [account,count] of [['V字',104],['Z极客',3]])for(let version=1;version<=count;version++) {
    const id=randomUUID(),rules=JSON.stringify([{rule_id:'r1',section:'title',text:'一 '+account+version},{rule_id:'r2',section:'body',text:'二',status:'active'},
      {rule_id:'r3',section:'body',text:'三 '+version}]);
    insert(sql,'matrix_review_playbooks',{user_id:owner,id,account,version,published_on:day(version%30),content_md:'正文 '+version,rules_json:rules,
      changelog_md:'',created_at:stamp(version%5)});
    if(version%10===0)insert(sql,'matrix_audit',{id:randomUUID(),actor:'synthetic',action:'review.rules.update',entity_id:id,detail_json:'{}',created_at:stamp(500+version)});
  }
  for(const [account,count] of [['V字',articles],['Z极客',7]])for(let i=0;i<count;i++) {
    const id=randomUUID(),reference=ids.benchmarks[(i*3)%ids.benchmarks.length];ids.articles.push({id,account});
    insert(sql,'matrix_review_articles',{user_id:owner,id,account,platform:'toutiao',title:account+' 文章 '+i,
      published_at:i%17===0?null:i%11===0?day(i%40):stamp(i%60),created_at:stamp(i%9),updated_at:stamp(i),
      // 用过的手册：第 2、7 版，和一个不存在的第 999 版（Z极客 只有 1–3 版）。
      playbook_version_used:i%3===0?[2,7,999][(i%9)/3]:null,applied_rule_ids_json:i%3===0?JSON.stringify(['r1','r3']):null,reference_article_id:i%5===0?reference.id:null});
    for(const [age,reads] of [[24,100+(i*37)%2000],[72,300+i]])insert(sql,'matrix_review_snapshots',
      {user_id:owner,id:randomUUID(),article_id:id,snapshot_date:day(i%25+age/24),age_hours:age,reads,ctr:i%2?3.5:null});
  }
  // 合并掉的重复文章：列表里不出现，引用它的对标文章记在正本名下。
  const canonical=ids.articles[1].id,duplicate=randomUUID();
  insert(sql,'matrix_review_articles',{user_id:owner,id:duplicate,account:'V字',platform:'toutiao',title:'重复',published_at:stamp(3),created_at:stamp(3),
    updated_at:stamp(3),reference_article_id:ids.benchmarks[2].id});
  insert(sql,'matrix_idempotency',{actor:'review-publication:'+owner,key:duplicate,request_hash:'synthetic',response_json:JSON.stringify({canonical_id:canonical}),
    status:200,created_at:stamp(3)});
  for(const [account,count] of [['V字',105],['Z极客',3]])for(let i=0;i<count;i++) {
    insert(sql,'matrix_review_reports',{user_id:owner,id:randomUUID(),account,period_type:['daily','three_day','weekly'][i%3],period_start:day(Math.floor(i/3)),
      period_end:day(Math.floor(i/3)+2),summary_md:'总结 '+i,created_at:stamp(i%4)});
    insert(sql,'matrix_review_notes',{user_id:owner,id:randomUUID(),account,note_date:day(i%15),kind:'insight',title:'笔记 '+i,tags_json:JSON.stringify(['t'+i%3]),
      created_at:stamp(i%6),updated_at:stamp(i),deleted_at:i===4?stamp(400):null});
    insert(sql,'matrix_review_account_health',{user_id:owner,id:randomUUID(),account,platform:'toutiao',observed_on:day(i%12),reads_per_day:i,
      platform_notice_json:i%5===0?JSON.stringify({text:'通知',date:null}):null,created_at:stamp(i%7),updated_at:stamp(i),deleted_at:i===9?stamp(400):null});
  }
  for(const scope of ['global','toutiao','vzi','yujian','wechat'])for(let key=0;key<45;key++)for(const [version,status] of [[1,'archived'],[2,'active'],[3,'draft']])
    insert(sql,'matrix_review_prompt_versions',{user_id:owner,id:randomUUID(),prompt_key:'key'+key,scope,version,status,title:'提示 '+key,content_md:'内容',
      changelog_md:'',created_at:stamp(key),updated_at:stamp(key)});
  return ids;
}
// 照网页原来的读法：每一类从 offset=0 读到 has_more=false，后面的页带上第一页的修改号。
async function pages(app,kind,account) {
  const items=[];let revision,count=0;
  for(let offset=0;;offset+=100) {
    const page=await app.call(kind+'?'+(kind==='playbooks'?'':'account='+encodeURIComponent(account)+'&')+'offset='+offset+
      (revision===undefined?'':'&read_revision='+revision));
    assert.equal(page.status,200,kind+' '+JSON.stringify(page.error));
    revision??=page.data.read_revision;assert.equal(page.data.read_revision,revision);
    items.push(...page.data.items);count++;
    if(!page.data.has_more)return {items,revision,pages:count};
  }
}
const bundle=(app,account,resources=REVIEW_BUNDLE_RESOURCES,headers)=>
  app.call('bundle?account='+encodeURIComponent(account)+'&resources='+resources.join(','),'GET',headers);

test('review bundle gives exactly what reading every list endpoint page by page gives',async t=>{
  const app=fixture(t);seed(app);
  for(const account of ['V字','Z极客','没有的号']) {
    const answer=await bundle(app,account);
    assert.equal(answer.status,200,JSON.stringify(answer.error));
    assert.deepEqual(Object.keys(answer.data.resources),[...REVIEW_BUNDLE_RESOURCES]);
    for(const kind of REVIEW_BUNDLE_RESOURCES) {
      const expected=await pages(app,kind,account);
      assert.equal(answer.data.read_revision,expected.revision,kind);
      assert.deepEqual(answer.data.resources[kind],expected.items,account+' '+kind);
      if(account==='V字')assert.ok(expected.pages>1,'V字 '+kind+' should span several pages');
    }
  }
  const v=(await bundle(app,'V字')).data.resources;
  assert.ok(v.articles.some(row=>row.applied_rules.length===2),'applied rules come from the playbook rules');
  const texts=new Set(v.articles.flatMap(row=>row.applied_rules.map(rule=>rule.text)));
  assert.ok(texts.has('一 V字2')&&texts.has('一 V字7')&&texts.has('三 7'),'each article gets the rules of the version it used: '+[...texts]);
  assert.ok(v.articles.some(row=>row.playbook_version_used===999&&row.applied_rules.length===0),'a version with no playbook has no rules');
  assert.ok(v.articles.some(row=>row.verdict==='爆')&&v.articles.some(row=>row.verdict==='扑'));
  assert.ok(v['benchmark-articles'].some(row=>row.used_by_article_ids.length>1),'a merged duplicate counts under its canonical article');
  assert.ok(v.playbooks.some(row=>row.account==='Z极客'),'playbooks are not split by account, like the list endpoint');
});

test('review bundle returns only the asked kinds, in the asked order, and changes nothing',async t=>{
  const app=fixture(t);seed(app,{articles:30,benchmarkArticles:20});
  const before=app.sql.prepare('SELECT total_changes() AS n').get().n;
  const answer=await bundle(app,'V字',['reports','articles','prompts/current']);
  assert.equal(answer.status,200);
  assert.deepEqual(Object.keys(answer.data.resources),['reports','articles','prompts/current']);
  for(const kind of ['reports','articles','prompts/current'])assert.deepEqual(answer.data.resources[kind],(await pages(app,kind,'V字')).items);
  assert.equal(app.sql.prepare('SELECT total_changes() AS n').get().n,before);
  assert.equal(app.sql.prepare('SELECT revision FROM matrix_control WHERE id=1').get().revision,answer.data.read_revision);
});

// 按网页真实的两组量：手册以外八类一起、手册单独。分开数读修改号、认身份，和真正取资料的查询。
const queryKinds=texts=>{
  const kinds={revision:0,identity:0,data:0};
  for(const text of texts)kinds[/FROM matrix_control\b/.test(text)?'revision':/FROM (?:matrix_users|matrix_sessions|matrix_api_keys)\b/.test(text)?'identity':'data']++;
  return kinds;
};
test('review bundle query count stays the same however many records there are',async t=>{
  const small=fixture(t);seed(small,{articles:12,benchmarkArticles:10});
  const large=fixture(t);seed(large,{articles:400,benchmarkArticles:700});
  const groups=[REVIEW_BUNDLE_RESOURCES.filter(kind=>kind!=='playbooks'),['playbooks']],counts=[];
  for(const app of [small,large])for(const resources of groups) {
    app.counter.texts=[];assert.equal((await bundle(app,'V字',resources)).status,200);counts.push(queryKinds(app.counter.texts));
  }
  assert.deepEqual(counts.slice(2),counts.slice(0,2),'the same for 12 or 400 articles: '+JSON.stringify(counts));
  const [main,books]=counts;
  // 修改号：前后各读一次（正式站的 Worker 把前一次带进来，只多读后一次）。认身份：公开访问时查一下内容复盘的主人在不在。
  assert.deepEqual([main.revision,books.revision],[2,2]);
  assert.deepEqual([main.identity,books.identity],[1,1]);
  // 取资料：手册以外八类 11 次（文章、用过的那几版手册规则、快照、报告、对标号、对标文章连同它的对标号和引用共 3 次、笔记、
  // 账号状况、提示词）；手册 1 次，加上每 80 版查一次修改记录（这里 107 版，两次）。
  assert.equal(main.data,11,JSON.stringify(main));
  assert.equal(books.data,1+Math.ceil(107/80),JSON.stringify(books));
  assert.ok(main.revision+main.identity+main.data<50,'a free-plan request may make at most 50 queries');
});

test('review bundle checks its query and keeps the list endpoints access rules',async t=>{
  const app=fixture(t);seed(app,{articles:3,benchmarkArticles:3});
  for(const query of ['bundle','bundle?account=V%E5%AD%97','bundle?resources=articles','bundle?account=&resources=articles',
    'bundle?account=V%E5%AD%97&resources=','bundle?account=V%E5%AD%97&resources=articles,articles','bundle?account=V%E5%AD%97&resources=users',
    'bundle?account=V%E5%AD%97&resources=articles&resources=notes','bundle?account=V%E5%AD%97&account=Z&resources=articles',
    'bundle?account=V%E5%AD%97&resources=articles&offset=0','bundle?account=V%E5%AD%97&resources=articles&read_revision=1',
    'bundle?account='+'x'.repeat(121)+'&resources=articles'])assert.equal((await app.call(query)).status,400,query);
  assert.equal((await app.call('bundle?account=V%E5%AD%97&resources=articles','POST')).status,404);
  const ok='bundle?account=V%E5%AD%97&resources=articles,notes';
  assert.equal((await app.call(ok,'GET',{}, {...app.env,PUBLIC_BUSINESS_MODE:'0'})).status,401);
  for(const headers of [{Authorization:''},{Authorization:'Bearer invalid'},{Cookie:'matrix_session=invalid'}])
    assert.equal((await app.call(ok,'GET',headers)).status,401,JSON.stringify(headers));
  const owner={Origin:app.origin,Cookie:'matrix_session='+app.token,'X-CSRF-Token':csrfFor(app.token)};
  const private_=await app.call(ok,'GET',owner,{...app.env,PUBLIC_BUSINESS_MODE:'0'});
  assert.equal(private_.status,200);assert.equal(private_.data.resources.articles.length,3);
});

// 网页拿到的：一次读完（两组）和原来一页页读，合成出来的整份资料一模一样（除了读到的时间）；网站没有一次读完时退回一页页读。
test('the page assembles the same review data from the bundle as from page-by-page reads',async t=>{
  const app=fixture(t);seed(app);
  const sent=[];
  const read=async path=>{
    sent.push(path);
    // 手册那组最大，晚一点到（和正式站一样）。
    if(path.endsWith('resources=playbooks'))await new Promise(resolve=>setTimeout(resolve,30));
    const answer=await app.call(path.replace(/^\/review\//,''));
    if(answer.status!==200)throw Object.assign(new Error(answer.error.message),{status:answer.status,code:answer.error.code});
    return answer.data;
  };
  const plain=value=>{const {loadedAt,...rest}=value;return {...rest,playbooksRead:value.playbooksRead};};
  for(const account of ['V字','Z极客']) {
    const old=await readContentReviewData(read,account);
    sent.length=0;let first=null;
    const bundled=await readReviewDataOnce(read,account,()=>true,{},lists=>{first=lists;});
    assert.deepEqual(sent.map(path=>path.split('?')[0]),['/review/bundle','/review/bundle'],'two requests: everything but the playbooks, then the playbooks');
    assert.ok(first&&!('playbooks' in first)&&first.articles.items.length===old.articles.length,'the first group arrives on its own');
    assert.deepEqual(plain(bundled),plain(old),account);
    assert.equal(typeof bundled.loadedAt,'string');
  }
  // 借上一个号读过的手册：修改号没变就不再读手册那组。
  const peer=(await readReviewDataOnce(read,'V字')).playbooksRead;sent.length=0;
  const revisionNow=async()=>app.sql.prepare('SELECT revision FROM matrix_control WHERE id=1').get().revision;
  const borrowed=await readReviewDataOnce(read,'Z极客',()=>true,{playbooks:peer,revisionNow});
  assert.deepEqual(sent.map(path=>new URL('http://x'+path).searchParams.get('resources')),['articles,snapshots,reports,benchmark-accounts,'+
    'benchmark-articles,notes,account-health,prompts/current']);
  assert.deepEqual(plain(borrowed),plain(await readContentReviewData(read,'Z极客')));
});

test('复盘页复用本次整组数据，分类、待整理数及排序与单独打开 AI 页完全相同',async t=>{
  const {withReviewArticles}=await import('../web/review-ai-controller.mjs');
  const app=fixture(t);seed(app);
  const read=async path=>(await app.call(path.replace(/^\/review\//,''))).data;
  for(const account of ['V字','Z极客','没有的号']) {
    const path='ai?account='+encodeURIComponent(account);
    const page=await readReviewDataOnce(read,account,()=>true);
    const original=await app.call(path);
    assert.equal(original.status,200);
    app.counter.texts=[];
    const light=await app.call(path,'GET',{...app.publicHeaders,'X-Review-Articles':'page'});
    assert.equal(light.status,200);
    assert.ok(!app.counter.texts.some(sql=>/FROM matrix_review_(articles|snapshots)\b/.test(sql)));
    assert.deepEqual(withReviewArticles(light.data,page,account),original.data);
    assert.equal(withReviewArticles(light.data,page,'其他账号'),null);
    assert.equal(withReviewArticles(light.data,{...page,readRevision:undefined},account),null);
  }
});
