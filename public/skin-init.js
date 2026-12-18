// A parser-blocking script before the stylesheets restores the theme before the first paint.
// 素描是默认：没选过、存的是旧的 "default"、读不到存储，都按素描；选了「暖橙」才是原来的样子（不挂 data-skin）。
{
  let skin = "sketch";
  try {
    const saved = localStorage.getItem("haoduoyu.skin");
    if (["warm", "night", "plain", "journal"].includes(saved)) skin = saved;
  } catch {
    // Storage can be unavailable; the default skin still applies.
  }
  if (skin !== "warm") document.documentElement.dataset.skin = skin;
}

// 只避免重复开屏，不用这里的标记判断权限。桥可能在 HTML 之前或之后到达。
{
  const markNativeLaunch = () => {
    const android = globalThis.HaoduoyuApp?.version || typeof globalThis.HaoduoyuVoicePort?.postMessage === 'function';
    if (android || globalThis.chrome?.webview)
      document.documentElement.dataset.nativeLaunch = 'true';
  };
  globalThis.addEventListener?.('haoduoyu-app-ready', markNativeLaunch);
  markNativeLaunch();
}
