// 写手排行榜按账号看（事项 197）。全部是编的稿件和数字，隔离的内存库。
// 这里核数和状态；真实切号、刷新、迟到回包、手机宽度的走查在隔离页面上做（见交回说明）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handleContentReview} from '../src/content-review.mjs';
import {digest} from '../src/security.mjs';
import {renderContentReviewContent} from '../web/pages/content-review.mjs';
import {accountRows,articleFigure,inNumerator,metricNotes,metrics,selectRows,compareWriters,writerAccounts} from '../shared/writer-performance.mjs';
import {loadWriterRows,writerBoardHtml,writerBoardModel,writerCell,writerDefaults,writerDetailHtml,writerLead,writerRefresh,writerView} from '../web/pages/review-writers.mjs';

const NOW=Date.now(),iso=ms=>new Date(ms).toISOString(),day=86400000;
const sha=value=>createHash('sha256').update(value).digest('hex');
function bench(t) {
  const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');t.after(()=>sql.close());
  const journal=JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json',import.meta.url),'utf8'));
  for(const {tag} of journal.entries)for(const statement of readFileSync(new URL('../drizzle/'+tag+'.sql',import.meta.url),'utf8')
    .split('--> statement-breakpoint').map(value=>value.trim()).filter(Boolean))sql.exec(statement);
  const db={prepare(text){let values=[];return {bind(...args){values=args;return this;},async first(){return sql.prepare(text).get(...values)||null;},
    async all(){return {results:sql.prepare(text).all(...values)};},async run(){return {meta:{changes:Number(sql.prepare(text).run(...values).changes)}};}};},
    async batch(list){return Promise.all(list.map(one=>one.run()));}};
  const owner=randomUUID(),token=randomBytes(32).toString('hex'),origin='http://localhost';
  sql.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) VALUES(?,?,?,?)').run(owner,'owner','synthetic',iso(NOW));
  sql.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(digest(token),owner,iso(NOW+600000));
  sql.exec('INSERT INTO matrix_control(id,initialized) VALUES(1,1)');
  const env={DAILY_NOTES_OWNER_ID:owner,PUBLIC_BUSINESS_MODE:'1'},headers={Origin:origin,'X-Public-Business':'1'};
  async function get(path) {
    const request=new Request(origin+'/api/v1/review/'+path,{headers});
    try {const response=await handleContentReview(db,request,new URL(request.url).pathname.slice('/api/v1'.length),env,origin);return {status:response.status,...await response.json()};}
    catch(error) {if(!error.status)throw error;return {status:error.status,code:error.code};}
  }
  let n=0;
  /** 一篇编的稿：account 账号、pgc 平台编号、reads 为 null 就是没有满期样本。 */
  function article(account,{pgc,title,at=NOW-5*day,reads=1000,impressions=reads==null?null:reads*10,likes=5,comments=1,age=30}) {
    const id=randomUUID();n++;
    sql.prepare(`INSERT INTO matrix_review_articles(user_id,id,account,platform,platform_article_id,title,url,published_at,publish_status,draft_saved_at,created_at,updated_at)
      VALUES(?,?,?,'toutiao',?,?,?,?,'published',?,?,?)`).run(owner,id,account,pgc,title,'https://example.invalid/a/'+n,iso(at),iso(at-6*3600000),iso(at-6*3600000),iso(at));
    if(reads!=null)sql.prepare('INSERT INTO matrix_review_snapshots(user_id,id,article_id,snapshot_date,age_hours,reads,impressions,likes,comments) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(owner,randomUUID(),id,iso(at+age*3600000).slice(0,10),age,reads,impressions,likes,comments);
    return id;
  }
  /** 一条交稿记录（写手、类型、交稿日…），按「账号 + 交稿编号」存。 */
  function record(account,pgc,fields) {
    const json=JSON.stringify({account,pgc_id:pgc,...fields});
    sql.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)')
      .run('review-writers:'+owner,JSON.stringify([account,'toutiao',pgc]),sha(json),json,iso(NOW));
  }
  return {sql,owner,get,article,record};
}
/** 两个号各一套，写手、篇数、阅读都不一样；还有同名写手、同标题同编号、明确换号关联、零阅读、缺样本、小样本、待核实。 */
function seed(app) {
  const plan={'V字':[['Claude',12,5000],['反重力',10,3000],['Gemini网页版',3,2000],[null,2,900]],
    'Z极客':[['Gemini网页版',11,800],['反重力',10,1500],['Claude',2,600],['只在极客写的人',1,400]]};
  for(const [account,writers] of Object.entries(plan)) {
    let i=0;
    for(const [writer,count,level] of writers)for(let k=0;k<count;k++) {
      i++;
      const pgc=(account==='V字'?'71':'82')+String(1000+i),at=NOW-(2+i%20)*day-i*60000;
      // V字 的 Claude 头一篇阅读是 0（零也算有效）；每位多篇写手的最后一篇没有样本（缺样本）。
      const zero=account==='V字'&&writer==='Claude'&&k===0,missing=k===count-1&&count>2;
      app.article(account,{pgc,title:account+' 合成稿 '+i,at,reads:missing?null:zero?0:level+k*100});
      app.record(account,pgc,{...(writer?{writer}:{}),retention:k%2?0.75:0.5,kind:k%2?'原创':'仿写',delivered_at:iso(at-5*3600000),title:account+' 合成稿 '+i});
    }
  }
  // 同一个标题、同一个编号，两个号各有一篇：写手不同、数字不同。
  app.article('V字',{pgc:'900001',title:'同题同号的一篇',reads:7777});
  app.record('V字','900001',{writer:'Claude',kind:'仿写',delivered_at:iso(NOW-5*day-3600000),title:'同题同号的一篇'});
  app.article('Z极客',{pgc:'900001',title:'同题同号的一篇',reads:333});
  app.record('Z极客','900001',{writer:'反重力',kind:'仿写',delivered_at:iso(NOW-5*day-3600000),title:'同题同号的一篇'});
  // 明确换号关联只在 V字：交稿编号 D-500 → 实发编号 P-500。Z极客 另有一篇编号碰巧也叫 P-500。
  app.article('V字',{pgc:'P-500',title:'换号后的终题',at:NOW-7*day,reads:4321});
  app.record('V字','D-500',{final_pgc_id:'P-500',writer:'反重力',kind:'原创',delivered_at:iso(NOW-7*day-7200000),title:'交稿时的原题'});
  app.article('Z极客',{pgc:'P-500',title:'另一号里编号碰巧相同',at:NOW-7*day,reads:55});
  app.record('Z极客','P-500',{writer:'Claude',kind:'原创',delivered_at:iso(NOW-7*day-7200000)});
}
const strip=rows=>rows.map(row=>JSON.stringify(row)).sort();
const board=(rows,account,more={})=>writerBoardModel(rows,account,{...writerDefaults(new Date(NOW)),...more});

