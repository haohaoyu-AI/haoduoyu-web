// 聊天里没有打开书。只读当前账号的书架，按文件指纹确认本机或云盘原件。
import {buildShelf} from './shelf.mjs';
import {fileID,openStore} from './store.mjs';
import {parseCitations,verifiedCitations} from '../citations.mjs';

export async function checkBookCitations(texts,signal){
  let scope;
  const get=async path=>{
    const response=await fetch('/api/reading/'+path,{signal,credentials:'same-origin',cache:'no-store',
      headers:scope?{'X-Reading-Owner':scope}:{}});
    if(!response.ok)throw new Error('书房暂时不可用');
    return response;
  };
  const session=await (await get('session')).json();
  scope=session.scope;
  if(!scope)return new Map();
  const store=await openStore(scope),verified=new Map();
  try{
    const drive=session.drive?(await (await get('drive')).json()).books:[];
    const shelf=buildShelf({local:await store.get('books'),meta:await store.get('prefs','meta'),drive});
    const groups=new Map();
    for(const text of texts){
      const title=parseCitations(text)?.sources.get('[1]')?.title;
      if(!title)continue;
      const matches=shelf.filter(b=>b.title===title||b.titles?.includes(title));
      if(matches.length!==1)continue;
      const [book]=matches;
      if(!groups.has(book))groups.set(book,[]);
      groups.get(book).push(text);
    }
    for(const [book,answers] of groups){
      if(signal.aborted)break;
      let doc;
      try{
        if(!['txt','epub'].includes(book.format)||book.size>128*1024*1024)continue;
        const blob=await store.get('blobs',book.id)||book.cloud&&await (await get('drive/'+book.id)).blob();
        if(!blob||await fileID(blob)!==book.id)continue;
        const {openDocument}=await import('../formats/index.mjs');
        doc=await openDocument(blob,{name:book.title+'.'+book.format,signal});
        for(const text of answers){
          const found=verifiedCitations(text,book,doc.chapters);
          if(found)verified.set(text,found);
        }
      }catch{/* 原件不可用时保留文字。 */}finally{doc?.close?.();}
    }
    return verified;
  }finally{store.close();}
}
