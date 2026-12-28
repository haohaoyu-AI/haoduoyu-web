// 像真书架那么多的书：一百来本，有带封面的、没封面的、漫画、PDF、分卷的长书、几千章的 TXT、只在微信读书里有划线的。书名和内容全是现编的。
import {fillShelf,readBooks} from './sample-shelf.mjs';
import {coverBook,photo} from './covers-fixtures.mjs';
import {hanNumber,nestedEpub,outlinePdf} from './formats-fixtures.mjs';
import {comicEpub} from './pictures-fixtures.mjs';

const places=['渡口','盐田','北坡','长堤','礁石','桐花巷','旧码头','灯市','雪原','竹海','石桥','果园'],things=['来信','笔记','四季','夜话','地图','账本','手艺','天气','早饭','旅人'];
const writers=['小舟','阿岸','何远','林间客','沈砚','周桐','白帆'];
const lines=['潮水退到很远的地方，滩涂上留下弯弯曲曲的水痕，像一封没有写完的信。','老周把船拴好，坐在石阶上等天亮，手里的灯晃了一下，又稳住了。','镇上的人都说，赶海要看月亮，读书也要看月亮，太圆太满的时候最容易走神。',
  '孩子们在堤上跑来跑去，数着远处的渔灯，数到二十就乱了，只好重新开始。','他想起很多年前父亲说过的话：慢一点，海不会跑。'];
export const bigTxt={title:'万里潮生',chapters:3200};
export const longBook='远海长歌';
const colours=Array.from({length:6},(_,n)=>photo(n,200,280)),square=photo(2,240,240),tall=photo(3,150,280);
export const awayOnly=36;
export function fillBig(drive){
  return fillShelf(drive).then(()=>{
    const plain=drive.other,asked=[];
    drive.other=request=>{
      const name=/big\/(\w+)\.png/.exec(request.url)?.[1];
      asked.push(request.url);
      if(name===undefined)return plain(request);
      return name==='gone'?new Response(null,{status:404}):new Response(colours[Number(name)%6],{headers:{'content-type':'image/png'}});
    };
    let n=0;
    // 文字书。大半自带封面，写法各不相同；有几本是方的、窄的，八本没有封面。
    const hows=['property','meta','svg-page','first','meta-href','guide'];
    for(let i=0;i<52;i++){
      const title=places[i%12]+things[(i*3+Math.floor(i/12))%10]+(i%9===4?'（增订版，豆瓣高分口碑佳作，全新作序）':''),author=writers[i%7];
      drive.file('e'+n,title+' - '+author+'.epub',coverBook({title,author,how:i%7===6?'none':hows[i%6],art:i%13===5?square:i%13===9?tall:colours[i%6],pages:3+i%4}));
      n++;
    }
    // 漫画：同一套十四卷，另有一本要一页一页取的大的。
    for(let v=1;v<=14;v++)drive.file('m'+v,'[Ann][海岛(完全版)]卷'+String(v).padStart(2,'0')+'.epub',comicEpub({pages:16,title:'海岛',author:'阿岸',padding:200+v,w:90,h:130,rtl:v===2}));
    drive.file('m99','海岛漫游.epub',comicEpub({pages:48,title:'海岛漫游',padding:150000,w:90,h:130}));
    drive.file('p1','航海图集.pdf',outlinePdf({pages:90,outline:[{title:'第一部分 港口',page:3,kids:[{title:'图 1 东岸',page:4},{title:'图 2 西岸',page:9}]},{title:'第二部分 灯塔',page:40}]}));
    drive.file('p2','潮汐表.pdf',outlinePdf({pages:12}));
    // 分卷的长书，十几万字；再加一本繁体的。
    drive.file('l1',longBook+' - 沈砚.epub',nestedEpub({volumes:5,each:24,lines:22,title:longBook}));
    drive.file('l2','海上長卷.epub',nestedEpub({title:'海上長卷'}));
    drive.file('t1',bigTxt.title+'.txt','书名：'+bigTxt.title+'\n作者：沈砚\n'+Array.from({length:bigTxt.chapters},(_,i)=>'第'+(i+1)+'章 '+places[i%12]+things[i%10]+'\n'+
      Array.from({length:6},(_,k)=>lines[(i+k)%5]+lines[(i*3+k)%5]).join('\n')).join('\n'));
    drive.file('t2','没有分章的随笔.txt',Array.from({length:120},(_,i)=>lines[i%5]+lines[(i*2+1)%5]).join('\n'));
    drive.file('x1','山谷来信.azw3','x');
    drive.file('x2','空的.txt','');
    // 只在微信读书里的：有封面、封面地址坏了、没有封面，划线多少不一。
    const away=Array.from({length:awayOnly},(_,i)=>({id:'9'+String(i).padStart(3,'0'),title:places[(i*5+2)%12]+'的'+things[i%10]+(i>=12?hanNumber(Math.floor(i/12)+1)+'集':''),author:writers[(i+3)%7],
      cover:i%6===5?'':'https://cdn.weread.qq.com/big/'+(i%8===7?'gone':i%6)+'.png',link:'https://weread.qq.com/web/reader/big'+i,state:i%3?'在读':'读完',progress:i%3?5+i*2:100,
      minutes:60+i*7,days:1+i%20,last:'2026-'+String(1+i%11).padStart(2,'0')+'-15',
      marks:Array.from({length:i%4*3},(_,k)=>({ch:[1+k%3,'第'+hanNumber(1+k%3)+'章'],text:lines[(i+k)%5]+(k>4?'第'+(k+1)+'次读到。':''),date:'2026-06-'+String(10+k),range:k*40+'-'+(k*40+20)})),
      thoughts:i%5===1?[{ch:[1,'第一章'],text:'读到这里想起了家乡。',quote:lines[i%5],date:'2026-06-20',range:'1-9'}]:[]}));
    const old=drive.nodes.get('books');
    drive.file('books','books.json',JSON.stringify([...readBooks,...away]),old.parents[0]);
    return {asked};
  });
}
