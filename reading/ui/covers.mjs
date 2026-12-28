// 封面从网站取一次就存在本机，之后直接用。没有封面或取不到时，用站内自己画的书皮。
export function createCovers({store,request,signal}){
  const ready=new Map(),waiting=[];
  let running=0;
  const encode=url=>btoa(url).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
  async function fetchCover(url){
    const key='cover:'+url;
    const saved=await store.get('prefs',key).catch(()=>null);
    if(saved)return saved;
    const blob=await request('cover/'+encode(url),{},response=>response.ok?response.blob():null);
    if(!blob?.size)return null;
    const data=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result);
      reader.onerror=()=>reject(reader.error);
      reader.readAsDataURL(blob);
    });
    if(!/^data:image\//.test(data))return null;
    await store.put([['prefs',key,data]]).catch(()=>{});
    return data;
  }
  async function next(){
    if(running>=4||signal.aborted)return;
    const job=waiting.shift();
    if(!job)return;
    running++;
    try{job.resolve(await fetchCover(job.url));}
    catch{ready.delete(job.url);job.resolve(null);}
    finally{running--;void next();}
  }
  function load(url){
    if(!ready.has(url))ready.set(url,new Promise(resolve=>{waiting.push({url,resolve});void next();}));
    return ready.get(url);
  }
  return function cover(book,jacket){
    const url=book.read?.cover;
    if(typeof url!=='string'||!/^https?:\/\//.test(url)||url.length>220)return;
    void load(url).then(data=>{
      if(!data||signal.aborted)return;
      const image=new Image();
      image.alt='';
      image.className='cover';
      image.onload=()=>jacket.classList.add('real');
      image.src=data;
      jacket.append(image);
    });
  };
}
