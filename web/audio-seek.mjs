// 原声只在松手时定位一次。拖动期间时间和圆点共用预览值，媒体仍按原状态播放。
const previews = new WeakMap();
export const previewMs = bar => previews.get(bar);

export function wireSeek(bar, {keys = bar, duration, position, paused, paint, seek}) {
  const listeners = new AbortController();
  const {signal} = listeners;
  let press, blockClick = false;
  bar.style.touchAction = 'pan-y pinch-zoom';
  bar.style.userSelect = 'none';

  function finish(cancel) {
    if (!press) return;
    const {id, wasPaused} = press;
    const ms = previews.get(bar);
    press = null;
    previews.delete(bar);
    window.removeEventListener('blur', abort);
    if (bar.hasPointerCapture?.(id)) bar.releasePointerCapture(id);
    if (cancel || ms != null) blockClick = true;
    if (ms == null) return;
    if (!cancel && duration()) seek(ms, wasPaused);
    else paint();
  }
  const abort = () => finish(true);
  function move(event) {
    if (!press || event.pointerId !== press.id) return;
    const dx = Math.abs(event.clientX - press.x), dy = Math.abs(event.clientY - press.y);
    if (!previews.has(bar)) {
      if (Math.max(dx,dy) < 5) return;
      if (dy >= dx) return abort();
    }
    const length = duration(), {left,width} = bar.getBoundingClientRect();
    if (!length || !width) return abort();
    previews.set(bar, Math.min(1, Math.max(0, (event.clientX-left)/width)) * length);
    paint();
  }
  bar.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    blockClick = false;
    if (!duration()) return;
    try { bar.setPointerCapture(event.pointerId); } catch { return; }
    press = {id:event.pointerId, x:event.clientX, y:event.clientY, wasPaused:paused()};
    window.addEventListener('blur',abort,{signal});
  },{signal});
  bar.addEventListener('pointermove',move,{signal});
  bar.addEventListener('pointerup',event => {
    if (event.pointerId !== press?.id) return;
    move(event);
    finish(false);
  },{signal});
  for (const type of ['pointercancel','lostpointercapture']) bar.addEventListener(type,event => {
    if (event.pointerId === press?.id) abort();
  },{signal});
  // 鼠标或部分浏览器在拖动结束后仍会合成一次 click。新的轻点从 pointerdown 重新开始。
  bar.addEventListener('click',event => {
    if (!blockClick || (!event.detail && !event.pointerType)) return;
    blockClick = false;
    event.preventDefault();
    event.stopPropagation();
  },{signal,capture:true});
  keys.addEventListener('keydown',event => {
    if (event.key === 'Escape') return abort();
    const length = duration();
    if (press || !length || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const at = position(), step = Math.min(5000, Math.max(1000, length/20));
    const to = {Home:0,End:length,ArrowLeft:at-step,ArrowDown:at-step,ArrowRight:at+step,ArrowUp:at+step};
    if (!Object.hasOwn(to,event.key)) return;
    event.preventDefault();
    seek(Math.min(length,Math.max(0,to[event.key])),paused());
  },{signal});
  return () => { abort(); listeners.abort(); };
}
