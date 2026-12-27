// 原文始终完整留在节点里。按实际排版判断是否超过三行，换宽度、显示隐藏页后重新量。
const previews = new WeakMap();
let observer;
function measure(body, pending) {
  const button = previews.get(body)?.button;
  if (!button || body.dataset.notePreview !== 'closed' || !body.clientHeight) return;
  const hidden = body.scrollHeight <= body.clientHeight + 1;
  if (button.hidden === hidden) return;
  if (pending) pending.push([button, hidden]);
  else button.hidden = hidden;
}
function setOpen(body, open) {
  const {button, change} = previews.get(body);
  body.dataset.notePreview = open ? 'open' : 'closed';
  button.textContent = open ? '收起' : '展开全文';
  button.setAttribute('aria-expanded', String(open));
  if (open) button.hidden = false;
  change?.(open);
}
export function notePreview(body, {after = body, open = false, change, enabled = true} = {}) {
  if (!after.after) return;
  let info = previews.get(body);
  if (!enabled) {
    observer?.unobserve(body); info?.button.remove(); previews.delete(body);
    delete body.dataset.notePreview;
    return;
  }
  if (!info) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'notes-preview-toggle'; button.hidden = true;
    button.addEventListener('click', () => {
      const closing = body.dataset.notePreview === 'open';
      setOpen(body, !closing);
      if (closing && button.getBoundingClientRect().top < 56) body.scrollIntoView({block: 'center'});
    });
    after.after(button);
    info = {button, change};
    previews.set(body, info);
    setOpen(body, open);
  }
  if (info.text === body.textContent) return;
  if (info.text !== undefined) setOpen(body, false);
  info.text = body.textContent;
  if (typeof ResizeObserver === 'function') {
    observer ??= new ResizeObserver(entries => {
      // 先量完这一批的行高。逐条改按钮再量下一条，会让长列表反复排版。
      const pending = [];
      for (const {target} of entries) {
        if (!target.isConnected) observer.unobserve(target);
        else measure(target, pending);
      }
      for (const [button, hidden] of pending) button.hidden = hidden;
    });
    observer.unobserve(body); observer.observe(body);
  } else requestAnimationFrame(() => measure(body));
}

export function revealNoteText(body) {
  const info = previews.get(body);
  if (!info || body.dataset.notePreview === 'open') return;
  measure(body);
  if (!info.button.hidden) setOpen(body, true);
}

// 逐日旧记录没有 UUID，草稿不挂操作。今日重绘时沿用已填好的容器。
export function noteActions(article, id) {
  const existing = article.querySelector(':scope > [data-note-actions-for]');
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id || '')) {
    existing?.remove(); return;
  }
  if (existing?.dataset.noteActionsFor === id) return;
  existing?.remove();
  const actions = document.createElement('div');
  actions.dataset.noteActionsFor = id;
  article.append(actions);
}
