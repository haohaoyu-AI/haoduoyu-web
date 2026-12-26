import {e} from './core/dom.mjs';

// 助理稿和原件并排保留。尤其不能用录音的改稿替换已写进日记的段落。
export function recordingCopy(copy, title = '') {
  if (!copy || !Number.isSafeInteger(copy.revision)) return '';
  const notice = copy.source_changed ? '来源已更新，请对照原件核对这份稿子。' :
    copy.summary_outdated ? '转写已更新，总结待核对。' : '';
  const text = copy.transcript;
  const label = copy.operation === 'retranscribe' ? '重新转写' : '转写全文';
  return `<section class="recording-copy">
    <header><strong>助理稿</strong><span>第 ${copy.revision} 版</span></header>
    ${title ? `<h3>${e(title)}</h3>` : ''}
    ${notice ? `<small>${notice}</small>` : ''}
    ${copy.summary ? `<h4>总结</h4><p>${e(copy.summary)}</p>` : ''}
    ${text ? `<details${copy.summary ? '' : ' open'}><summary>${label}</summary><p>${e(text)}</p></details>` : ''}
    ${!text && !copy.summary ? '<small>已找回空白版本，原件保留。</small>' : ''}
  </section>`;
}
