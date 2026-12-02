// A parser-blocking script before the stylesheets restores the theme before the first paint.
try {
  const skin = localStorage.getItem("haoduoyu.skin");
  if (["night", "plain", "journal"].includes(skin)) document.documentElement.dataset.skin = skin;
} catch {
  // The default skin also works when storage is unavailable.
}
