// Re-read the visible day without rebuilding the page or interrupting an edit.
// The page-wide auto sync decides when (only after another device saved); this does the in-place update.
// Resolves false when the day was busy (typing, a pending save, an open menu) so the caller retries later.
export function createTodoDayRefresh({selection, read, apply}) {
  let flight = null;
  async function refresh() {
    const current = selection();
    if (!current) return false;
    const data = await read(current.date);
    if (selection()?.key !== current.key) return false;
    apply(current, data);
    return true;
  }
  return () => flight || (flight = refresh().finally(() => { flight = null; }));
}
