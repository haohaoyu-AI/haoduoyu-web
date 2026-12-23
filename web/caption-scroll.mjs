// The scroll position belongs to this recording only. Never write captions to storage.
export function captionWindow(view, latest, state = {}) {
  let touching = false;
  const atEnd = () => view.scrollHeight - view.clientHeight - view.scrollTop <= 2;
  function indicate() { latest.hidden = !state.reading; }
  function refresh() {
    if (!view.clientHeight) return;
    if (!state.reading && !touching) view.scrollTop = view.scrollHeight;
    else if (state.reading && !touching) view.scrollTop = state.top;
    indicate();
  }
  function track() {
    if (!view.clientHeight) return;
    state.top = view.scrollTop;
    state.reading = !atEnd();
    indicate();
  }
  view.addEventListener('scroll', track, {passive:true});
  view.addEventListener('touchstart', () => { touching = true; }, {passive:true});
  const end = () => { touching = false; track(); };
  view.addEventListener('touchend', end, {passive:true});
  view.addEventListener('touchcancel', end, {passive:true});
  latest.addEventListener('click', () => {
    state.reading = false;
    touching = false;
    refresh();
  });
  const size = typeof ResizeObserver === 'function' ? new ResizeObserver(refresh) : null;
  size?.observe(view);
  indicate();
  return {refresh, disconnect:() => size?.disconnect()};
}

// Android 5.3.6 truncates committed captions to the last 1200 UTF-16 units.
// Retain only a verified displaced prefix. Never save the interim last line:
// recognition can revise that line and "paused"/"reconnecting" are UI hints.
export function displacedCaption(previous, next) {
  if (next.length < 1200 || previous.length < 32 || next.startsWith(previous)) return '';
  const end = previous.lastIndexOf('\n');
  const stable = end < 0 ? previous : previous.slice(0, end);
  if (!stable || next.startsWith(stable)) return '';
  const key = next.slice(0, 32);
  for (let offset = stable.indexOf(key, 1); offset > 0; offset = stable.indexOf(key, offset + 1)) {
    if (next.startsWith(stable.slice(offset))) return stable.slice(0, offset);
  }
  return '';
}

// 字幕旁边的一行小字：现在是云端字幕，或为什么没用上。没打开云端字幕时一直是空的，也不占地方。
let captionSource = '';
function paintCaptionSource() {
  const note = document.querySelector('#phone-pause .live-cap-source');
  if (!note) return;
  note.textContent = captionSource;
  note.hidden = !captionSource;
}
export function setCaptionSource(text) {
  if (captionSource === text) return;
  captionSource = text;
  paintCaptionSource();
}

function attachPhone(words) {
  const stack = words.parentElement;
  const view = document.createElement('div');
  view.className = 'live-cap-window';
  view.tabIndex = 0;
  view.setAttribute('aria-label', '实时字幕');
  const prior = document.createTextNode('');
  const latest = document.createElement('button');
  latest.type = 'button';
  latest.className = 'live-cap-latest';
  latest.textContent = '↓ 回到最新';
  stack.classList.add('live-cap-stack');
  const note = document.createElement('small');
  note.className = 'live-cap-source';
  note.setAttribute('role', 'status');
  stack.append(note, view, latest);
  paintCaptionSource();
  // The native renderer owns #phone-words and may reset its scrollTop at any
  // time. Only its outer viewport scrolls, so it cannot move a reader's place.
  view.append(prior, words);
  const position = captionWindow(view, latest);
  let previous = '';
  function sync() {
    const next = words.textContent;
    if (previous !== next) {
      const removed = displacedCaption(previous, next);
      if (removed) prior.appendData(removed);
      previous = next;
    }
    stack.classList.toggle('live-cap-hidden', words.hidden);
    position.refresh();
  }
  const observer = new MutationObserver(sync);
  observer.observe(words, {attributes:true, attributeFilter:['hidden'], childList:true, characterData:true, subtree:true});
  sync();
  return () => { observer.disconnect(); position.disconnect(); };
}

export function observePhoneCaptions() {
  if (typeof MutationObserver !== 'function' || !document.body) return;
  let current, release;
  const update = () => {
    const words = document.getElementById('phone-pause')?.querySelector('#phone-words');
    if (words === current) return;
    release?.();
    current = words;
    release = words ? attachPhone(words) : null;
  };
  // Each take gets a new top-level bar. Stop observing it on finish or logout.
  new MutationObserver(update).observe(document.body, {childList:true});
  update();
}
