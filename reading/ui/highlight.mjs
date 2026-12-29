// 用浏览器自带的文字高亮画线，不拆开正文节点，选字和定位都不受影响。老浏览器不支持时只是不画，笔记照样在。
const kinds=['mark','thought','pin','pick','sel'];
export const supported=()=>typeof Highlight==='function'&&globalThis.CSS?.highlights;
export function paint(groups){
  if(!supported())return;
  for(const [name,ranges] of Object.entries(groups)){
    if(!ranges.length){CSS.highlights.delete('hdy-'+name);continue;}
    const layer=new Highlight(...ranges);
    layer.priority=kinds.indexOf(name);
    CSS.highlights.set('hdy-'+name,layer);
  }
}
export function erase(...names){
  if(!supported())return;
  for(const name of names.length?names:kinds)CSS.highlights.delete('hdy-'+name);
}
