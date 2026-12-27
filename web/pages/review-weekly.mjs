import {renderReviewMarkdown} from '../core/review-markdown.mjs';
import {e} from '../core/dom.mjs';
import {day as bjDay, shiftDay} from '../core/review-data.mjs';

// The latest weekly report is expanded. Earlier reports keep their original text and signatures.
const day = date => /^\d{4}-\d{2}-\d{2}$/.test(String(date)) ? `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日` : String(date ?? '');
const range = report => `${day(report.period_start)} 至 ${day(report.period_end)}`;
function currentWeekStart(now) {
  const today = bjDay(now || new Date().toISOString());
  if (!today) return '';
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const offset = weekday === 0 ? -6 : 1 - weekday;
  return shiftDay(today, offset);
}
/** Weekly reports of one account, newest week first. */
export function weeklyReviews(reports = [], account) {
  return reports.filter(report => report && report.period_type === 'weekly' && report.account === account && !report.deleted_at)
    .sort((a, b) => String(b.period_end).localeCompare(String(a.period_end)) || String(b.created_at).localeCompare(String(a.created_at)));
}
/** The first sentence that is not a heading, as the one-line preview of an earlier week. */
export function weeklyPreview(markdown) {
  const line = String(markdown ?? '').split(/\r?\n/).map(text => text.trim()).find(text => text && !/^#{1,6}\s/.test(text)) || '';
  const plain = line.replace(/[*_`>#]/g, '').replace(/^[-\d.、\s]+/, '').trim();
  return plain.length > 90 ? plain.slice(0, 90) + '…' : plain;
}
// The writing workflow changed on 12/13. A date, version or mention of a writer does not prove authorship or activation.
export function weeklyRecord(report) {
  const lines = String(report.summary_md || '').split(/\r?\n/);
  let author = String(report.author || '').trim(), code = false, pending = false, active = false;
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) { code = !code; continue; }
    if (code) continue;
    const text = line.trim().replace(/^(?:#{1,6}|[-*])\s+/, '').replace(/\*\*/g, '').trim();
    const by = text.match(/^(?:作者|署名|整理人|撰写人)\s*[：:]\s*(.+)$/);
    if (!author && by) author = by[1].trim();
    const statusPrefix = /^(?:当前)?状态\s*[：:]\s*/;
    const label = text.replace(statusPrefix, '').replace(/[。.]$/, '');
    if (/^(?:草案[ ·，、｜|—-]*)?(?:等主人确认|待主人确认|待确认)$/.test(label) || /[（【(]等主人确认[）】)]$/.test(label)) pending = true;
    // A bullet about an individual change or a quoted phrase does not establish the report's status.
    if (/^(?:主人已确认[，、 ·且并]*)?已生效$/.test(label) && (!/^[-*]\s/.test(line.trim()) || statusPrefix.test(text))) active = true;
  }
  return {author, status:pending ? '等主人确认' : active ? '已生效' : ''};
}

function writingLabel(report) {
  const {author,status} = weeklyRecord(report);
  return `<span class="ai-weekly-sign">${e(author || '未署名')}</span>` +
    `<span class="ai-weekly-state" data-active="${status === '已生效'}">${status || '状态未注明'}</span>`;
}

const body = report => `<div class="review-markdown review-weekly-body">${renderReviewMarkdown(report.summary_md || '')}</div>`;
export function renderWeeklyReview(data, vm) {
  const [latest, ...older] = weeklyReviews(data.reports, vm.account);
  if (!latest) return '';
  const weekStart = currentWeekStart(vm.now);
  const isCurrentWeek = weekStart && String(latest.period_end || '') >= weekStart;
  const heading = vm.writing ? '最新周报' : isCurrentWeek ? '本周复盘' : '上周复盘';
  const label = report => vm.writing ? writingLabel(report) : '';
  const preview = report => weeklyPreview(vm.writing ? String(report.summary_md || '').split(/\r?\n/).filter(line =>
    !/^(?:作者|署名|整理人|撰写人|(?:当前)?状态)\s*[：:]/.test(line.trim().replace(/\*\*/g, ''))).join('\n') : report.summary_md);
  const pendingBadge = vm.writing || isCurrentWeek ? '' : '<span class="review-weekly-badge">本周周报待周日生成</span>';
  const earlier = older.length ? `<details class="review-weekly-older"><summary>往期周复盘（${older.length} 份）</summary>` +
    `<div class="review-weekly-tl">${older.map(report =>
    `<details class="review-weekly-week"><summary><span class="review-weekly-date">${e(range(report))}</span>${label(report)}` +
    `<span class="review-weekly-preview">${e(preview(report))}</span></summary>${body(report)}</details>`).join('')}</div></details>` : '';
  return `<section class="review-weekly" aria-label="周复盘"><div class="review-weekly-latest"><div class="review-weekly-head">` +
    `<h3 class="review-weekly-title">${e(heading)}</h3><span class="review-weekly-date">${e(range(latest))}</span>${pendingBadge}${label(latest)}</div>` +
    `${body(latest)}${earlier}</div></section>`;
}
