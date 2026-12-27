// 列表和日历共用同一套单、双书签。图标的文字含义由按钮给出。
export const diaryBookmark = monthly => `<svg class="dj-bookmark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${monthly ?
  '<path d="M9 2h11a1 1 0 0 1 1 1v15l-3-2V6a2 2 0 0 0-2-2H9z"/><path d="M4 6h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4V7a1 1 0 0 1 1-1z"/>' :
  '<path d="M6 2h12a1 1 0 0 1 1 1v19l-7-4.5L5 22V3a1 1 0 0 1 1-1z"/>'}</svg>`;
