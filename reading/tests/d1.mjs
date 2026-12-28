// 用正式的建表语句搭一个本机假 D1，batch 按事务走。全是合成数据。
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';

const schema=readFileSync(new URL('../../drizzle/0000_lively_stellaris.sql',import.meta.url),'utf8').split('--> statement-breakpoint');
export function database(){
  const db=new DatabaseSync(':memory:');
  for(const sql of schema)if(/matrix_(idempotency|control|audit)`/.test(sql.slice(0,90)))db.exec(sql);
  db.exec('INSERT INTO matrix_control(id,initialized,revision) VALUES(1,1,1)');
  const run=(sql,args)=>{const s=db.prepare(sql);return s.columns().length?s.all(...args):(s.run(...args),[]);};
  const make=(sql,args=[])=>({bind:(...next)=>make(sql,next),all:async()=>({results:run(sql,args)}),first:async()=>run(sql,args)[0]??null,
    run:async()=>{run(sql,args);return {};},now:()=>run(sql,args)});
  return {raw:db,prepare:sql=>make(sql),batch:async list=>{
    db.exec('BEGIN');
    try{const out=list.map(s=>({results:s.now()}));db.exec('COMMIT');return out;}catch(error){db.exec('ROLLBACK');throw error;}
  }};
}