test('取数：带账号只回这一个号，等于老接口那份里挑出这个号的；老调用原样；空号、别的号不回退',async t=>{
  const app=bench(t);seed(app);
  const legacy=await app.get('writers');
  assert.equal(legacy.status,200);
  assert.deepEqual(Object.keys(legacy.data),['rows'],'老调用的回话形状没变');
  assert.deepEqual([...new Set(legacy.data.rows.map(row=>row.account))].sort(),['V字','Z极客']);
  for(const account of writerAccounts) {
    const scoped=await app.get('writers?account='+encodeURIComponent(account));
    assert.equal(scoped.status,200);
    assert.equal(scoped.data.account,account);
    assert.ok(scoped.data.rows.length>0);
    assert.ok(scoped.data.rows.every(row=>row.account===account),account+' 的回话里不许有另一个号的行');
    assert.deepEqual(strip(scoped.data.rows),strip(legacy.data.rows.filter(row=>row.account===account)),'先限定账号再配对，和老接口里这个号的行逐字相同');
  }
  // 同题同号：各归各的。
  const v=(await app.get('writers?account=V字')).data.rows,z=(await app.get('writers?account=Z极客')).data.rows;
  const same=rows=>rows.filter(row=>row.final==='同题同号的一篇').map(row=>[row.account,row.writer,row.sample?.reads]);
  assert.deepEqual(same(v),[['V字','Claude',7777]]);
  assert.deepEqual(same(z),[['Z极客','反重力',333]]);
  // 明确换号关联：V字 的交稿 D-500 接到实发 P-500（原题、终题、阅读都在一行上）；Z极客 那篇 P-500 没被它带走。
  const moved=v.filter(row=>row.pgc_id==='D-500');
  assert.deepEqual(moved.map(row=>[row.final_pgc_id,row.original,row.final,row.writer,row.sample?.reads,row.published]),[['P-500','交稿时的原题','换号后的终题','反重力',4321,true]]);
  assert.equal(v.filter(row=>row.final==='换号后的终题').length,1,'换号的那篇只算一次');
  assert.deepEqual(z.filter(row=>row.pgc_id==='P-500').map(row=>[row.writer,row.final,row.sample?.reads]),[['Claude','另一号里编号碰巧相同',55]]);
  // 别的号、乱写的号：空榜，点了名，不回退。别的参数照旧不认。
  for(const other of ['得到','v字','','V字,Z极客']) {
    const answer=await app.get('writers?account='+encodeURIComponent(other));
    assert.deepEqual([answer.status,answer.data],[200,{account:other,rows:[]}],other);
  }
  const plain=await app.get('writers?x=1');
  for(const odd of ['writers?account=V字&x=1','writers?account=V字&account=Z极客','writers?start=2026-01-01'])
    assert.deepEqual([(await app.get(odd)).status,(await app.get(odd)).code],[plain.status,plain.code],odd+' 和以前一样不认');
  assert.notEqual(plain.status,200);
  // 一个号的稿件全没了：这个号是空榜，另一个号不受影响。
  app.sql.prepare("DELETE FROM matrix_review_snapshots WHERE article_id IN (SELECT id FROM matrix_review_articles WHERE account='Z极客')").run();
  app.sql.prepare("DELETE FROM matrix_review_articles WHERE account='Z极客'").run();
  app.sql.prepare("DELETE FROM matrix_idempotency WHERE key LIKE '[\"Z极客\"%'").run();
  assert.deepEqual((await app.get('writers?account=Z极客')).data,{account:'Z极客',rows:[]});
  assert.deepEqual(strip((await app.get('writers?account=V字')).data.rows),strip(v));
});

