// 录音待传库（IndexedDB）的内存替身。full 为真时模拟存储已满、事务中止。
export function memoryDb() {
  const rows = new Map(), memory = { rows, full: false };
  const indexedDB = {
    open(name) {
      const request = { result: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      // 「先看手机里的」那个副本库是另一个库，这里当作打不开，别和录音混在一起。
      if (name === 'haoduoyu-local-copies') { queueMicrotask(() => request.onerror?.()); return request; }
      const db = {
        close() {},
        createObjectStore() {},
        transaction() {
          const tx = {
            oncomplete: null,
            onerror: null,
            objectStore() {
              return {
                put(row) { if (memory.full) tx.failed = true; else rows.set(row.id, { ...row }); },
                delete(id) { rows.delete(id); },
                getAll() {
                  const req = { result: [...rows.values()], onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess && req.onsuccess());
                  return req;
                },
              };
            },
          };
          queueMicrotask(() => tx.failed ? tx.onabort?.() : tx.oncomplete?.());
          return tx;
        },
      };
      request.result = db;
      queueMicrotask(() => {
        request.onupgradeneeded && request.onupgradeneeded();
        request.onsuccess && request.onsuccess();
      });
      return request;
    },
  };
  return Object.assign(memory, { indexedDB });
}
