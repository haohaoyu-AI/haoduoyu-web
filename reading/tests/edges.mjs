/** 页面里多一个 window.edges()：正文真正露在外面的上下边，扣掉盖在上面的顶栏和底栏。照屏幕上画的量，不用阅读页自己的算法。 */
export const watchEdges=page=>page.addInitScript(()=>{
  window.edges=()=>{
    const box=s=>document.querySelector(s).getBoundingClientRect(),view=box('#viewport');
    const shown=getComputedStyle(document.querySelector('#reader>.pager')).opacity!=='0';
    return {top:Math.max(view.top,box('#reader>.reader-bar').bottom),bottom:shown?Math.min(view.bottom,box('#reader>.pager').top):view.bottom};
  };
});
/** 电脑上进度条刚打开会露一会儿，等它收好，免得量的时候和点的时候不一样。 */
export const settled=page=>page.waitForFunction(()=>{
  const root=document.querySelector('#reader');
  return root.clientWidth<=860||root.dataset.bars==='off'&&getComputedStyle(root.querySelector('.pager')).opacity==='0';
});
