// 少字版（2026-12-16）：只有图标的按钮，手机上按住半秒，在按钮上方出一行小字，松手就收。
// 电脑上靠 title 悬停提示，这里不管鼠标。只认带 data-tip 的按钮；碎碎念每条里的标签（data-unlabel-id）不带，那里的长按是「去掉标签」。
const HOLD_MS = 500;

export function installIconTips(doc = globalThis.document) {
  if (!doc?.addEventListener || doc.iconTipsInstalled) return () => {};
  doc.iconTipsInstalled = true;
  let press = null, bubble = null, blockUntil = 0;
  const hide = () => { bubble?.remove(); bubble = null; };
  const cancel = () => { if (press) clearTimeout(press.timer); press = null; hide(); };
  // 提示出来过，松手后跟着的那一下点击不算；没出来就照常点。
  const release = () => { const shown = Boolean(bubble); cancel(); blockUntil = shown ? Date.now() + 800 : 0; };
  const show = () => {
    const target = press?.target;
    if (!target?.isConnected || !target.dataset.tip) return;
    bubble = doc.createElement('div');
    bubble.className = 'icon-tip'; bubble.setAttribute('role', 'tooltip'); bubble.textContent = target.dataset.tip;
    doc.body.append(bubble);
    const box = target.getBoundingClientRect(), tip = bubble.getBoundingClientRect(), width = doc.documentElement?.clientWidth || 360;
    const left = Math.min(Math.max(8, box.left + box.width / 2 - tip.width / 2), width - tip.width - 8);
    const top = box.top - tip.height - 10;
    bubble.style.left = left + 'px';
    bubble.style.top = (top < 8 ? box.bottom + 10 : top) + 'px';
    // 松手时浏览器会补一下点击，那一下不算点按钮。
    blockUntil = Number.POSITIVE_INFINITY;
  };
  const handlers = [
    ['pointerdown', event => {
      cancel(); blockUntil = 0;
      if (event.pointerType === 'mouse' || event.isPrimary === false) return;
      const target = event.target.closest?.('[data-tip]');
      if (!target || target.disabled) return;
      press = {target, id: event.pointerId, x: event.clientX, y: event.clientY, timer: setTimeout(show, HOLD_MS)};
    }],
    ['pointermove', event => {
      if (press && press.id === event.pointerId && !bubble && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancel();
    }],
    ['pointerup', release], ['pointercancel', release], ['scroll', release],
    ['click', event => {
      if (Date.now() < blockUntil && event.target.closest?.('[data-tip]')) { event.preventDefault(); event.stopImmediatePropagation(); }
      blockUntil = 0;
    }],
    // 安卓长按会弹系统菜单，图标按钮上不要。
    ['contextmenu', event => { if (event.target.closest?.('[data-tip]')) event.preventDefault(); }],
  ];
  for (const [name, handler] of handlers) doc.addEventListener(name, handler, {capture: true, passive: !['click', 'contextmenu'].includes(name)});
  return () => {
    cancel(); doc.iconTipsInstalled = false;
    for (const [name, handler] of handlers) doc.removeEventListener(name, handler, {capture: true});
  };
}
