// 封面按先后找四处：微信读书里对得上的那张 → 东京核对过的地址（covers.json） → 书里自带的 → 都没有就留着站内画的书皮。
// 进度并到哪一条是另一回事：核对过的是别的一条，或者是本人为了接进度手动合的，微信读书那张就排到最后。
// 只为看得见的卡片取，一次三张，滚走就不取了。取到的缩小存在本机，下次直接用；坏地址记下来，过几天再试。
import {sizeOf,tooBig} from '../formats/image.mjs';

const days=86400000,rule=1;       // rule：认封面的规则改了就加一，说过「没有」的书会重看一遍
const widest=420,shelfShape=5/7;
// 微信读书给导入的书配的通用底图，上面没有书名，不如站内的书皮。
const usable=url=>typeof url==='string'&&/^https?:\/\//.test(url)&&url.length<=220&&!url.includes('/book_cover_default')?url:'';

// covers.json 是从云盘读来的，格式对不上的一律当作没有。
const kind='haoduoyu-reading-covers',bookId=/^local-[0-9a-f]{64}$/,readId=/^[\w-]{1,80}$/;
const plainObject=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
/** 收下 covers.json，只留用得着的两块。sure 是真的由核对工具写的，里面说的「同一版、另一版」才作数。 */
export function readTable(value){
  const {kind:name,version,books,reads}=plainObject(value);
  return {sure:name===kind&&version===1,books:plainObject(books),reads:plainObject(reads)};
}
/** 看图核对的结果，书架用它决定能不能自动合。Map：书编号 → {read 同一版的那条,skip 另一版的那条}。 */
export function verdicts(table){
  const out=new Map(),idOf=value=>['string','number'].includes(typeof value)&&readId.test(value)?String(value):'';
  if(table?.sure!==true)return out;
  for(const [id,row] of Object.entries(plainObject(table.books))){
    if(!bookId.test(id))continue;
    // only 写着 cover 的，只是封面不用那一张，书还是同一本，合不合照书名作者来。
    const {read,skip,only}=plainObject(row),away=only==='cover'?'':idOf(skip),same=idOf(read);
    if(away||same&&same!==away)out.set(id,{...(away?{skip:away}:{}),...(same&&same!==away?{read:same}:{})});
  }
  return out;
}

/** 这本书依次去哪几处找。空串代表书里自带的那张。known 是 covers.json 的内容。 */
export function places(book,known={}){
  const read=book.read,id=String(read?.id||''),own=plainObject(known.books?.[book.id]),proved=String(own.read||''),out=[];
  // 名字对得上、版本其实不同的，东京看图核对过，会写明别用哪一条的封面。no 是主人看过图否掉的，可能不止一条。
  const denied=[own.skip,...Array.isArray(own.no)?own.no:[]].map(String),away=read&&!denied.includes(id)?usable(known.reads?.[id])||usable(read.cover):'';
  // 这几种先看手头这一份，免得配错版本：自己传进微信读书的书（CB_ 开头，书名常漏写「完全版」）；
  // 核对过的同一版是另外一条；没核对过、由本人点的合并。
  const late=!book.bodyless&&(/^CB_/.test(id)||proved&&proved!==id||book.chosen&&proved!==id);
  if(away&&!late)out.push(away);
  if(usable(own.url))out.push(own.url);
  if(!book.bodyless)out.push('');
  if(away&&late)out.push(away);
  return [...new Set(out)];
}
// 画好的一张图是不是像封面。几乎一个颜色的是空白页；没标明是封面的那些，大片留白多半是书名页或正文。
export function plausible(pixels,sure){
  let white=0,sum=0,square=0;
  const count=pixels.length/4;
  for(let i=0;i<pixels.length;i+=4){
    const [r,g,b]=[pixels[i],pixels[i+1],pixels[i+2]],light=(r*3+g*6+b)/10;
    if(r>236&&g>236&&b>236)white++;
    sum+=light;square+=light*light;
  }
  const spread=Math.sqrt(Math.max(0,square/count-(sum/count)**2));
  return spread>4&&(sure||white/count<.6);
}
const toData=blob=>new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve(reader.result);
  reader.onerror=()=>reject(reader.error);
  reader.readAsDataURL(blob);
});
// 解不开、像空白页的返回空串。原图不大就原样留，大的缩到书架够用。
async function tidy(blob,sure){
  let bitmap;
  try{
    if(tooBig(sizeOf(new Uint8Array(await blob.arrayBuffer()))))return '';
    bitmap=await createImageBitmap(blob);
  }catch{return '';}
  try{
    const {width,height}=bitmap;
    if(width<40||height<40)return '';
    const canvas=document.createElement('canvas'),wide=Math.min(widest,width);
    canvas.width=wide;canvas.height=Math.max(1,Math.round(wide*height/width));
    const pen=canvas.getContext('2d',{willReadFrequently:true});
    pen.imageSmoothingQuality='high';
    pen.fillStyle='#fff';
    pen.fillRect(0,0,canvas.width,canvas.height);
    pen.drawImage(bitmap,0,0,canvas.width,canvas.height);
    return await keepIfGood(canvas,sure,blob.size<=90000&&width<=widest*1.5?blob:null);
  }finally{bitmap.close();}
}
async function keepIfGood(canvas,sure,original){
  const good=plausible(canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data,sure);
  const data=!good?'':original?await toData(original):canvas.toDataURL('image/jpeg',.82);
  canvas.width=canvas.height=0;
  return /^data:image\//.test(data)?data:'';
}

