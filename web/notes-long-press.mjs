// 长按（手机）或右键（电脑）碎碎念阅读页里的一条记录，弹出「去掉标签」菜单。
const PRESS_MS = 600;

/** selector: 能长按的元素；onOpen(element): 长按到时调用。返回取消注册的函数。 */
export function registerLongPress(selector, onOpen) {
  let press = null, blockUntil = 0;
  const cancel = () => { if (press) clearTimeout(press.timer); press = null; };
  const fire = () => {
    const value = press; press = null; blockUntil = Date.now() + 800;
    if (value?.target.isConnected) onOpen(value.target);
  };
  const handlers = [
    ['pointerdown', event => {
      cancel();
      if (event.pointerType === 'mouse' || event.isPrimary === false) return;
      const target = event.target.closest?.(selector);
      if (!target) return;
      press = {target, id: event.pointerId, x: event.clientX, y: event.clientY,
        timer: setTimeout(fire, PRESS_MS)};
    }],
    ['pointermove', event => {
      if (press && press.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancel();
    }],
    ['pointerup', cancel], ['pointercancel', cancel], ['scroll', cancel],
    // 长按后手指抬起会触发一次 click，别让它把刚弹出的菜单关掉。
    ['click', event => { if (Date.now() < blockUntil && event.target.closest?.(selector)) { event.preventDefault(); event.stopImmediatePropagation(); } }],
    ['contextmenu', event => {
      const target = event.target.closest?.(selector);
      if (!target) return;
      event.preventDefault(); cancel();
      // 安卓长按自己也会发 contextmenu，和上面的计时器只算一次。
      if (Date.now() < blockUntil) return;
      blockUntil = Date.now() + 800; onOpen(target);
    }],
  ];
  for (const [name, handler] of handlers) document.addEventListener(name, handler, {capture: true, passive: !['click', 'contextmenu'].includes(name)});
  return () => { cancel(); for (const [name, handler] of handlers) document.removeEventListener(name, handler, {capture: true}); };
}
