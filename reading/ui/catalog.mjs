import {button,el} from './common.mjs';

const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu,'');
const ERROR_TEXT={
  QUOTA_EXHAUSTED:'今日 Z-Library 下载额度已用完，明天再试。',
  ZLIB_AUTH_REQUIRED:'Z-Library 登录态已过期，请先在授权服务端重新登录。',
  ZLIB_UNAVAILABLE:'Z-Library 找书服务暂时连不上，请稍后再试。',
};

function findOwned(book,shelf) {
  if(!Array.isArray(shelf)||!shelf.length)return null;
  const zid='zlib:'+book.id;
  const exact=shelf.find(b=>b.id===zid||b.zlibId===book.id);
  if(exact)return exact;
  const t=norm(book.title),a=norm(book.author);
  if(!t)return null;
  return shelf.find(b=>{
    if(norm(b.title)!==t)return false;
    return !a||!b.author||norm(b.author).includes(a)||a.includes(norm(b.author));
  })||null;
}

function decodeBase64(b64) {
  const bin=atob(b64),out=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);
  return out;
}

export function discover({ui,remote,query='',finder,getShelf=()=>[],openBook,onSaved}) {
  const panel=ui.$('panel');
  const form=el('form',null,'series-form zlib-search-form');
  const input=el('input');
  input.type='search';
  input.maxLength=80;
  input.placeholder='书名或作者';
  input.setAttribute('aria-label','书名或作者');
  input.value=query.trim().slice(0,80);
  const go=el('button','搜索','primary');
  go.type='submit';
  form.append(input,go);

  const filters=el('div',null,'zlib-filters');
  const langSel=el('select');
  langSel.setAttribute('aria-label','语言');
  for(const [val,label] of [['','全部语言'],['中文','中文'],['英文','英文']]) {
    const opt=el('option',label);opt.value=val;langSel.append(opt);
  }
  const extSel=el('select');
  extSel.setAttribute('aria-label','格式');
  for(const [val,label] of [['','全部格式'],['epub','EPUB'],['pdf','PDF'],['mobi','MOBI']]) {
    const opt=el('option',label);opt.value=val;extSel.append(opt);
  }
  const badge=el('small','Z-Library','muted zlib-badge');
  filters.append(langSel,extSel,badge);

  const state=el('p',null,'muted zlib-state');
  state.setAttribute('role','status');
  const results=el('div',null,'catalog-list zlib-results');

  let pending=null,lastBooks=[];
  const savedMap=new Map();
  const stop=()=>{pending?.abort();pending=null;};
  panel.addEventListener('close',stop,{once:true});

  function render() {
    const shelf=getShelf();
    results.replaceChildren();
    if(!lastBooks.length)return;
    results.append(el('small',`匹配 ${lastBooks.length} 个版本`,'muted'));
    for(const book of lastBooks) {
      const owned=savedMap.get(book.id)||findOwned(book,shelf);
      const row=el('div',null,'zlib-item');
      const info=el('div',null,'zlib-info');
      info.append(
        el('strong',book.title),
        el('small',[book.author,book.year].filter(Boolean).join(' · '),'muted'),
        el('small',[book.language,book.format,book.size].filter(Boolean).join(' · '),'muted'),
      );
      const act=button(owned?'打开阅读':'存入书房',async()=>{
        if(owned) {
          panel.close();
          if(openBook)await openBook(owned);
          return;
        }
        act.disabled=true;
        act.textContent='正在存入…';
        try {
          const res=await remote('catalog',{method:'POST',body:JSON.stringify({
            id:book.id,title:book.title,author:book.author,format:book.format,
          })});
          if(!res?.book?.contentBase64)throw new Error('DOWNLOAD_FAILED');
          const bytes=decodeBase64(res.book.contentBase64);
          const imported=onSaved?await onSaved({...res.book,bytes}):res.book;
          savedMap.set(book.id,imported||res.book);
          state.textContent=`《${book.title}》已存入书房`;
          render();
        } catch(err) {
          act.disabled=false;
          act.textContent='存入书房';
          state.textContent=ERROR_TEXT[err?.code]||ERROR_TEXT[err?.message]||'存入书房失败，请稍后再试。';
        }
      },owned?'line':'primary');
      row.append(info,act);
      results.append(row);
    }
  }

  async function runSearch() {
    const q=input.value.trim();
    if(!q){input.focus();return;}
    stop();
    const token=pending=new AbortController();
    lastBooks=[];
    results.replaceChildren();
    state.textContent='正在从 Z-Library 搜索…';
    try {
      const data=await remote('catalog',{
        method:'PUT',
        signal:token.signal,
        body:JSON.stringify({q,lang:langSel.value,ext:extSel.value}),
      });
      if(pending!==token||!panel.open||!form.isConnected)return;
      lastBooks=Array.isArray(data?.books)?data.books:[];
      if(!lastBooks.length) {
        state.textContent='没有找到匹配的书，试试换个书名或放宽筛选。';
        return;
      }
      state.textContent='';
      render();
    } catch(err) {
      if(pending!==token)return;
      state.textContent=ERROR_TEXT[err?.code]||'Z-Library 找书服务暂时连不上，请稍后再试。';
    }
  }

  form.onsubmit=e=>{e.preventDefault();void runSearch();};
  langSel.onchange=()=>{if(input.value.trim())void runSearch();};
  extSel.onchange=()=>{if(input.value.trim())void runSearch();};

  const nodes=[form,filters,state,results];
  if(finder) {
    const requests=button('查看找书请求',()=>{stop();finder.open(input.value.trim());},'text-button');
    nodes.push(requests);
  }
  ui.panel('搜新书',...nodes);
  state.textContent='仅通过授权服务端搜索 Z-Library，不暴露账号凭据。';
  input.focus();
  if(input.value.trim())void runSearch();
}