/** range(书,signal) 给出按段取这本书的函数。返回 cover(书,书皮)：有封面就换上，没有就什么也不动。 */
export function createCovers({store,request,range,signal}){
  const found=new Map();            // 找过的结果，空串是这几处都没有
  const jobs=new Map(),spots=new WeakMap(),seen=new Set(),tired=new Set();
  let known={},busy=0,open,told=false;       // told：有核对表了，或者问过、知道没有
  const queue=[];
  const settled=new Promise(resolve=>{open=resolve;});       // 云盘清单看过一遍，才去书里翻封面
  const encode=url=>btoa(url).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
  const get=key=>store.get('prefs',key).catch(()=>null);
  const put=(key,value)=>store.put([['prefs',key,value]]).catch(()=>{});

  // 真正去取图的，同时最多三张。翻本机存着的不用排队。
  async function lane(stop,work){
    if(busy>=3)await new Promise(resolve=>queue.push(resolve));
    else busy++;
    try{stop.throwIfAborted();return await work();}
    finally{
      const next=queue.shift();
      if(next)next();
      else busy--;
    }
  }
  async function fromAddress(url,stop){
    const saved=await get('cover:'+url);
    if(saved)return saved;
    const bad=await get('cover-bad:'+url);
    if(bad&&Math.abs(Date.now()-bad)<3*days)return '';
    let data=null;
    // 404 和 502 是这个地址给不出图；别的多半是一时没连上，不记，下次打开再试。
    try{data=await lane(stop,()=>request('cover/'+encode(url),{signal:stop},async response=>response.ok?tidy(await response.blob(),true):[404,502].includes(response.status)?'':null));}
    catch{stop.throwIfAborted();}
    if(data===null)return null;
    await (data?put('cover:'+url,data):put('cover-bad:'+url,Date.now()));
    return data;
  }
  async function fromBook(book,stop){
    const key='cover:own:'+book.id,saved=await get(key);
    if(typeof saved==='string')return saved;
    if(saved?.none===rule||book.format!=='epub')return '';
    await settled;
    const blob=await store.get('blobs',book.id).catch(()=>null);
    if(!blob&&!book.cloud)return '';
    const take=blob?async(from,to)=>new Uint8Array(await blob.slice(from,to+1).arrayBuffer()):range(book,stop);
    let data;
    try{
      data=await lane(stop,async()=>{
        const {epubCover}=await import('../formats/cover.mjs'),image=await epubCover(take,blob?.size||book.size,stop);
        return image?tidy(new Blob([image.bytes],{type:image.type}),image.sure):'';
      });
    }catch{stop.throwIfAborted();return null;}
    await put(key,data||{none:rule});
    return data;
  }
  // 有一处是「没取到」而不是「没有」时，这次先不下结论，也不反复去试。
  async function find(book,stop){
    let missed=false;
    for(const place of places(book,known)){
      stop.throwIfAborted();
      const data=await (place?fromAddress(place,stop):fromBook(book,stop));
      if(data)return data;
      missed||=data===null;
    }
    return missed?null:'';
  }
  function paint(jacket,data){
    if(jacket.querySelector('.cover'))return;
    const image=new Image();
    image.alt='';
    image.className='cover';
    const show=()=>{
      // 比例和书皮差不多就铺满；差得多就让书皮跟着封面的样子变，图不拉伸，也不裁掉边上的书名。
      const shape=Math.min(1.25,Math.max(.5,image.naturalWidth/image.naturalHeight));
      if(Math.abs(shape/shelfShape-1)>.03){
        jacket.style.setProperty('--shape',String(shape));
        jacket.style.setProperty('--wide',Math.min(100,100*shape/shelfShape)+'%');
        jacket.style.setProperty('--drop',Math.max(0,100/shelfShape-100/shape)+'%');
        jacket.classList.add('shaped');
      }
      jacket.classList.add('real');
    };
    image.onload=show;
    image.onerror=()=>image.remove();
    image.src=data;
    if(image.complete&&image.naturalWidth)show();
    jacket.append(image);
  }
  function done(jacket,data){
    if(data)paint(jacket,data);
    watcher.unobserve(jacket);
    seen.delete(jacket);
  }
  const keyOf=book=>[book.id,...places(book,known)].join('\n');
  async function run(key,job){
    try{
      const data=await find(job.book,job.controller.signal);
      if(data===null)tired.add(key);
      else{
        found.set(key,data);
        for(const jacket of job.jackets)done(jacket,data);
      }
    }catch{if(!job.controller.signal.aborted)tired.add(key);}
    finally{if(jobs.get(key)===job)jobs.delete(key);}
  }
  function want(jacket){
    const book=spots.get(jacket),key=book&&keyOf(book);
    if(!book||signal.aborted||tired.has(key))return;
    // 这台还没拿到过核对表，先等一等，免得闪出一张说好不用的。表到了、没取到、没有表，都会再来一次。
    if(!told&&key.includes('\nhttp'))return;
    if(found.has(key))return done(jacket,found.get(key));
    const old=jobs.get(key);
    if(old){old.jackets.add(jacket);return;}
    const job={book,jackets:new Set([jacket]),controller:new AbortController()};
    jobs.set(key,job);
    void run(key,job);
  }
  function drop(jacket){
    for(const [key,job] of jobs)if(job.jackets.delete(jacket)&&!job.jackets.size){
      job.controller.abort();
      jobs.delete(key);
    }
  }
  // 书架重画时，旧卡片离开和新卡片出现是同一批消息。先接上新的再放掉旧的，正在取的就不会白取。
  // 同一张卡片在一批里可能来两条，以后一条为准。
  const watcher=new IntersectionObserver(entries=>{
    const last=new Map(entries.map(({target,isIntersecting})=>[target,isIntersecting]));
    for(const [target,here] of last)if(here){seen.add(target);want(target);}
    for(const [target,here] of last)if(!here){seen.delete(target);drop(target);}
  },{rootMargin:'240px 0px',scrollMargin:'240px 0px'});
  signal.addEventListener('abort',()=>{
    watcher.disconnect();
    for(const job of jobs.values())job.controller.abort();
    jobs.clear();
  },{once:true});
  function cover(book,jacket){
    const data=found.get(keyOf(book));
    if(data)return paint(jacket,data);
    if(data===undefined&&!signal.aborted){spots.set(jacket,book);watcher.observe(jacket);}
  }
  function ready(){if(!told){told=true;for(const jacket of seen)want(jacket);}}
  return Object.assign(cover,{
    /** 收下 covers.json 的内容。读不懂的当作没有。 */
    learn(value){known={books:plainObject(value?.books),reads:plainObject(value?.reads)};if(value?.sure===true)ready();},
    /** 云盘清单看过了（没连上也算），可以去书里翻封面了。 */
    settle(){open();ready();},
    /** 又连上网了，刚才没取到的再试一次。 */
    retry(){tired.clear();for(const jacket of seen)want(jacket);},
    /** PDF 打开过一次后，第一页像封面就留下来当封面。 */
    async page(book,doc){
      if(!doc.firstPage||await get('cover:own:'+book.id))return;
      const {canvas,letters}=await doc.firstPage(widest),shape=canvas.width/canvas.height;
      const data=letters<=120&&shape>=.5&&shape<=.95?await keepIfGood(canvas,false):'';
      await put('cover:own:'+book.id,data||{none:rule});
      for(const key of found.keys())if(key.split('\n')[0]===book.id)found.delete(key);
    }
  });
}
