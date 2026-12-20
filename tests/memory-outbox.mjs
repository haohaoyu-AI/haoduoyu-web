// 录音待传库（IndexedDB）的内存替身。full 为真时模拟存储已满、写入的事务中止；failDelete 为真时删除的事务中止。
// 和真的一样：事务里的请求都回来了才算完；删除在事务完成时才生效，中止了就一行不动。
export function memoryDb() {
  const rows = new Map(), memory = { rows, full: false, failDelete: false };
  const indexedDB = {
    open(name) {
      const request = { result: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      // 「先看手机里的」那个副本库是另一个库，这里当作打不开，别和录音混在一起。
      if (name === 'haoduoyu-local-copies') { queueMicrotask(() => request.onerror?.()); return request; }
      const db = {
        close() {},
        createObjectStore() {},
        transaction() {
          const deletes = [];
          const tx = {
            oncomplete: null,
            onerror: null,
            waiting: 0,
            objectStore() {
              return {
                put(row) { if (memory.full) tx.failed = true; else rows.set(row.id, { ...row }); },
                delete(id) { if (memory.failDelete) tx.failed = true; else deletes.push(id); },
                getAll() {
                  const req = { result: [...rows.values()], onsuccess: null, onerror: null };
                  tx.waiting++;
                  queueMicrotask(() => { req.onsuccess && req.onsuccess(); tx.waiting--; });
                  return req;
                },
              };
            },
          };
          const end = () => {
            if (tx.waiting) { queueMicrotask(end); return; }
            if (tx.failed) { tx.onabort?.(); return; }
            for (const id of deletes) rows.delete(id);
            tx.oncomplete?.();
          };
          queueMicrotask(end);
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
