// 设置页断网时整页挡着，要等身份核实过才放开。拉数据有 15 分钟的间隔（window-sync.mjs），「连上没有」不能跟着等：
// 正挡着的时候，网络一回来就只核实一次身份，不拉数据，也不动没传完的队列。
// 网站亲口答了、还是同一个人才算连上（runtime.mjs 的 adoptIdentity）；没答上来、登录没了、换了人都照原来的办。
// 网络刚恢复时第一趟常常不通，再补两趟就停；之后等别的动静：网络变化、回到页面、变化号答上来了。
export const RECONNECT_WAITS_MS = [3000, 10000];
export function createReconnect(context, {setTimer = setTimeout, clearTimer = clearTimeout} = {}) {
  const {state} = context;
  let blocked = false, asking = false, tries = 0, timer = null;
  const useful = () => blocked && !context.stopped && !state.online && Boolean(state.scope) && context.online() && context.visible();
  function rest() { clearTimer(timer); timer = null; }
  async function ask() {
    rest();
    if (asking || !useful()) return;
    asking = true;
    // 正有一趟在核实就等那一趟（verify 只留一趟）。核实途中又断了网，refresh 会照实记成离线。
    try { await context.verify(); } catch { /* 没核实成：身份和手机里的内容已经按原来的规矩处理 */ }
    try { await context.refresh(); } finally { asking = false; }
    if (!useful() || tries >= RECONNECT_WAITS_MS.length) return;
    timer = setTimer(() => { void ask(); }, RECONNECT_WAITS_MS[tries++]);
    timer?.unref?.();
  }
  const quietly = () => { void ask().catch(() => {}); };
  const wake = () => { tries = 0; quietly(); };
  return {
    wake, answered: quietly, rest,
    // 页面说现在有没有东西正挡着等联网；没有就什么也不做。
    block(value) {
      if (value === blocked) return;
      blocked = value;
      if (blocked) wake(); else rest();
    }
  };
}
