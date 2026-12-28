// 改词历史的旧行瘦身：把「每一版都存整篇」改写成「第一版存整篇，之后只存改动处」（格式见 docs/text-revisions.md）。
// 三种做法：check 只看不改；compact 改写旧行；restore 原样变回每版整篇。可以随时停、重复跑，已经改好的会跳过。
// 只改写内容，不删任何一版。每行改之前先在内存里推出整篇，逐字相同、哈希相同、还能逐字节变回原样，才改；有一条不满足就原样保留。
// 任意几行改了、几行没改，历史都读得出来，所以中途停下没有关系，也不必和网站的写入排队。
// 仓库和运行记录是公开的：只打印条数和大小，不打印编号、日期和任何文字。
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {call,database} from './site-login-keys.mjs';
import {resolveRevisions} from '../../src/text-replace.mjs';

export const MODES=Object.freeze(['check','compact','restore']);
const READ_BYTES=4_000_000;
// 新格式随 #577 合并上线的时刻。只碰这之前写的行：它们原来全是整篇，所以 restore 只补回压缩过的，不会把后来新写的也撑成整篇。
export const BEFORE='2026-12-28T07:20:33.000Z';
const swap=(item,from,to,value)=>Object.fromEntries(Object.entries(item).map(([key,old])=>key===from?[to,value]:[key,old]));
const light=item=>swap(item,'previous_text','previous_text_from',item.rev-1);
const whole=(item,text)=>swap(item,'previous_text_from','previous_text',text);

/** rows 是同一条原文从第一版起的所有版本。返回要改写的行（from、to 都是整行内容）和各类保留了几行。 */
export function planRows(rows,mode) {
  const items=rows.map(row=>JSON.parse(row.response_json)),texts=resolveRevisions(items),updates=[],kept={};
  const keep=why=>{kept[why]=(kept[why]??0)+1;};
  let archived=false;
  for(const [i,item] of items.entries()) {
    const row=rows[i],full=typeof item.previous_text==='string',text=texts[i];
    const firstArchived=item.kind==='recording'&&item.drive_state==='done'&&!archived;
    archived||=firstArchived;
    if(full===(mode==='restore'))continue;
    if(!(item.edited_at<BEFORE)){keep('recent');continue;}
    if(text===null||row.request_hash!==item.new_hash||Number(row.key.slice(-6))!==item.rev){keep('unverified');continue;}
    let to;
    if(mode==='restore')to=whole(item,text);
    else {
      if(i===0){keep('first');continue;}
      // 每日接回直接取归档后第一版的整篇，留着。
      if(firstArchived){keep('archived');continue;}
      to=light(item);
      const last=items[i-1];
      // 只拿上一版的整篇去推，得到的必须和库里存的逐字相同。
      if(texts[i-1]===null||resolveRevisions([{...last,previous_text:texts[i-1]},to])[1]!==item.previous_text){keep('gap');continue;}
    }
    const json=JSON.stringify(to),back=mode==='restore'?light(JSON.parse(json)):whole(JSON.parse(json),text);
    if(JSON.stringify(back)!==row.response_json){keep('shape');continue;}
    updates.push({key:row.key,from:row.response_json,to:json});
  }
  // 全部改完以后再从头推一遍，每一版都得和现在读到的一样。
  const changed=new Map(updates.map(item=>[item.key,item.to]));
  const after=resolveRevisions(rows.map(row=>JSON.parse(changed.get(row.key)??row.response_json)));
  if(after.some((text,i)=>text!==texts[i]))throw new Error('PLAN_MISMATCH');
  return {updates,kept,texts};
}

