// 合成的封面和带封面的书。画面是现编的色块，书名也是现编的。
import {strToU8,zipSync} from 'fflate';
import {crc32,deflateSync} from 'node:zlib';

const colors=[['#1f4e5f','#f2d6a2'],['#8c3b2e','#f7e3c0'],['#3d5a3c','#e9dfb8'],['#4a3f6b','#e7c9d9'],['#b0762a','#fdf3d8'],['#23303f','#9fd0c8']];
const rgb=hex=>[1,3,5].map(at=>parseInt(hex.slice(at,at+2),16));
function png(width,height,color,rows){
  const chunk=(type,data)=>{
    const head=Buffer.alloc(4),body=Buffer.concat([Buffer.from(type),data]),tail=Buffer.alloc(4);
    head.writeUInt32BE(data.length);tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head,body,tail]);
  };
  const size=Buffer.alloc(13);
  size.writeUInt32BE(width,0);size.writeUInt32BE(height,4);size.set(color,8);
  return new Uint8Array(Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',size),chunk('IDAT',deflateSync(Buffer.concat(rows))),chunk('IEND',Buffer.alloc(0))]));
}
// 黑白竖条，一个像素只占一位，压缩后很小，解开却很大。
export function wide(width,height){
  const row=Buffer.alloc(1+Math.ceil(width/8),0);
  for(let i=1;i<row.length;i++)if(i%40<20)row[i]=255;
  return png(width,height,[1,0,0,0,0],Array(height).fill(row));
}
// 一张像封面的图：底色带渐变，中间一块亮的，四边各一条细线，走查时看得出有没有裁掉边。
export function photo(n=0,width=300,height=420){
  const [base,light]=colors[n%colors.length].map(rgb),rows=[];
  for(let y=0;y<height;y++){
    const row=Buffer.alloc(1+width*3);
    for(let x=0;x<width;x++){
      const edge=x<6||y<6||x>=width-6||y>=height-6,box=x>width*.2&&x<width*.8&&y>height*.18&&y<height*.4,disc=(x-width/2)**2+(y-height*.68)**2<(Math.min(width,height)*.2)**2;
      const color=edge||box||disc?light:base.map(v=>Math.max(0,v-Math.round(30*y/height)));
      row.set(color,1+x*3);
    }
    rows.push(row);
  }
  return png(width,height,[8,2,0,0,0],rows);
}
// how：封面写在哪。property 新写法；meta 旧写法；meta-href 旧写法但写成文件名；guide、svg-page 指向一张网页；first 没标明、第一页是整图；none 没有。
export function coverBook({title='潮间带',author='小舟',how='property',art=photo(),page,words='',twice=false,lost=false,locked=false,broken=false,pages=2}={}){
  const text=body=>strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title><style>img{width:100%}</style></head><body>'+body+'</body></html>');
  const first=how==='svg-page'?'<div><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="../images/cover.png"/></svg></div>':
    '<div><img src="../images/'+(page?'page':'cover')+'.png" alt=""/>'+(twice?'<img src="../images/other.png"/>':'')+(words?'<p>'+words+'</p>':'')+'</div>';
  const cover=!['none'].includes(how),opens=['guide','svg-page','first'].includes(how)||page;
  return zipSync({mimetype:[strToU8('application/epub+zip'),{level:0}],
    'META-INF/container.xml':strToU8('<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'),
    ...(locked?{'META-INF/encryption.xml':strToU8('<encryption><EncryptedData><CipherData><CipherReference URI="OPS/images/cover.png"/></CipherData></EncryptedData></encryption>')}:{}),
    'OPS/book.opf':strToU8(broken?'<package><metadata>':`<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator>${
      how==='meta'?'<meta name="cover" content="art"/>':how==='meta-href'?'<meta content="images/cover.png" name="cover"/>':''}</metadata><manifest>${
      cover?`<item id="art" href="images/cover.png" media-type="image/png"${how==='property'?' properties="cover-image"':''}/>`:''}${
      page?'<item id="art2" href="images/page.png" media-type="image/png"/>':''}${opens?'<item id="front" href="text/front.xhtml" media-type="application/xhtml+xml"/>':''}${
      Array.from({length:pages},(_,i)=>`<item id="c${i}" href="text/c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${
      opens?'<itemref idref="front"/>':''}${Array.from({length:pages},(_,i)=>`<itemref idref="c${i}"/>`).join('')}</spine>${
      ['guide','svg-page'].includes(how)?'<guide><reference type="cover" title="封面" href="text/front.xhtml"/></guide>':''}</package>`),
    ...(cover&&!lost?{'OPS/images/cover.png':[art,{level:0}]}:{}),...(page?{'OPS/images/page.png':[page,{level:0}]}:{}),
    ...(twice?{'OPS/images/other.png':[photo(5),{level:0}]}:{}),...(opens?{'OPS/text/front.xhtml':text(first)}:{}),
    ...Object.fromEntries(Array.from({length:pages},(_,i)=>['OPS/text/c'+i+'.xhtml',text('<h1>第'+(i+1)+'章</h1><p>'+'潮水退到很远的地方，滩涂上留下弯弯曲曲的水痕。'.repeat(12)+'</p>')]))});
}