test('核数：每个号各算各的总数、有效、缺样本、名次和筛选候选；同名写手不合并；零算有效；小样本和待核实不排名',async t=>{
  const app=bench(t);seed(app);
  const all=(await app.get('writers')).data.rows;
  const want={'V字':{实发:29,有效:26,缺样本:3,ranked:['Claude','反重力']},'Z极客':{实发:26,有效:24,缺样本:2,ranked:['反重力','Gemini网页版']}};
  for(const account of writerAccounts) {
    // 把两个号的行混在一起交给页面，页面也只算当前这个号的。
    const model=board(all,account),total=model.total;
    assert.ok(model.rows.every(row=>row.account===account));
    assert.deepEqual([total.实发.value,total.有效.value,total.缺样本.value],[want[account].实发,want[account].有效,want[account].缺样本],account);
    assert.equal(total.实发.value,total.有效.value+total.缺样本.value,'实发 = 有效 + 缺样本');
    // 和「先挑出这个号再用原来的算法算」逐项相同：口径没改，只是稿件集限定了。
    const matched=selectRows(all.filter(row=>row.account===account),model.filters),again=metrics(matched);
    for(const key of Object.keys(again))assert.deepEqual([key,total[key].value,total[key].list.length],[key,again[key].value,again[key].list.length]);
    assert.deepEqual(model.groups.map(g=>[g.writer,g.rank]),compareWriters(matched,{sort:'阅读中位数',direction:-1}).map(g=>[g.writer,g.rank]));
    assert.deepEqual(model.groups.filter(g=>g.rank).map(g=>g.writer),want[account].ranked,account+' 的名次');
    for(const g of model.groups)if(g.rank)assert.ok(g.writer!=='待核实'&&g.m.有效.value>=10);
    for(const g of model.groups)if(g.m.有效.value<10||g.writer==='待核实')assert.equal(g.rank,undefined,g.writer+' 不排名');
    for(const g of model.groups)for(const row of g.m.全部稿件.list)assert.equal(row.account,account);
    // 分组合计回到总数。
    assert.equal(model.groups.reduce((sum,g)=>sum+g.m.有效.value,0),total.有效.value);
    assert.equal(model.groups.reduce((sum,g)=>sum+g.m.缺样本.value,0),total.缺样本.value);
    assert.equal(model.parts.reduce((sum,g)=>sum+g.m.有效.value,0),total.有效.value,'交叉比较的格子加起来也是这个号的有效数');
  }
  const v=board(all,'V字'),z=board(all,'Z极客');
  // 同名写手：Claude 在 V字 有效 12 篇（含一篇 0 阅读、一篇同题同号），在 Z极客 只有 3 篇，两边不相加。
  const claude=m=>m.groups.find(g=>g.writer==='Claude').m;
  assert.deepEqual([claude(v).有效.value,claude(z).有效.value],[12,3]);
  assert.ok(claude(v).有效.list.some(row=>row.sample.reads===0),'阅读是 0 的那篇算有效');
  assert.equal(claude(v).最高阅读.value,7777);
  assert.equal(z.groups.find(g=>g.writer==='反重力').m.全部稿件.list.some(row=>row.sample?.reads===333),true);
  // 筛选候选、榜上的名字只来自当前账号。
  const html=account=>writerBoardHtml(board(all,account),{...writerView({},account,new Date(NOW)),more:true},[]);
  assert.match(html('Z极客'),/>只在极客写的人<\/button>/);
  assert.doesNotMatch(html('V字'),/只在极客写的人/);
  assert.match(html('V字'),/>待核实<\/button>/);
  assert.doesNotMatch(html('Z极客'),/>待核实<\/button>/);
  assert.match(html('V字'),/<h2>写手排行榜 · V字<\/h2>/);
  assert.doesNotMatch(html('V字'),/两号合榜|Z极客/);
  // 筛选后、换时间范围后同样只在这个号里算。
  const one=board(all,'V字',{writer:'反重力'});
  assert.deepEqual(one.groups.map(g=>g.writer),['反重力']);
  assert.ok(one.matched.every(row=>row.account==='V字'&&row.writer==='反重力'));
  const none=board(all,'V字',{writer:'只在极客写的人'});
  assert.equal(none.matched.length,0);
  assert.match(writerBoardHtml(none,writerView({},'V字',new Date(NOW)),[]),/V字 这段时间没有匹配的稿件/);
  // 空账号、不认识的账号：空，不拿另一个号来凑。
  for(const account of ['得到','',undefined]) {
    assert.deepEqual(accountRows(all,account),[]);
    assert.equal(board(all,account).rows.length,0);
  }
  const empty=writerBoardHtml(board(all.filter(row=>row.account==='V字'),'Z极客'),writerView({},'Z极客',new Date(NOW)),[]);
  assert.match(empty,/Z极客 还没有写手数据。/);
  assert.doesNotMatch(empty,/data-cell=/);
});

