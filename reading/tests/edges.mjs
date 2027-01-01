/** 页面里多一个 window.edges()：正文真正露在外面的上下边，扣掉盖在上面的顶栏、底栏和小按钮。照屏幕上画的量，不用阅读页自己的算法。 */
export const watchEdges=page=>page.addInitScript(()=>{
  window.edges=()=>{
    const box=s=>document.querySelector(s).getBoundingClientRect(),view=box('#viewport');
    const shown=getComputedStyle(document.querySelector('#reader>.pager')).opacity!=='0';
    // 「回到刚才」一类的小按钮浮着时，占着的那一条也看不到字。
    const floats=[...document.querySelectorAll('#review-location,.contents-return')].map(n=>n.getBoundingClientRect()).filter(r=>r.height).map(r=>r.top);
    return {top:Math.max(view.top,box('#reader>.reader-bar').bottom),bottom:Math.min(view.bottom,shown?box('#reader>.pager').top:Infinity,...floats)};
  };
});
/** 电脑上进度条刚打开会露一会儿，等它收好，免得量的时候和点的时候不一样。 */
export const settled=page=>page.waitForFunction(()=>{
  const root=document.querySelector('#reader');
  const opacity=getComputedStyle(root.querySelector('.pager')).opacity;
  return root.clientWidth<=860||(root.hasAttribute('data-auto-hide')?root.dataset.bars==='off'&&opacity==='0':opacity==='1');
});
