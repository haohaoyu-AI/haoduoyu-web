// 录音库合并索引与筛选纯逻辑：只剩长录音、日记录音；历史录音按原录制日期融入长录音，绝不迁移复制。

export const UNTAGGED_KEY = '__untagged__';
export const UNDATED_KEY = '__undated__';

const pad2 = n => String(n).padStart(2, '0');

export function validDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function isoDayOf(item) {
  if (validDay(item?.date)) return item.date;
  if (validDay(item?.business_day)) return item.business_day;
  if (typeof item?.started_at === 'number' && Number.isFinite(item.started_at)) {
    const d = new Date(item.started_at);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  if (typeof item?.started_at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(item.started_at)) {
    return item.started_at.slice(0, 10);
  }
  return '';
}

export function clockOf(item) {
  if (typeof item?.time === 'string' && /^\d{2}:\d{2}/.test(item.time)) return item.time.slice(0, 5);
  if (typeof item?.started_at === 'number' && Number.isFinite(item.started_at)) {
    const d = new Date(item.started_at);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  if (typeof item?.started_at === 'string' && item.started_at.length >= 16) {
    return item.started_at.slice(11, 16);
  }
  return '';
}

export function formatDuration(ms) {
  const sec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return (h > 0 ? `${h}:` : '') + `${pad2(m)}:${pad2(s)}`;
}

export function periodLabel(value) {
  if (!value) return '全部年月';
  if (value === UNDATED_KEY) return '日期未定';
  if (/^\d{4}$/.test(value)) return `${value}年`;
  if (/^\d{4}-\d{2}$/.test(value)) return `${value.slice(0, 4)}年${Number(value.slice(5, 7))}月`;
  if (validDay(value)) return `${value.slice(0, 4)}年${Number(value.slice(5, 7))}月${Number(value.slice(8, 10))}日`;
  return value;
}

export function dayHeading(day, todayIso) {
  if (!day) return '日期未定';
  if (todayIso && validDay(todayIso)) {
    if (day === todayIso) {
      return `今天 · ${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;
    }
    const t = new Date(`${todayIso}T00:00:00Z`);
    t.setUTCDate(t.getUTCDate() - 1);
    const yesterday = t.toISOString().slice(0, 10);
    if (day === yesterday) {
      return `昨天 · ${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;
    }
  }
  return `${day.slice(0, 4)}年${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;
}

export function shiftDaysIso(todayIso, deltaDays) {
  const base = validDay(todayIso) ? new Date(`${todayIso}T00:00:00Z`) : new Date();
  base.setUTCDate(base.getUTCDate() + deltaDays);
  return base.toISOString().slice(0, 10);
}

/** 将历史录音只读标准化为长录音视图项，绝不迁移或复制。 */
export function normalizeHistoryItem(row) {
  const playId = row?.play || row?.playId || '';
  const id = row?.id || (playId ? `history:${playId}` : '');
  const day = validDay(row?.date) ? row.date : '';
  const title = row?.title || row?.original_title || row?.raw_title || '历史录音';
  const originalTitle = row?.original_title || row?.raw_title || '';
  const rawSource = row?.origin_source || row?.source || '';
  const mappedSource = rawSource === 'dedao' ? 'dedao' : rawSource === 'import' ? 'import' : 'haoduoyu';
  return {
    ...row,
    id,
    mode: 'long',
    kind: 'history',
    isHistory: true,
    date: day,
    business_day: day,
    title,
    original_title: originalTitle && originalTitle !== title ? originalTitle : '',
    duration_ms: Number(row?.duration_ms || 0),
    source: mappedSource,
    play: playId,
    extension: row?.extension || '',
    status: row?.status || 'done',
    raw_date_hint: row?.raw_date_hint || '',
    snippet: row?.snippet || row?.summary_preview || '',
  };
}

/** 合并站内/归档长录音与历史录音，按原录制日期降序排列（无日期兜底在末尾），并按 id/play 去重。 */
export function mergeLongRecordings(baseItems = [], historyItems = []) {
  const seen = new Set();
  const out = [];
  for (const item of baseItems) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    if (item.play) seen.add(`history:${item.play}`);
    out.push(item);
  }
  for (const raw of historyItems) {
    const item = raw?.isHistory ? raw : normalizeHistoryItem(raw);
    if (!item.id || seen.has(item.id)) continue;
    if (item.play && seen.has(item.play)) continue;
    seen.add(item.id);
    if (item.play) seen.add(item.play);
    out.push(item);
  }
  return out.sort(compareRecordingDesc);
}

export function compareRecordingDesc(a, b) {
  const da = isoDayOf(a);
  const db = isoDayOf(b);
  if (da && !db) return -1;
  if (!da && db) return 1;
  if (da !== db) return db.localeCompare(da);
  const ca = clockOf(a);
  const cb = clockOf(b);
  if (ca !== cb) return cb.localeCompare(ca);
  return String(b?.id || '').localeCompare(String(a?.id || ''));
}

export function originOfItem(item, importedFn = () => false) {
  if (item?.source === 'dedao') return 'dedao';
  if (item?.source === 'import' || item?.imported || importedFn(item?.id)) return 'import';
  return 'haoduoyu';
}

export function originLabelOf(code) {
  switch (code) {
    case 'dedao': return '得到大脑';
    case 'import': return '导入';
    case 'haoduoyu': return '好多鱼';
    default: return code || '好多鱼';
  }
}

export function itemMatchesQuery(item, q, labels = []) {
  if (!q) return true;
  const needle = q.toLowerCase();
  const fields = [
    item?.title,
    item?.original_title,
    item?.raw_date_hint,
    item?.snippet,
    item?.summary,
    item?.transcript,
    item?.preview,
    ...labels,
  ];
  return fields.some(v => typeof v === 'string' && v.toLowerCase().includes(needle));
}

export function findQuerySnippet(item, q) {
  if (!q) return '';
  const needle = q.toLowerCase();
  for (const field of [item?.snippet, item?.summary, item?.transcript, item?.preview, item?.original_title]) {
    if (typeof field !== 'string' || !field) continue;
    const idx = field.toLowerCase().indexOf(needle);
    if (idx >= 0) {
      const start = Math.max(0, idx - 14);
      const end = Math.min(field.length, idx + q.length + 28);
      return (start > 0 ? '…' : '') + field.slice(start, end) + (end < field.length ? '…' : '');
    }
  }
  return '';
}

export function itemMatchesTags(item, selectedTags = [], labelsFn = () => []) {
  if (!selectedTags || !selectedTags.length) return true;
  const own = labelsFn(item.id) || [];
  if (selectedTags.includes(UNTAGGED_KEY)) return own.length === 0;
  // 多标签筛选：满足全部已选标签（交集），精准收窄范围
  return selectedTags.every(tag => own.includes(tag));
}

export function filterLibraryItems(items, options = {}) {
  const {
    mode = 'long',
    query = '',
    source = 'all',
    date = '',
    selectedTags = [],
    recent30 = false,
    todayIso = '',
    labelsFn = () => [],
    importedFn = () => false,
  } = options;
  const q = String(query || '').trim();
  const cutoff = mode === 'diary' && recent30 && !date && todayIso ? shiftDaysIso(todayIso, -29) : '';
  return items.filter(item => {
    if (!item) return false;
    if (mode === 'long' && item.mode !== 'long') return false;
    if (mode === 'diary' && item.mode !== 'diary') return false;
    if (source && source !== 'all' && originOfItem(item, importedFn) !== source) return false;
    const day = isoDayOf(item);
    if (date === UNDATED_KEY) {
      if (day) return false;
    } else if (date) {
      if (!day || !day.startsWith(date)) return false;
    } else if (cutoff && day && day < cutoff) {
      return false;
    }
    if (mode === 'long' && !itemMatchesTags(item, selectedTags, labelsFn)) return false;
    if (q && !itemMatchesQuery(item, q, labelsFn(item.id))) return false;
    return true;
  });
}

export function computeDateFacets(items) {
  const yearCounts = new Map();
  const monthCounts = new Map();
  let undated = 0;
  for (const item of items) {
    const day = isoDayOf(item);
    if (!day) {
      undated++;
      continue;
    }
    const y = day.slice(0, 4);
    const ym = day.slice(0, 7);
    yearCounts.set(y, (yearCounts.get(y) || 0) + 1);
    monthCounts.set(ym, (monthCounts.get(ym) || 0) + 1);
  }
  const years = [...yearCounts.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([year, count]) => ({ year, count }));
  const monthsByYear = year => [...monthCounts.entries()]
    .filter(([ym]) => ym.startsWith(year + '-'))
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([month, count]) => ({ month, label: `${Number(month.slice(5, 7))}月`, count }));
  return { total: items.length, years, monthsByYear, undated };
}

export function computeTagFacets(items, knownTags = [], labelsFn = () => []) {
  const counts = new Map();
  let untagged = 0;
  for (const item of items) {
    const own = labelsFn(item.id) || [];
    if (!own.length) {
      untagged++;
    } else {
      for (const t of own) counts.set(t, (counts.get(t) || 0) + 1);
    }
  }
  const ordered = [...new Set([...knownTags, ...counts.keys()])]
    .filter(name => (counts.get(name) || 0) > 0 || knownTags.includes(name))
    .map(name => ({ name, count: counts.get(name) || 0 }));
  return { total: items.length, tags: ordered, untagged };
}

export function computeDiaryMonths(items) {
  const set = new Set();
  for (const item of items) {
    const day = isoDayOf(item);
    if (day) set.add(day.slice(0, 7));
  }
  return [...set].sort((a, b) => b.localeCompare(a));
}

export function computeSourceFacets(items, importedFn = () => false) {
  const set = new Set();
  for (const item of items) set.add(originOfItem(item, importedFn));
  const order = ['haoduoyu', 'dedao', 'import'];
  return order.filter(code => set.has(code)).map(code => ({ code, label: originLabelOf(code) }));
}
