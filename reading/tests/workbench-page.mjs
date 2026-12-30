// 书房平时开在工作台里，是一层带影子树的弹层。这里用真的 web/reading-room.mjs 和它的样式，外面套一张假的工作台页。
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('../../',import.meta.url));
let script,style;
async function parts(){
  script??=(await build({stdin:{contents:`import {openReading,readingBack,readingPopstate} from './web/reading-room.mjs';
    import {state} from './web/core/state.mjs';
    state.me={login:true};
    // 电脑上平时另开标签页（根目录 tests/browser-own-tab.mjs 测）。这里装成被浏览器拦下，走页内那一层。
    window.open=()=>null;
    window.__haoduoyuBack=()=>readingBack();
    window.addEventListener('popstate',()=>readingPopstate());
    document.querySelector('#go').onclick=openReading;
    window.ready=true;`,resolveDir:root,sourcefile:'workbench-page.mjs'},bundle:true,format:'esm',write:false})).outputFiles[0].text;
  style??=(await readFile(root+'public/workbench.css','utf8')).match(/html:has\(dialog\.reading-room[\s\S]*?\.reading-wait:not\(\[hidden\]\) \{[\s\S]*?\}/)[0];
}
const html='<!doctype html><html lang="zh-CN"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content"><title>工作台</title>'+
  '<link rel="stylesheet" href="/bench.css"><body><button id="go">书房</button><script type="module" src="/bench.js"></script></body></html>';
export async function openWorkbench(page,origin){
  await parts();
  const kinds={'/bench':['text/html; charset=utf-8',html],'/bench.js':['text/javascript',script],'/bench.css':['text/css',style]};
  await page.route(origin+'/bench*',route=>{
    const [contentType,body]=kinds[new URL(route.request().url()).pathname];
    return route.fulfill({contentType,body,headers:{'Content-Security-Policy':"default-src 'self'; style-src 'self'; img-src 'self' data:"}});
  });
  await page.context().request.get(origin+'/reading/');
  await page.goto(origin+'/bench');
  await page.waitForFunction(()=>window.ready);
  await page.click('#go');
}
