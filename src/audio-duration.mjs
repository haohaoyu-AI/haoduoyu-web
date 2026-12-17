// 读出一段录音文件里实际有多长（秒），给免费额度按真实时长预扣用。读不出就回 null，调用方就不去调模型。
// 网页录音（Chrome、安卓 App 里的网页）是 WebM：文件头里取时间单位，再从文件尾往回找最后一个簇，取里面最后一块声音的时间，
// 加一帧（Opus 一包最长 120 毫秒）。安卓原生长录音、Safari 网页录音是 MP4（见 mp4Seconds）。别的格式读不出，回 null。
// 只读文件头和最后一个簇的块头，不解码声音，也不把几千个块走一遍（那样冷启动要几十毫秒）。
const EBML=0x1A45DFA3,SEGMENT=0x18538067,INFO=0x1549A966,SCALE=0x2AD7B1,DURATION=0x4489,
  CLUSTER=0x1F43B675,TIMECODE=0xE7,GROUP=0xA0,SIMPLE=0xA3,BLOCK=0xA1,LAST_FRAME=0.12;

function readId(b,i) {
  const first=b[i];
  let len=1;
  while(len<=4&&!(first&(0x80>>(len-1))))len++;
  if(len>4||i+len>b.length)return null;
  let value=0;
  for(let k=0;k<len;k++)value=value*256+b[i+k];
  return {value,len};
}
function readSize(b,i) {
  const first=b[i];
  let len=1;
  while(len<=8&&!(first&(0x80>>(len-1))))len++;
  if(len>8||i+len>b.length)return null;
  let value=first&(0xFF>>len),all=value===(0xFF>>len);
  for(let k=1;k<len;k++){value=value*256+b[i+k];all&&=b[i+k]===0xFF;}
  return {value,len,unknown:all};
}
const uint=(b,i,n)=>{let v=0;for(let k=0;k<n;k++)v=v*256+b[i+k];return v;};
function float(b,i,n) {
  const view=new DataView(b.buffer,b.byteOffset+i,n);
  return n===4?view.getFloat32(0):n===8?view.getFloat64(0):NaN;
}
/** 从 at 处的簇往后读：第一个子元素必须是簇时间，返回这个簇里最晚一块的时间（时间单位的整数）；读不通回 null。 */
function clusterEnd(b,at) {
  const size=readSize(b,at+4);
  if(!size||!size.unknown&&at+4+size.len+size.value>b.length)return null;
  let i=at+4+size.len,cluster=null,last=null;
  const end=size.unknown?b.length:i+size.value;
  while(i<end) {
    const id=readId(b,i),sz=id&&readSize(b,i+id.len);
    if(!sz)return null;
    const body=i+id.len+sz.len;
    if(id.value===CLUSTER)return null; // 后面还有一个读不通的簇：不猜
    if(cluster===null&&id.value!==TIMECODE)return null;
    if(id.value===GROUP){i=body;continue;}
    if(id.value===SIMPLE||id.value===BLOCK) {
      // 块头里是轨道号和相对时间。文件尾最后一块没写完（录音被打断）：它的时间照算，后面不会再有声音。
      const track=readSize(b,body);
      if(sz.unknown||!track||sz.value<track.len+3||body+track.len+2>b.length)return null;
      last=Math.max(last,cluster+((b[body+track.len]<<8|b[body+track.len+1])<<16>>16));
      if(body+sz.value>=b.length)return last;
    } else if(sz.unknown||body+sz.value>b.length)return null;
    else if(id.value===TIMECODE){cluster=uint(b,body,sz.value);last=cluster;}
    i=body+sz.value;
  }
  return last;
}
function webmSeconds(b) {
  if(readId(b,0)?.value!==EBML)return null;
  let i=0,scale=1e6,declared=0,first=-1;
  while(i<b.length) {
    const id=readId(b,i),size=id&&readSize(b,i+id.len);
    if(!size)return null;
    const body=i+id.len+size.len;
    if(id.value===CLUSTER){first=i;break;}
    if(id.value===SEGMENT||id.value===INFO){i=body;continue;}
    if(size.unknown||body+size.value>b.length)return null;
    if(id.value===SCALE)scale=uint(b,body,size.value);
    else if(id.value===DURATION)declared=float(b,body,size.value);
    i=body+size.value;
  }
  if(first<0||!(scale>0))return null;
  for(let at=b.length-4;at>=first;at--) {
    at=b.lastIndexOf(0x1F,at);
    if(at<first)break;
    if(b[at+1]!==0x43||b[at+2]!==0xB6||b[at+3]!==0x75)continue;
    const last=clusterEnd(b,at);
    if(last!==null&&last>=0)return Math.max(last*scale/1e9+LAST_FRAME,Number.isFinite(declared)?declared*scale/1e9:0);
  }
  return null;
}

// MP4：安卓原生是普通 MP4，取 mvhd 记的总时长；Safari 网页录的是分片 MP4（mvhd 写 0），按每个分片的起点加样本时长算。
// 只认一条轨道（录音只有一条声音轨），多条就不猜。盒子类型按 4 字节整数比，不拼字符串（几百个分片冷启动也不慢）。
const MOOV=0x6D6F6F76,MVHD=0x6D766864,TRAK=0x7472616B,MDIA=0x6D646961,MDHD=0x6D646864,MVEX=0x6D766578,TREX=0x74726578,
  MOOF=0x6D6F6F66,TRAF=0x74726166,TFHD=0x74666864,TFDT=0x74666474,TRUN=0x7472756E;
