// 试读环境里的假书架。书名、作者、划线、回答全是现编的，和主人的真实内容无关。
import {deflateSync} from 'node:zlib';
import {crc32} from 'node:zlib';
import {sampleEpub,samplePdf} from './formats-fixtures.mjs';

const filler=['潮水退到很远的地方，滩涂上留下弯弯曲曲的水痕，像一封没有写完的信。','老周把船拴好，坐在石阶上等天亮，手里的灯晃了一下，又稳住了。',
  '镇上的人都说，赶海要看月亮，读书也要看月亮，太圆太满的时候最容易走神。','孩子们在堤上跑来跑去，数着远处的渔灯，数到二十就乱了，只好重新开始。',
  '他想起很多年前父亲说过的话：慢一点，海不会跑。'];
const special=[
  '夜里起了风，祖父在灯下念了一句旧书：「潮平两岸阔，风正一帆悬。」念完，他自己先笑了。',
  '客人在本子上抄下一行外文：The sea does not reward those who are too anxious. 小舟看不懂，把本子还给了他。',
  '山雨初霁，海面上的雾慢慢散开。小舟说，这样的天最适合把旧网拿出来补一补。'
];
export const longText=['书名：潮汐笔记','作者：小舟',...Array.from({length:8},(_,c)=>['第'+'一二三四五六七八'[c]+'章 '+['退潮','灯塔','旧网','来信','远行','归港','大雾','天亮'][c],
  ...special,...Array.from({length:14},(_,i)=>filler[(i+c)%5]+filler[(i*2+c+1)%5])]).flat()].join('\n');

function png(r,g,b){
  const chunk=(type,data)=>{
    const head=Buffer.alloc(4),body=Buffer.concat([Buffer.from(type),data]),tail=Buffer.alloc(4);
    head.writeUInt32BE(data.length);tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head,body,tail]);
  };
  const w=60,h=84,size=Buffer.alloc(13);
  size.writeUInt32BE(w,0);size.writeUInt32BE(h,4);size.set([8,2,0,0,0],8);
  const rows=Buffer.concat(Array.from({length:h},(_,y)=>Buffer.concat([Buffer.from([0]),Buffer.concat(Array.from({length:w},(_,x)=>
    Buffer.from([r,g,b].map(v=>Math.min(255,v+Math.round(40*y/h)+(x<4?-30:0)))))) ])));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',size),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}
// 没有文字的 PDF，当作扫描版。
const scanned=()=>Buffer.from(Buffer.from(samplePdf()).toString('latin1').replace(/BT [^\n]*ET/g,line=>' '.repeat(line.length)),'latin1');

export const readBooks=[
  {id:'1001',title:'潮汐笔记',author:'[中] 小舟 著',cover:'https://cdn.weread.qq.com/fake/1.jpg',link:'https://weread.qq.com/web/reader/fake1',state:'在读',progress:42,
    minutes:318,days:9,last:'2026-12-20',marks:[{ch:[2,'第二章 灯塔'],text:'慢一点，海不会跑',date:'2026-12-18',range:'900-912'},
      {ch:[1,'第一章 退潮'],text:'潮水退到很远的地方，滩涂上留下弯弯曲曲的水痕',date:'2026-12-17',range:'300-330'}],
    thoughts:[{ch:[1,'第一章 退潮'],text:'这个比喻好。',quote:'像一封没有写完的信',date:'2026-12-17',range:'331-341'}]},
  {id:'1002',title:'山居四季',author:'林间客',cover:'https://cdn.weread.qq.com/fake/2.jpg',link:'https://weread.qq.com/web/reader/fake2',state:'读完',progress:100,
    minutes:1210,days:31,last:'2026-11-02',marks:[{ch:[3,'秋'],text:'叶落的时候，山反而亮了起来。',date:'2026-10-30',range:'120-135'},
      {ch:[3,'秋'],text:'人不必急着给每一天都找到用处。',date:'2026-10-30',range:'520-536'},{ch:[1,'春'],text:'种子不问土地是谁的。',date:'2026-10-02',range:'44-55'}],
    thoughts:[{ch:[3,'秋'],text:'想起老家的院子。',quote:'叶落的时候，山反而亮了起来。',date:'2026-10-31',range:'120-135'}]},
  {id:'CB_1003',title:'北方来信（增订版）',author:'何远',cover:'https://cdn.weread.qq.com/fake/3.jpg',link:'https://weread.qq.com/web/reader/fake3',state:'在读',progress:12,
    minutes:40,days:2,last:'2026-12-01',marks:[],thoughts:[]}
];
export async function fillShelf(drive){
  drive.file('long','潮汐笔记 - 小舟.txt',longText);
  drive.file('epub','北方来信.epub',sampleEpub());
  drive.file('pdf','渔港地图册.pdf',samplePdf());
  drive.file('scan','旧相册扫描.pdf',scanned());
  drive.file('mobi','海风 (阿岸) (旧书摊).mobi','x');
  drive.folder('away','微信读书','shelf');
  drive.file('books','books.json',JSON.stringify(readBooks),'away');
  const covers=[png(38,86,92),png(150,92,40),png(70,64,110)];
  drive.other=request=>{const n=/fake\/(\d)/.exec(request.url)?.[1];return new Response(covers[n-1]||null,{status:covers[n-1]?200:404,headers:{'content-type':'image/png'}});};
}
// 假的直连通道：收下问题，过一小会儿给出现编的回答。规则和线上一致：同一时间只接一句，编号重复不重收。
export function simulatedTutor(answer=text=>'（试读用的假回答）\n'+text.split('\n问题：').at(-1).slice(0,60)){
  const tutor={asked:[],wait:900,offline:false,why:null,models:['cli-sonnet','cli-sol'],
    reply(method,query,body){
      const ok=data=>({status:200,data:{data}}),bad=(status,code)=>({status,data:{error:{code}}});
      if(method==='POST'){
        if(tutor.offline)return bad(409,'CHAT_OFFLINE');
        if(!tutor.asked.some(a=>a.body.id===body.id)){
          if(tutor.asked.some(a=>Date.now()-a.at<tutor.wait))return bad(409,'CHAT_BUSY');
          tutor.asked.push({body,at:Date.now(),why:tutor.why});
        }
        return ok({message:{id:body.id}});
      }
      const id=query.get('id');
      if(!id)return ok({grant:'g1',models:tutor.models});
      const found=tutor.asked.find(a=>a.body.id===id);
      if(!found)return ok({id,found:false});
      if(Date.now()-found.at<tutor.wait)return ok({id,found:true,model:found.body.model,state:'taken'});
      if(found.why)return ok({id,found:true,model:found.body.model,state:'failed',why:found.why});
      return ok({id,found:true,model:found.body.model,state:'done',at:new Date().toISOString(),answer:answer(found.body.quote+'\n问题：'+found.body.question,found.body)});
    }};
  return tutor;
}
