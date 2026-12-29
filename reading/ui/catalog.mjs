import {button,el} from './common.mjs';
const labels={wikisource:'维基文库',openlibrary:'开放图书馆'};
function link(title,url){
  const a=el('a',title);
  a.href=url;
  a.target='_blank';
  a.rel='noopener noreferrer';
  return a;
}
export function discover({ui,remote,query='',finder}){
  const form=el('form',null,'series-form'),input=el('input'),go=el('button','搜索','primary'),
    state=el('p',null,'muted'),results=el('div',null,'catalog-list'),other=el('div',null,'catalog-more');
  const panel=ui.$('panel');
  let pending;
  input.maxLength=80;
  input.placeholder='搜书名或作者';
  input.setAttribute('aria-label','搜新书的书名或作者');
  input.value=query.trim().slice(0,80);
  go.type='submit';
  form.append(input,go);
  state.setAttribute('role','status');
  const stop=()=>{pending?.abort();pending=null;};
  panel.addEventListener('close',stop,{once:true});
  form.onsubmit=async e=>{
    e.preventDefault();
    const q=input.value.trim();
    if(!q){input.focus();return;}
    stop();
    const token=pending=new AbortController();
    const key=encodeURIComponent(q);
    results.replaceChildren();
    other.replaceChildren(link('维基文库 ↗','https://zh.wikisource.org/w/index.php?search='+key),
      link('开放图书馆 ↗','https://openlibrary.org/search?q='+key),
      link('古登堡计划 ↗','https://www.gutenberg.org/ebooks/search/?query='+key));
    state.textContent='正在查书目…';
    try{
      const data=await remote('catalog',{method:'PUT',signal:token.signal,body:JSON.stringify({q})});
      if(pending!==token||!panel.open||!form.isConnected)return;
      for(const book of data.books){
        const href=book.via==='wikisource'&&/^\d+$/.test(book.id)?'https://zh.wikisource.org/?curid='+book.id:
          book.via==='openlibrary'&&/^OL\d+W$/.test(book.id)?'https://openlibrary.org/works/'+book.id:'';
        if(!href)continue;
        const row=link('',href);
        row.append(el('strong',book.title),el('small',[book.author,book.year,labels[book.via]+' ↗'].filter(Boolean).join(' · ')));
        results.append(row);
      }
      state.textContent=data.down.length?data.down.map(site=>labels[site]).join('、')+'暂时连不上，可直接去下方网站查找。':
        results.childElementCount?'':'没查到匹配的书，试试只输入书名。';
    }catch{if(pending===token)state.textContent='书目服务暂时不可用，可直接去下方网站查找。';}
  };
  const nodes=[form,state,results,other];
  if(finder){
    const requests=button('查看找书请求',()=>{stop();finder.open(input.value.trim());},'text-button');
    const hint=()=>{requests.textContent=input.value.trim()?'交给小书童排队查找':'查看找书请求';};
    input.addEventListener('input',hint);hint();
    nodes.push(requests);
  }
  ui.panel('搜新书',...nodes);
  state.textContent='搜索词只在提交时发到维基文库和开放图书馆。点结果前往来源网站。';
  input.focus();
}
