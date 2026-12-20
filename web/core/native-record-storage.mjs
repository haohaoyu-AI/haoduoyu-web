// 211 的恢复逻辑会自动处理所有原声，空结果也会确认。新短语音单独保存，旧行仍在原库核对回执。
const opening = new Map(), previousNative = Symbol('211 native');
function nativeRecordDB(previous) {
  const name = previous ? 'haoduoyu-native-recordings' : 'haoduoyu-native-recordings-212';
  if (!opening.has(name)) opening.set(name,new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore('recordings', { keyPath: 'id' });
      store.createIndex('owner', 'owner');
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  }).catch(error => { opening.delete(name); throw error; }));
  return opening.get(name);
}

async function nativeTransaction(method,value,previous) {
  const db = await nativeRecordDB(previous);
  return new Promise((resolve, reject) => {
    const write = method === 'put' || method === 'delete';
    const tx = db.transaction('recordings', write ? 'readwrite' : 'readonly');
    const store = tx.objectStore('recordings');
    const req = method === 'list' ? store.index('owner').getAll(value) : store[method](value);
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = tx.onerror = () => reject(tx.error || req.error);
  });
}

export async function nativeRecordStorage(method, value, source = value) {
  if (method === 'put' || method === 'delete') return nativeTransaction(method,value,source?.[previousNative]);
  const current = await nativeTransaction(method,value,false);
  if (method === 'get' && current) return current;
  const old = await nativeTransaction(method,value,true);
  if (method === 'get') return old && {...old,[previousNative]:true};
  const seen = new Set(current.map(row => row.id));
  return [...current,...old.filter(row => !seen.has(row.id)).map(row => ({...row,[previousNative]:true}))];
}
