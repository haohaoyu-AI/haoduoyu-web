// 分层标签 + 置顶标签（Claude，2026-12-04）
// 标签名里写一个斜杠就是子标签：「大小便/大便」挂在「大小便」下面。数据不变，只改显示。
// 置顶最多 3 个，存在本机浏览器里，排在标签条最前面，带 📌。
export const LABEL_SEP = '/';
export const MAX_PINS = 3;
const PIN_KEY = 'hdy-note-label-pins';

export const parentOf = name => name.includes(LABEL_SEP) ? name.slice(0, name.indexOf(LABEL_SEP)).trim() : '';
export const shortName = name => name.includes(LABEL_SEP) ? name.slice(name.indexOf(LABEL_SEP) + 1).trim() : name;

/** 选了大类，也算它下面所有子标签。 */
export function labelMatches(labels, selected) {
  if (!selected) return true;
  return labels.some(label => label === selected || label.startsWith(selected + LABEL_SEP));
}

/** 把标签排成 [{name, children:[完整名]}]，大类没单独建也会出现。 */
export function groupLabels(names) {
  const groups = new Map();
  for (const name of names) {
    const parent = parentOf(name);
    if (!parent) { if (!groups.has(name)) groups.set(name, []); continue; }
    if (!groups.has(parent)) groups.set(parent, []);
    if (!groups.get(parent).includes(name)) groups.get(parent).push(name);
  }
  return [...groups].map(([name, children]) => ({name, children}));
}

export function readPins() {
  try {
    const value = JSON.parse(localStorage.getItem(PIN_KEY) || '[]');
    return Array.isArray(value) ? value.filter(item => typeof item === 'string').slice(0, MAX_PINS) : [];
  } catch { return []; }
}
/** 切换置顶；返回提示文字（满了时）或空字符串。 */
export function togglePin(name) {
  const pins = readPins();
  let next;
  if (pins.includes(name)) next = pins.filter(item => item !== name);
  else if (pins.length >= MAX_PINS) return `最多置顶 ${MAX_PINS} 个，先取消一个再钉。`;
  else next = [...pins, name];
  try { localStorage.setItem(PIN_KEY, JSON.stringify(next)); } catch { return '这台设备存不了置顶设置。'; }
  return '';
}

function chip(text, value, pressed, extra = {}) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'notes-label-chip';
  button.dataset.labelChip = value; button.textContent = text;
  button.setAttribute('aria-pressed', String(pressed));
  for (const [key, val] of Object.entries(extra)) button.dataset[key] = val;
  return button;
}

/**
 * 时间轴上方的一排标签：全部 → 置顶 → 各大类（有子标签的带 ▾，点开在下面多一小排）。
 * open 是当前展开的大类名。
 */
export function paintLabelChips(container, names, selected, open) {
  if (!container) return;
  const pins = readPins();
  const groups = groupLabels(names);
  const row = document.createElement('div'); row.className = 'notes-label-chip-row';
  row.append(chip('全部', '', !selected));
  for (const pin of pins) {
    const node = chip('📌 ' + shortName(pin), pin, selected === pin);
    node.classList.add('is-pinned'); node.title = pin; row.append(node);
  }
  for (const group of groups) {
    const active = selected === group.name || parentOf(selected) === group.name;
    if (group.children.length) {
      const node = chip(group.name + (open === group.name ? ' ▴' : ' ▾'), group.name, active, {labelGroup: group.name});
      node.setAttribute('aria-expanded', String(open === group.name)); row.append(node);
    } else if (!pins.includes(group.name)) row.append(chip(group.name, group.name, active));
  }
  const parts = [row];
  const opened = groups.find(group => group.name === open && group.children.length);
  if (opened) {
    const sub = document.createElement('div'); sub.className = 'notes-label-chip-sub';
    sub.append(chip('全部' + opened.name, opened.name, selected === opened.name));
    for (const child of opened.children) sub.append(chip(shortName(child), child, selected === child));
    parts.push(sub);
  }
  container.replaceChildren(...parts);
}

/** 写碎碎念时的多选框：子标签收进大类里，有勾选就自动展开。 */
export function buildLabelOptions(available, itemId) {
  const box = (value, text) => {
    const label = document.createElement('label'), input = document.createElement('input');
    input.type = 'checkbox'; input.value = value; input.dataset.noteLabel = itemId;
    label.append(input, document.createTextNode(text)); return label;
  };
  return groupLabels(available).map(group => {
    if (!group.children.length) return box(group.name, group.name);
    const details = document.createElement('details'), summary = document.createElement('summary');
    details.className = 'note-label-group'; summary.textContent = group.name;
    details.append(summary);
    if (available.includes(group.name)) details.append(box(group.name, '只记' + group.name));
    for (const child of group.children) details.append(box(child, shortName(child)));
    return details;
  });
}
