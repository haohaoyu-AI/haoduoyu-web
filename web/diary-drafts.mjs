// 草稿只在本机保留。当前窗口优先读自己的版本，重新打开 App 时再读这台设备上最近写的版本。
const volatileDrafts = new Map();

export function diaryDraft(owner,path) {
  const key = 'haoduoyu:diary-draft:' + JSON.stringify([owner,path]);
  function read(store) {
    try {
      const row = JSON.parse(globalThis[store].getItem(key));
      if (typeof row?.value === 'string' && typeof row.id === 'string' &&
          (row.version === null || Number.isSafeInteger(row.version))) return row;
    } catch { /* 存储被禁用或草稿损坏时，仍可继续写。 */ }
  }
  return {
    load() {
      return volatileDrafts.get(key) || read('sessionStorage') || read('localStorage');
    },
    write(row) {
      volatileDrafts.set(key,row);
      let durable = false;
      for (const store of ['sessionStorage','localStorage']) {
        try {
          globalThis[store].setItem(key,JSON.stringify(row));
          durable = true;
        } catch { /* 在编辑框里提示。 */ }
      }
      return durable;
    },
    acknowledge(id) {
      // 关框后回执可能迟到，不能误删新写的文字或另一个窗口的草稿。
      if (volatileDrafts.get(key)?.id === id) volatileDrafts.delete(key);
      for (const store of ['sessionStorage','localStorage']) {
        try {
          if (read(store)?.id === id) globalThis[store].removeItem(key);
        } catch { /* 下次打开仍按版本核对。 */ }
      }
    }
  };
}
