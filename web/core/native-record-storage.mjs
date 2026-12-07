// Native audio survives WebView reloads. Successful entries retain only a small receipt for App replays.
let opening;
function nativeRecordDB() {
  if (!opening) opening = new Promise((resolve, reject) => {
    const req = indexedDB.open('haoduoyu-native-recordings', 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore('recordings', { keyPath: 'id' });
      store.createIndex('owner', 'owner');
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  }).catch(error => { opening = null; throw error; });
  return opening;
}

export async function nativeRecordStorage(method, value) {
  const db = await nativeRecordDB();
  return new Promise((resolve, reject) => {
    const write = method === 'put' || method === 'delete';
    const tx = db.transaction('recordings', write ? 'readwrite' : 'readonly');
    const store = tx.objectStore('recordings');
    const req = method === 'list' ? store.index('owner').getAll(value) : store[method](value);
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = tx.onerror = () => reject(tx.error || req.error);
  });
}
