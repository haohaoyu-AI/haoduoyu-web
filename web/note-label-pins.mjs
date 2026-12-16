// 置顶标签（Claude，2026-12-04）：钉住的标签变成「今日碎碎念 / 时间轴 / 标签」旁边的按钮，点一下直接看这个标签的记录。
// 置顶存在本机浏览器里，最多 3 个；从没设置过时默认钉「大便统计」（旧名「大小便记录/大便」）。
// 2026-12-08 Claude：站长在 A 设备上钉好，换到 B 设备（公司/家里电脑、手机 App）就没了，
// 因为每台设备各存各的；而旧默认标签已不存在，会被清掉。先把默认改成站长实际在用的「大便统计」，
// 任何设备第一次打开都会自动钉上；跨设备同步置顶需要后台存储，另做。
export const MAX_PINS = 3;
const PIN_KEY = 'hdy-note-label-pins-v2';
// 旧版本的记录：很多设备上已被清成空列表（旧默认标签不存在），所以空的旧记录不再算数，改用新默认。
const OLD_PIN_KEY = 'hdy-note-label-pins';
const DEFAULT_PINS = ['大便统计'];

export const shortName = name => name.includes('/') ? name.slice(name.lastIndexOf('/') + 1).trim() : name;

/** 选了「大小便记录」，它下面的「大小便记录/大便」等也一起显示。 */
export function labelMatches(labels, selected) {
  if (!selected) return true;
  return labels.some(label => label === selected || label.startsWith(selected + '/'));
}

export function readPins() {
  try {
    let raw = localStorage.getItem(PIN_KEY);
    if (raw === null) {
      const old = JSON.parse(localStorage.getItem(OLD_PIN_KEY) || 'null');
      if (!Array.isArray(old) || !old.some(item => typeof item === 'string')) return DEFAULT_PINS.slice();
      raw = JSON.stringify(old);
    }
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter(item => typeof item === 'string').slice(0, MAX_PINS) : [];
  } catch { return DEFAULT_PINS.slice(); }
}

/** 标签被删掉后，置顶里也跟着去掉（只在标签列表已核实时调用）。 */
export function prunePins(existing) {
  const pins = readPins(), kept = pins.filter(name => existing.has(name));
  if (kept.length === pins.length) return;
  try { localStorage.setItem(PIN_KEY, JSON.stringify(kept)); } catch { /* 存不了就只在这次显示里去掉 */ }
}

/** 切换置顶；满了或存不了时返回提示文字，成功返回空字符串。 */
export function togglePin(name) {
  const pins = readPins();
  let next;
  if (pins.includes(name)) next = pins.filter(item => item !== name);
  else if (pins.length >= MAX_PINS) return `最多置顶 ${MAX_PINS} 个，先取消一个再钉。`;
  else next = [...pins, name];
  try { localStorage.setItem(PIN_KEY, JSON.stringify(next)); } catch { return '这台设备存不了置顶设置。'; }
  return '';
}

export function pinButton(name) {
  const pins = readPins(), pin = document.createElement('button');
  pin.type = 'button'; pin.className = 'icon-btn plain notes-label-pin';
  pin.dataset.notesAction = 'pin-label'; pin.dataset.labelName = name;
  // 少字版（2026-12-16）：只留 📌，置顶了的亮起来；读屏照样念「置顶」或「取消置顶」。
  // 带 data-tip：手机上按住半秒只出小字，松手那一下不算点，不会改掉置顶。
  pin.textContent = '📌'; pin.title = pin.dataset.tip = pins.includes(name) ? '取消置顶' : '置顶';
  pin.setAttribute('aria-label', `${pin.title}标签 ${name}`);
  pin.setAttribute('aria-pressed', String(pins.includes(name)));
  return pin;
}

/** 视图切换旁边的置顶按钮；active 是时间轴当前筛选的标签（不在时间轴时为空）。 */
export function paintPinShortcuts(container, active) {
  if (!container) return;
  const pins = readPins();
  container.hidden = !pins.length;
  container.replaceChildren(...pins.map(name => {
    const button = document.createElement('button');
    button.type = 'button'; button.dataset.pinLabel = name; button.title = '看「' + name + '」的记录';
    button.textContent = '📌 ' + shortName(name);
    button.setAttribute('aria-pressed', String(active === name));
    return button;
  }));
}
