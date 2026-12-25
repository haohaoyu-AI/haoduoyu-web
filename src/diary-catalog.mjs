// 日记目录换过就换一个版本号，并记下最近几次各动了哪几篇。手机带着手上的版本号来问，只回变了的那几篇，
// 不用每次把两千多行重读一遍。和撤下回执放在同一张表里，不加新表；恢复老备份后对不上版本号，手机就整份重取。
// （从 drive-archive.mjs 原样搬出来，每日录音整理挂上结果时也要换版本号。）
export const catalogActor='drive-archive-catalog',catalogKept=90;
// 旧版网站放日记、撤日记时不会换版本号。退回旧版后再升上来，把这个数字加一，所有手机就会整份重取。
// 2（2026-12-17）：内容指纹多了整理版长度的后缀。
// 3（2026-12-25）：内容指纹增加修订号后缀（$.rev），支持按处修正错词与覆盖录音总结刷新目录，回退旧版时手机整份重取。
export const catalogEdition='3';
// 手机拿来比对的内容指纹：正文指纹的前 16 位；挂上了每日录音整理版或做过错词修正/重写总结的，再加上整理版长度和修订号（变了就重取）。
export const diaryMark="substr(fingerprint,1,16)||coalesce('.'||length(organized)||coalesce('.'||CASE WHEN json_valid(organized) THEN json_extract(organized,'$.rev') END,''),'')";
export async function catalogState(store) {
  const row=await store.get("SELECT response_json FROM idempotency WHERE actor=? AND key='diary'",catalogActor);
  return row?JSON.parse(row.response_json):{version:'0',changes:[]};
}
export async function touchCatalog(store,ids) {
  const prior=await catalogState(store),changes=[...prior.changes,{from:prior.version,ids}];
  while(changes.reduce((sum,change)=>sum+change.ids.length,0)>catalogKept)changes.shift();
  store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,'diary','',?,200,?)
    ON CONFLICT(actor,key) DO UPDATE SET response_json=excluded.response_json,created_at=excluded.created_at`,
    catalogActor,JSON.stringify({version:crypto.randomUUID(),changes}),new Date().toISOString());
}