/** query(sql,params) 返回 {results,meta}。maxRows 是这一次最多改几行，readBytes 是一次最多取回多少（单行更大时只取那一行）。 */
export async function run(query,{mode='check',maxRows=200,readBytes=READ_BYTES}={}) {
  if(!MODES.includes(mode))throw new Error('MODE');
  if(!Number.isInteger(maxRows)||maxRows<1||maxRows>5000)throw new Error('MAX_ROWS');
  const range="actor=? AND key>=? AND key<=?";
  const list=(await query(`SELECT actor,key,octet_length(response_json) AS bytes,
    instr(substr(response_json,1,600),'"previous_text":')>0 AS whole FROM matrix_idempotency
    WHERE actor>='diary-input:' AND actor<'diary-input;' AND key>='orig-rev:' AND key<'orig-rev;' ORDER BY actor,key`,[])).results;
  const groups=new Map();
  for(const row of list) {
    const id=row.actor+' '+row.key.slice(0,-7);
    groups.set(id,[...(groups.get(id)??[]),row]);
  }
  const total={mode,texts:groups.size,rows:list.length,bytes_before:list.reduce((sum,row)=>sum+row.bytes,0),rows_changed:0,bytes_saved:0,kept:{},more:false,
    ...(mode==='check'?{unreadable:0}:{})};
  const readGroup=async group=>{
    const rows=[];
    for(let i=0;i<group.length;) {
      let end=i,size=0;
      do size+=group[end++].bytes;while(end<group.length&&size+group[end].bytes<=readBytes);
      rows.push(...(await query(`SELECT key,request_hash,response_json FROM matrix_idempotency WHERE ${range} ORDER BY key`,[group[i].actor,group[i].key,group[end-1].key])).results);
      i=end;
    }
    if(rows.length!==group.length)throw new Error('ROWS_CHANGED');
    return rows;
  };
  const write=async(actor,key,from,to)=>{
    const {meta}=await query('UPDATE matrix_idempotency SET response_json=? WHERE actor=? AND key=? AND response_json=?',[to,actor,key,from]);
    if(meta?.changes===1)return;
    // 可能是上一次请求其实成功了，只是没收到回话。
    const [now]=(await query('SELECT response_json FROM matrix_idempotency WHERE actor=? AND key=?',[actor,key])).results;
    if(now?.response_json!==to)throw new Error('ROW_CHANGED');
  };
  for(const group of groups.values()) {
    const wholes=group.filter(row=>row.whole).length;
    // check 每条都读，顺便数有几版推不出整篇，压缩前后都能拿来验收。
    if(mode==='restore'&&wholes===group.length||mode==='compact'&&wholes<2)continue;
    if(mode!=='check'&&total.rows_changed>=maxRows){total.more=true;break;}
    const actor=group[0].actor,plan=planRows(await readGroup(group),mode==='restore'?'restore':'compact');
    if(mode==='check')total.unreadable+=plan.texts.filter(text=>text===null).length;
    for(const [why,n] of Object.entries(plan.kept))total.kept[why]=(total.kept[why]??0)+n;
    const updates=mode==='check'?plan.updates:plan.updates.slice(0,maxRows-total.rows_changed);
    if(updates.length<plan.updates.length)total.more=true;
    if(mode!=='check'&&updates.length) {
      for(const item of updates) {
        await write(actor,item.key,item.from,item.to);
        // 读回来时按改后的大小分批，还原后变大的行不会一次取太多。
        group.find(row=>row.key===item.key).bytes=Buffer.byteLength(item.to);
      }
      // 写完读回来再推一遍；有一版不对，就把这条原文刚改的行全部放回去并停下。
      const texts=resolveRevisions((await readGroup(group)).map(row=>JSON.parse(row.response_json)));
      if(texts.some((text,i)=>text!==plan.texts[i])) {
        for(const item of updates)await write(actor,item.key,item.to,item.from);
        throw new Error('VERIFY_FAILED_AND_UNDONE');
      }
    }
    total.rows_changed+=updates.length;
    total.bytes_saved+=updates.reduce((sum,item)=>sum+Buffer.byteLength(item.from)-Buffer.byteLength(item.to),0);
  }
  return total;
}

// 线上正在跑的代码得读得懂新格式，才许改写。
async function readerIsLive(token,account,worker) {
  const deployments=await call(token,`/accounts/${account}/workers/scripts/${worker}/deployments?per_page=1`);
  const versions=deployments?.deployments?.[0]?.versions||[];
  if(versions.length!==1)throw new Error('ACTIVE_VERSION');
  const version=await call(token,`/accounts/${account}/workers/scripts/${worker}/versions/${versions[0].version_id}`);
  const commit=version?.annotations?.['workers/commit_sha'];
  if(!/^[a-f0-9]{40}$/.test(commit||''))throw new Error('ACTIVE_COMMIT');
  const source=execFileSync('git',['show',commit+':src/text-replace.mjs'],{encoding:'utf8',maxBuffer:4_000_000});
  if(!source.includes('export function resolveRevisions('))throw new Error('READER_NOT_LIVE');
}

async function main() {
  const env=process.env,out=line=>console.log(JSON.stringify(line));
  const token=env.CLOUDFLARE_API_TOKEN||'',account=env.CLOUDFLARE_ACCOUNT_ID||'',worker=env.CLOUDFLARE_WORKER_NAME||'';
  try {
    if(!token||!/^[a-f0-9]{32}$/.test(account)||!/^[A-Za-z0-9_-]+$/.test(worker))throw new Error('CONFIGURATION');
    const inputs=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH||'','utf8')).inputs||{},mode=inputs.mode||'check';
    if(mode==='compact')await readerIsLive(token,account,worker);
    const path=await database(token,account,worker);
    let last=0;
    const query=async(sql,params)=>{
      for(let attempt=1;;attempt++) {
        // Cloudflare 接口每 5 分钟最多 1200 次请求。
        await sleep(Math.max(0,last+270-Date.now()));last=Date.now();
        try {return (await call(token,path,{method:'POST',body:JSON.stringify({sql,params})}))[0];}
        catch(error) {if(attempt>=4||!/^CLOUDFLARE_(429|5\d\d)$/.test(error.message))throw error;await sleep(attempt*5000);}
      }
    };
    out({ok:true,...await run(query,{mode,maxRows:Number(inputs.max_rows||200)})});
  } catch(error) {
    // 只认自己写的和 Cloudflare 的错误代号，别的一律不带原话。
    out({ok:false,code:/^[A-Z][A-Z0-9_]{2,40}$/.test(error?.message||'')?error.message:'UNEXPECTED',...(error?.codes?.length?{cloudflare:error.codes}:{})});
    process.exitCode=1;
  }
}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href)await main();
