const paths={
  timer:'M20 13a8 8 0 1 1-16 0 8 8 0 0 1 16 0M12 9v4l2.5 2M9 2h6m-3 0v3',
  search:'M20 20l-5-5 M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0',
  upload:'M12 16V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
  back:'M4 12h16M10 5l-7 7 7 7',left:'M15 5l-7 7 7 7',right:'M9 5l7 7-7 7',close:'M5 5l14 14M5 19 19 5',
  mark:'M7 3h10a1 1 0 0 1 1 1v17l-6-4.6L6 21V4a1 1 0 0 1 1-1z',fold:'M9 6l6 6-6 6',
  list:'M3 6h1m4 0h13M3 12h1m4 0h13M3 18h1m4 0h13',shelf:'M5 4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v17l-7-5-7 5z',
  add:'M12 4v16M4 12h16',tutor:'M6 10V8a6 6 0 0 1 12 0v2M10 8v1m4-1v1M2 11q5 0 10 3 5-3 10-3v8q-5 0-10 3-5-3-10-3z',note:'M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h5',cloud:'M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 10a4 4 0 0 1-.5 8z',check:'M4 12l5 5 11-11',book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14'
};
export function icon(key){
  return '<svg viewBox="0 0 24 24" aria-hidden="true" class="icon"><path d="'+paths[key]+'"/></svg>';
}
const palettes=[
  ['#932f26','#de8460','#f9e1bc','#4a231f'],['#264956','#7b9992','#f1d9aa','#162c3c'],
  ['#b86926','#eac57c','#fff2cc','#6c341e'],['#23554f','#80a68a','#e2d3ad','#132e31'],
  ['#383457','#a394b5','#ece3ca','#1e2136'],['#647e78','#ced5b5','#fff0d7','#294945'],
  ['#8e4740','#d29482','#fff0c7','#502939'],['#325072','#9aaeb1','#ffe8b5','#213654']
];
// Original woodcut-style jackets. No remote images or book titles enter the SVG markup.
function drawing(n){
  const [base,light,paper,ink]=palettes[n];
  const pattern = (count,fn)=>Array.from({length:count},(_,i)=>fn(i)).join('');
  const blossom=(x,y,size)=>`<g transform="translate(${x} ${y}) scale(${size})" fill="${paper}">
    ${pattern(5,i=>`<ellipse cy="-5.6" rx="3.7" ry="5" transform="rotate(${i*72})"/>`)}<circle r="2.8" fill="${light}"/></g>`;
  const branches=`<path d="M-14 216Q27 162 36 96L26 51 41 89 56 47 46 100 68 71 39 122 29 163 72 128 102 128 62 142 19 185 5 225" fill="${ink}"/>
    <path d="M1 123Q28 138 10 158T7 201Q58 173 109 227Q44 219 10 201M4 99Q39 101 23 73" fill="${light}"/>
    ${[[21,54,.7],[57,48,1],[65,70,.45],[41,94,1.4],[54,85,.6],[30,84,.6],[71,125,.9],[93,129,.55],[62,141,.58],[34,148,1]].map(a=>blossom(...a)).join('')}`;
  const waves=pattern(4,j=>pattern(5,i=>`<g transform="translate(${i*55+(j%2)*27-35} ${185+j*15})">
    <circle r="28" fill="${ink}"/>${pattern(6,k=>`<circle r="${3+k*4.8}" fill="none" stroke="${light}" stroke-width="1.45"/>`)}</g>`));
  const temple=`<g fill="${ink}" transform="translate(37 164)">
     <path d="M-8-5L-6-49H6L8-5Z"/>${pattern(4,i=>`<path transform="translate(0 ${-i*14}) scale(${1-i*.115})" d="M-26-13Q-8-10 0-27Q8-10 26-13L14-6H-14Z"/>`)}
     <path d="M0-80l2 28h-4z"/></g>`;
  const moon=`<circle cx="43" cy="86" r="25" fill="${paper}" opacity=".9"/>`;
  const hills=`<path d="M0 164L39 94 63 121 78 115 121 151 169 127V238H0Z" fill="${light}"/>
   <path d="M0 158L22 132 41 141 52 134 100 164 166 142V232H0Z" fill="${ink}"/>
   <path d="M-8 189Q67 175 100 184L165 157V226H-5Z" fill="${base}"/>
   ${pattern(7,i=>`<path d="M${(i*31)%80} ${185+i*4}h${70-i*4}" stroke="${light}" opacity=".7"/>`)}`;
  const cranes=`<g fill="${ink}"><path d="M14 71Q37 76 51 92Q58 73 86 62Q63 81 51 101Q28 80 14 71"/>
   <path d="M17 112Q30 111 39 119Q47 110 69 105Q50 113 40 124Z"/></g>`;
  const sails=`<path d="M30 158L28 97Q66 71 55 45L61 125Z" fill="${light}"/>
    <path d="M21 151L69 102 114 157Q61 152 21 151Z" fill="${paper}"/>
    <path d="M69 102v73m-56-6h116l-21 12H35Z" stroke="${ink}" stroke-width="3" fill="${ink}"/>`;
  return `<svg class="art" viewBox="0 0 160 224" preserveAspectRatio="none" aria-hidden="true">
    <path fill="${base}" d="M0 0h160v224H0z"/>
    ${[branches,moon+hills+temple,hills+moon+cranes,sails+waves,moon+branches,hills+cranes,moon+sails+waves,moon+hills][n]}
    <path fill="none" stroke="${paper}" opacity=".55" d="M14 9h137v206H14z"/>
    <path stroke="${paper}" stroke-width="2" opacity=".65" d="M7 20v184M1 21h12M1 72h12M1 153h12M1 203h12"/></svg>`;
}
const artCache=new Map();
export function jacket(book) {
  const n=Array.from(book.title).reduce((s,c)=>s+c.codePointAt(0),0)%palettes.length;
  if(!artCache.has(n))artCache.set(n,drawing(n));
  const wrap=document.createElement('span');
  wrap.className='jacket';
  wrap.setAttribute('aria-hidden','true');
  wrap.innerHTML=artCache.get(n)+'<span></span>';
  const letters=Array.from(book.short||book.title);
  wrap.lastChild.textContent=(letters.length>8?[...letters.slice(0,7),'…']:letters).join('\n');
  if (letters.length>5) wrap.lastChild.className='long-title';
  return wrap;
}