function boxAt(view,i,end) {
  if(i+8>end)return null;
  let size=view.getUint32(i),head=8;
  if(size===1){if(i+16>end)return null;size=Number(view.getBigUint64(i+8));head=16;}
  else if(size===0)size=end-i;
  return size<head||i+size>end?null:[view.getUint32(i+4),i+head,i+size];
}
function child(view,box,type) {
  for(let i=box?box[1]:0,hit;box&&(hit=boxAt(view,i,box[2]));i=hit[2])if(hit[0]===type)return hit;
  return null;
}
// mvhd、mdhd 里的时间单位和总时长（版本 1 是 64 位）。
function clock(view,box) {
  if(!box)return null;
  const v1=view.getUint8(box[1])===1,p=box[1]+(v1?20:12);
  if(p+(v1?12:8)>box[2])return null;
  const scale=view.getUint32(p),raw=v1?view.getBigUint64(p+4):BigInt(view.getUint32(p+4));
  // 全 1 表示「不知道多长」，当 0（只看分片）。
  return scale?(raw===(v1?0xFFFFFFFFFFFFFFFFn:0xFFFFFFFFn)?0:Number(raw)/scale):null;
}
// 一个分片（moof）里这条轨道的起点（tfdt，没有就用 running）加上样本总时长，单位是轨道自己的时间单位。
// 读不通回 null；needBase 为真时没有 tfdt 也回 null（调用方改成从头累加）。
function fragment(view,moof,fallback,running,needBase=false) {
  const traf=child(view,moof,TRAF);
  let base=needBase?null:running,sum=0,each=fallback,runs=0;
  for(let i=traf?traf[1]:0,box;traf&&(box=boxAt(view,i,traf[2]));i=box[2]) {
    const flags=view.getUint32(box[1])&0xFFFFFF;
    if(box[0]===TFHD) {
      const at=box[1]+8+(flags&1?8:0)+(flags&2?4:0);
      if(flags&8){if(at+4>box[2])return null;each=view.getUint32(at);}
    } else if(box[0]===TFDT) {
      base=view.getUint8(box[1])===1?Number(view.getBigUint64(box[1]+4)):view.getUint32(box[1]+4);
    } else if(box[0]===TRUN) {
      const count=view.getUint32(box[1]+4),step=4*((flags>>8&1)+(flags>>9&1)+(flags>>10&1)+(flags>>11&1));
      const at=box[1]+8+(flags&1?4:0)+(flags&4?4:0);
      if(at+count*step>box[2])return null;
      if(flags&0x100)for(let k=0;k<count;k++)sum+=view.getUint32(at+k*step);
      else sum+=count*each;
      runs++;
    }
  }
  return runs&&base!==null?base+sum:null;
}
function mp4Seconds(b) {
  const view=new DataView(b.buffer,b.byteOffset,b.byteLength),n=b.length;
  const moov=child(view,[0,0,n],MOOV);
  let traks=0,trak=null;
  for(let i=moov?moov[1]:0,box;moov&&(box=boxAt(view,i,moov[2]));i=box[2])if(box[0]===TRAK){traks++;trak=box;}
  const mdhd=child(view,child(view,trak,MDIA),MDHD),movie=clock(view,child(view,moov,MVHD)),media=clock(view,mdhd);
  if(traks!==1||movie===null||media===null)return null;
  const scale=view.getUint32(mdhd[1]+(view.getUint8(mdhd[1])===1?20:12));
  const trex=child(view,child(view,moov,MVEX),TREX),fallback=trex&&trex[2]-trex[1]>=16?view.getUint32(trex[1]+12):0;
  // 顶层只跳着走（每个盒子读两个数），记下最后一个分片；它带起点（tfdt）就只读它一个。
  const moofs=[];
  for(let i=0;i+8<=n;) {
    let size=view.getUint32(i);
    if(size===1)size=i+16<=n?Number(view.getBigUint64(i+8)):0;
    else if(size===0)size=n-i;
    if(size<8||i+size>n)break;
    if(view.getUint32(i+4)===MOOF)moofs.push(i);
    i+=size;
  }
  let end=0;
  if(moofs.length) {
    const at=moofs[moofs.length-1];
    end=fragment(view,boxAt(view,at,n),fallback,0,true);
    if(end===null) {
      let running=0;
      for(const start of moofs) {
        const reach=fragment(view,boxAt(view,start,n),fallback,running);
        if(reach===null)return null;
        running=reach;end=Math.max(end,reach);
      }
    }
  }
  return Math.max(movie,media,end/scale);
}

/** 录音文件的真实时长（秒）；不是 WebM/MP4、文件不完整、读不准的都回 null。 */
export function audioSeconds(bytes,type) {
  const b=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes||[]);
  if(b.length<16)return null;
  try {
    const mp4=type==='audio/mp4'||String.fromCharCode(b[4],b[5],b[6],b[7])==='ftyp';
    const seconds=mp4?mp4Seconds(b):webmSeconds(b);
    return Number.isFinite(seconds)&&seconds>0?seconds:null;
  } catch {return null;}
}