test('点名字只看当前账号的稿件，所有原有统计仍与明细的分子、分母一致',async t=>{
  const app=bench(t);seed(app);
  const all=(await app.get('writers')).data.rows;
  const median=list=>{const s=[...list].sort((a,b)=>a-b),n=s.length;return n?(s[Math.floor(n/2)]+s[Math.floor((n-1)/2)])/2:null;};
  for(const account of writerAccounts) {
    const view=writerView({},account,new Date(NOW));
    for(const id of ['cross','edit','risk','unranked'])view.sections.add(id);
    const model=board(all,account),links=[];
    for(const g of model.groups)view.open.add(JSON.stringify(['main',g.writer,g.category]));
    const html=writerBoardHtml(model,view,links);
    assert.deepEqual(links.map(link=>link.writer),model.groups.map(g=>g.writer));
    assert.ok(links.every(link=>link.key==='全部稿件'&&link.scope==='main'));
    for(const link of links){
      const cell=writerCell(model,link),detail=writerDetailHtml(model,link,NOW);
      assert.ok(cell.list.every(r=>r.account===account&&r.writer===link.writer));
      assert.equal((detail.match(/class="writer-detail-item"/g)||[]).length,cell.list.length);
      assert.ok(detail.includes(link.writer+' · '+cell.list.length+' 篇稿件'));
      assert.match(detail,/class="writer-rates">爆文率 [^<]+ · 扑文率 [^<]+<\/p>/);
    }
    assert.equal((html.match(/data-cell="/g)||[]).length,links.length);
    assert.doesNotMatch(html,/ style=/,'不写行内样式');
    let checked=0;
    const metricsOf=(groups,scope)=>groups.flatMap(g=>Object.keys(g.m)
      .filter(key=>key!=='全部稿件').map(key=>({scope,writer:g.writer,category:g.category,key})));
    const metrics=[...metricsOf(model.groups,'main'),...metricsOf(model.parts,'part')];
    assert.ok(metrics.length>100);
    for(const link of metrics) {
      const cell=writerCell(model,link);
      assert.ok(cell,'找得到这一格：'+JSON.stringify(link));
      assert.ok(cell.list.every(row=>row.account===account),JSON.stringify(link));
      const detail=writerDetailHtml(model,link,NOW);
      if(!cell.list.length)continue;
      checked++;
      const key=link.key,figures=cell.list.map(row=>articleFigure(key,row));
      assert.match(detail,new RegExp('对应文章 · '+cell.list.length+' 篇'));
      assert.equal((detail.match(/class="writer-detail-item"/g)||[]).length,cell.list.length,'列出来的篇数就是算这个数用的篇数');
      assert.ok(detail.includes('<dd>'+account+'</dd>'),'明细里写着账号');
      assert.ok(detail.includes(link.scope==='all'?'全部写手':link.writer),'明细里写着写手');
      assert.ok(metricNotes[key],'每个数字都有口径说明：'+key);
      assert.ok(detail.includes('data-writer-close'),'有返回和关闭');
      if(['全部稿件','交稿','已发','待发','实发','有效','缺样本','万读','十万读','爆','中','扑','明确弃稿'].includes(key))assert.equal(cell.value,cell.list.length,key+' 就是列出来的篇数');
      if(key==='阅读中位数')assert.equal(cell.value,median(figures),'中位数照明细里的阅读能算出来');
      if(key==='平均阅读')assert.ok(Math.abs(cell.value-figures.reduce((a,b)=>a+b,0)/figures.length)<1e-9);
      if(key==='平均保留%') {
        const total=figures.reduce((sum,v)=>sum+v,0);
        assert.equal(cell.value,total/figures.length);
        assert.ok(detail.includes(total.toLocaleString('zh-CN')+'% / '+figures.length));
      }
      if(key==='最高阅读')assert.equal(cell.value,Math.max(...figures));
      if(key==='总展现')assert.equal(cell.value,figures.filter(v=>v!=null).reduce((a,b)=>a+b,0));
      const counted=cell.list.filter(row=>inNumerator(key,row)).length;
      if(inNumerator(key,cell.list[0])!==null&&cell.value!=null) {
        assert.ok(Math.abs(cell.value-counted*100/cell.list.length)<1e-9,key+' = 标着计入的 ÷ 列出来的');
        assert.equal((detail.match(/class="writer-mark">计入/g)||[]).length,counted);
      }
    }
    assert.ok(checked>60,account+' 核过 '+checked+' 格');
    // 有缺样本的写手：阅读类明细里提一句没算进来的篇数，并且能跳过去看。
    const who=model.groups.find(g=>g.m.缺样本.value>0),reads=writerDetailHtml(model,{scope:'main',writer:who.writer,key:'阅读中位数'},NOW);
    assert.match(reads,new RegExp('另有 '+who.m.缺样本.value+' 篇实发稿还没有满期样本'));
    assert.match(reads,/data-writer-jump="缺样本"/);
    // 另一个号才有的写手、对不上的格子：没有明细，不会拿别的号的稿来顶。
    assert.equal(writerDetailHtml(model,{scope:'main',writer:account==='V字'?'只在极客写的人':'待核实',key:'有效'},NOW),'');
  }
});

test('切号和迟到的回话：各号各记各的筛选；切走就收掉明细和填到一半的表单；晚回来的、点错名的回话不上屏',async()=>{
  const state={},calls=[];
  const hold=new Map();
  const request=path=>{calls.push(path);return new Promise((resolve,reject)=>hold.set(path,{resolve,reject}));};
  const row=(account,writer)=>({account,writer});
  const vPath='/review/writers?account='+encodeURIComponent('V字'),zPath='/review/writers?account='+encodeURIComponent('Z极客');
  // 先看 V字（回话很慢），马上切到 Z极客。
  const v=writerView(state,'V字');v.filters.writer='Claude';v.detail={scope:'all',key:'有效'};v.form={pgc_id:'1'};v.proof={ready:'x'};
  const slow=loadWriterRows(state,request,'V字');
  const z=writerView(state,'Z极客');
  assert.deepEqual([v.detail,v.form,v.proof],[null,null,null],'切号：上一个号点开的明细、填到一半的补充表单都收掉');
  assert.equal(v.filters.writer,'Claude','筛选留在它自己的号下面');
  assert.equal(z.filters.writer,undefined,'另一个号不带过来');
  const fast=loadWriterRows(state,request,'Z极客');
  assert.deepEqual(calls,[vPath,zPath],'每个号问自己的地址');
  hold.get(zPath).resolve({account:'Z极客',rows:[row('Z极客','反重力'),row('V字','混进来的')]});
  assert.deepEqual(await fast,{rows:[row('Z极客','反重力')]},'回话里夹着别的号的行，丢掉');
  // V字 的回话这时才到：只记在 V字 名下，不许画。
  hold.get(vPath).resolve({account:'V字',rows:[row('V字','Claude')]});
  assert.equal(await slow,null);
  assert.deepEqual(z.rows,[row('Z极客','反重力')]);
  assert.deepEqual(v.rows,[row('V字','Claude')]);
  // 切回 V字：手里有它自己的那份，先画，不用等；同一趟不重复问。
  writerView(state,'V字');
  assert.deepEqual(await loadWriterRows(state,request,'V字'),{rows:[row('V字','Claude')]});
  assert.equal(calls.length,2);
  // 复盘资料重读以后：重新问；回话点的账号不对，当作没读到，手里原来那份不动。
  writerRefresh(state);
  v.form={pgc_id:'2'};v.proof={ready:'previous'};
  writerRefresh(state,'Z极客');writerRefresh(state,'V字');
  assert.equal(v.form,null);assert.equal(v.proof,null);assert.equal(v.filters.writer,'Claude');
  const again=loadWriterRows(state,request,'V字');
  assert.equal(calls.length,3);
  hold.get(vPath).resolve({account:'Z极客',rows:[row('Z极客','反重力')]});
  assert.deepEqual(await again,{failed:true});
  assert.deepEqual(v.rows,[row('V字','Claude')]);
  // 读失败时已经切走：不打扰当前这个号。
  const broken=loadWriterRows(state,request,'V字');
  writerView(state,'Z极客');
  hold.get(vPath).reject(new Error('offline'));
  assert.equal(await broken,null);
  // 老回话（没有点名账号的旧形状）也只留当前号的行。
  writerRefresh(state);
  const old=loadWriterRows(state,request,'Z极客');
  hold.get(zPath).resolve({rows:[row('V字','Claude'),row('Z极客','Gemini网页版')]});
  assert.deepEqual(await old,{rows:[row('Z极客','Gemini网页版')]});
});

test('页面：写手排行榜和驾驶舱、文章详情用同一条账号切换；只显示六列，点名字看稿件',()=>{
  for(const account of writerAccounts) {
    const html=renderContentReviewContent({articles:[]},{account,secondary:'writers',filters:{}});
    const tabs=[...html.matchAll(/<button[^>]*data-review-account="([^"]+)"[^>]*aria-pressed="(true|false)"/g)].map(m=>[m[1],m[2]]);
    assert.deepEqual(tabs,writerAccounts.map(name=>[name,String(name===account)]),'账号条和别的页一样，选中的是当前账号');
    assert.match(html,new RegExp('data-writer-account="'+account+'"'));
    assert.match(html,new RegExp('正在读取 '+account+' 的写手排行榜'));
    const cockpit=renderContentReviewContent({articles:[]},{account,secondary:'cockpit',filters:{}});
    assert.deepEqual([...cockpit.matchAll(/data-review-account="([^"]+)"/g)].map(m=>m[1]),writerAccounts);
  }
  assert.deepEqual(writerLead,['阅读中位数','爆文率%','扑文率%']);
  const rows=[{account:'V字',writer:'Claude',time:'2026-12-20 10:00',delivery:'2026-12-20',sample:{reads:10,impressions:100,likes:1,comments:0,age_hours:30},risks:null}];
  const model=writerBoardModel(rows,'V字',{...writerDefaults(new Date('2026-12-24T00:00:00Z'))}),view=writerView({},'V字');
  const closed=writerBoardHtml(model,view,[]);
  assert.doesNotMatch(closed,/class="writer-all"/);
  view.open.add(JSON.stringify(['main','Claude','']));view.sections.add('proof');
  const links=[],open=writerBoardHtml(model,view,links);
  const keys=links.filter(link=>link.scope==='main').map(link=>link.key);
  assert.deepEqual(keys,['全部稿件']);
  assert.deepEqual([...closed.matchAll(/<th scope="col"[^>]*>([^<]+)<\/th>/g)].map(m=>m[1]),
    ['名次','写手','有效篇数','阅读中位数','爆文率','扑文率']);
  assert.doesNotMatch(closed,/全部指标|交叉比较|改稿与审稿|平台风险记录|筛选与排序|data-writer-form|writer-highlight/);
  assert.match(closed,/name="range"/);
  assert.match(closed,/有效稿满 10 篇/);
  assert.doesNotMatch(open.split('<dialog')[0],/data-writer-form|全部指标/);
  assert.match(open,/<dialog class="writer-detail"/);
  assert.match(open,/补到 <strong>V字<\/strong> 名下/);
  assert.match(open,/<input type="hidden" name="account" value="V字">/);
});

test('中位数并列第一后排第三，样本不足和待核实排在末尾且无名次',()=>{
  const make=(writer,n,reads)=>Array.from({length:n},(_,i)=>({account:'V字',writer,time:'2026-12-20 10:00',
    sample:{reads,age_hours:25},verdict:i<2?'爆':'中',risks:null}));
  const rows=[...make('甲',10,1234),...make('乙',10,1234),...make('丙',10,0),...make('丁',9,9000),...make('待核实',12,9999)];
  const show=(filters={},expanded=false)=>{
    const view=writerView({},'V字',new Date('2026-12-24T00:00:00Z'));
    if(expanded)view.sections.add('unranked');
    return writerBoardHtml(writerBoardModel(rows,'V字',{...view.filters,...filters}),view);
  };
  const html=show();
  assert.equal((html.match(/<tr class="is-first">\s*<td>1<\/td>/g)||[]).length,2);
  assert.match(html,/<td>3<\/td>/);
  assert.equal((html.match(/<td data-title="有效">10<\/td>/g)||[]).length,3);
  assert.match(html,/>20%<\/td>/);
  assert.equal((html.match(/class="is-unranked"/g)||[]).length,2);
  assert.equal((html.match(/aria-label="未参评"/g)||[]).length,2);
  assert.match(html,/主笔待核实/);
  assert.match(html,/有效稿不足 10 篇/);
  assert.ok(html.indexOf('>丙</button>')<html.indexOf('>丁</button>'));
  assert.ok(html.indexOf('>丙</button>')<html.indexOf('>待核实</button>'));
  assert.match(show({writer:'甲'}),/is-first/);
  assert.doesNotMatch(show({writer:'丁'}),/is-first/);
  assert.equal(show({},true),html);
  for(const filters of [{sort:'最高阅读'},{direction:1},{writer:'待核实'}])assert.doesNotMatch(show(filters),/is-first/);
});
