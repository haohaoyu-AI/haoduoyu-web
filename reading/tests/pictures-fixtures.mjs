// 合成的图片 EPUB：每页一个 HTML、一张相对路径的图。图是随机噪点，大小可调，用来模拟上百兆的漫画。
import {strToU8,zipSync} from 'fflate';
import {deflateSync,crc32} from 'node:zlib';
import {randomBytes} from 'node:crypto';

// 每页颜色不同，测试按颜色认页。padding 把文件撑到需要的大小，不影响解码。
export function pageColor(n){return [40+n%5*40,30+n%7*30,60+n%3*60];}
export function picture(n,padding=0,w=60,h=90){
  const chunk=(type,data)=>{
    const head=Buffer.alloc(4),body=Buffer.concat([Buffer.from(type),data]),tail=Buffer.alloc(4);
    head.writeUInt32BE(data.length);tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head,body,tail]);
  };
  const size=Buffer.alloc(13);
  size.writeUInt32BE(w,0);size.writeUInt32BE(h,4);size.set([8,2,0,0,0],8);
  const row=Buffer.concat([Buffer.from([0]),Buffer.concat(Array.from({length:w},()=>Buffer.from(pageColor(n))))]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',size),chunk('IDAT',deflateSync(Buffer.concat(Array(h).fill(row)))),
    ...(padding?[chunk('teSt',randomBytes(padding))]:[]),chunk('IEND',Buffer.alloc(0))]);
}
// spread：网页和图片交替摆放；否则网页全在前面。
export function comicEpub({pages=200,padding=0,title='海岛漫游 1',author='小舟',spread=true,rtl=false,linked=false,html,extra={},w,h}={}){
  const id=n=>String(n).padStart(4,'0');
  const page=html||(n=>`<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${n}</title></head><body><div><img src="../images/${id(n)}.png" alt=""/></div></body></html>`);
  const list=Array.from({length:pages},(_,i)=>i+1);
  const files={mimetype:[strToU8('application/epub+zip'),{level:0}],
    'META-INF/container.xml':strToU8('<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'),
    'OPS/book.opf':strToU8(`<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator></metadata><manifest>${linked?'<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>':''}${
      list.map(n=>`<item id="p${n}" href="html/${id(n)}.xhtml" media-type="application/xhtml+xml"/><item id="i${n}" href="images/${id(n)}.png" media-type="image/png"/>`).join('')
    }</manifest><spine${rtl?' page-progression-direction="rtl"':''}>${list.map(n=>`<itemref idref="p${n}"/>`).join('')}</spine></package>`)};
  const text=n=>{files[`OPS/html/${id(n)}.xhtml`]=strToU8(page(n));},image=n=>{files[`OPS/images/${id(n)}.png`]=[new Uint8Array(picture(n,padding,w,h)),{level:0}];};
  if(spread)for(const n of list){text(n);image(n);}
  else{list.forEach(text);list.forEach(image);}
  return zipSync({...files,...extra});
}
