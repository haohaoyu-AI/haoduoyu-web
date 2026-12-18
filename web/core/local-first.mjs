// 各页共用的一份：先显示手机里存的，后台再更新。
// 待办、碎碎念这些页面，离线功能早就把读到的内容存在手机里了（offline/cache.mjs），接进来时 read 直接传
// () => getOfflineRuntime()?.localRead(path)，不用再存一遍。离线功能不管的内容（日记目录、正文）存在这里的 localCopies。
// 单独开一个库：离线功能每次核对都要把它那几张表整张读一遍，塞进大段正文会拖慢所有页面。
const NAME = 'haoduoyu-local-copies', STORE = 'copies';
// 浏览器不让存（无痕模式之类）时，只在这次打开期间记着。
const memory = new Map();
let opening;

function openCopies() {
  if (!opening) opening = new Promise(resolve => {
    try {
      const request = indexedDB.open(NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = db.onclose = () => { db.close(); opening = null; };
        resolve(db);
      };
      request.onerror = request.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return opening;
}
// 存不了或读不到都不算错：这里只是副本，大不了像以前一样等网络。
async function runCopy(mode, work, fallback) {
  const db = await openCopies();
  if (!db) return fallback();
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE, mode), request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
}
const copyRange = prefix => IDBKeyRange.bound(prefix, prefix + '\uffff');
const heldKeys = prefix => [...memory.keys()].filter(key => key.startsWith(prefix));

export const localCopies = {
  get: key => runCopy('readonly', store => store.get(key), () => memory.get(key)),
  put: (key, value) => runCopy('readwrite', store => store.put(value, key), () => { memory.set(key, value); }),
  remove: key => runCopy('readwrite', store => store.delete(key), () => { memory.delete(key); }),
  keys: async prefix => await runCopy('readonly', store => store.getAllKeys(copyRange(prefix)), () => heldKeys(prefix)) || [],
  // 同一事务里只保留旧版混存的待发作业，清理中途关页也不会先删后丢。
  clearDiary: () => {
    const pending = row => row?.waits?.length ? {who:row.who, items:[], waits:row.waits} : null;
    return runCopy('readwrite', store => {
      const read = store.get('diary/meta');
      read.onsuccess = () => {
        const keep = pending(read.result);
        store.delete(copyRange('diary/'));
        if (keep) store.put(keep,'diary/meta');
      };
      return read;
    }, () => {
      const keep = pending(memory.get('diary/meta'));
      heldKeys('diary/').forEach(key => memory.delete(key));
      if (keep) memory.set('diary/meta',keep);
    });
  },
  clear: prefix => runCopy('readwrite', store => store.delete(copyRange(prefix)), () => { heldKeys(prefix).forEach(key => memory.delete(key)); }),
};

/**
 * 网络连着但一直没回应时，最多等 ms 毫秒：work(signal, alive) 去取，到点就中断，并和没连上网一样报错，页面照样能用手机里存的。
 * 内容多、网又慢的，每收到一段就叫一次 alive() 重新计时，正在下载的不会被掐断。
 * 给了 {stocked, patient} 的：到 ms 时先问 stocked() 手机里有没有能顶上的，没有就不掐，一共等到 patient 毫秒。
 * 只用来读。写入别套这个：中断了也可能已经存上，重发会变成两份。
 */
export async function withinTime(work, ms, signal, {stocked, patient = ms} = {}) {
  const request = new AbortController(), stop = () => request.abort();
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, {once:true});
  let timer, giveUp;
  const expired = new Promise((_, reject) => {
    giveUp = () => {
      reject(Object.assign(new Error('暂时无法连接网站，请检查网络后重试。'), {code:'NETWORK_UNAVAILABLE'}));
      stop();
    };
  });
  let round = 0;
  const alive = () => {
    const mine = ++round;
    clearTimeout(timer);
    timer = setTimeout(!stocked ? giveUp : async () => {
      const enough = await stocked();
      if (mine !== round) return;
      if (enough) giveUp(); else timer = setTimeout(giveUp, patient - ms);
    }, ms);
  };
  alive();
  try { return await Promise.race([work(request.signal, alive), expired]); }
  finally { round++; clearTimeout(timer); signal?.removeEventListener('abort', stop); }
}

/**
 * read() 取手机里存的，没有就给 undefined；load() 去网站取；show(value, saved) 负责画，saved 为 true 表示这份是手机里存的。
 * 两边同时开始，谁先到先画谁；网站的先到，手机里的就不再画，免得旧的盖住新的。
 * 网站没连上时：手机里有，就留着手机里的并返回 {value, error}；手机里也没有才抛错。
 */
export async function localFirst({read, load, show, signal}) {
  let fresh = false, kept;
  const saved = Promise.resolve().then(read).catch(() => undefined).then(value => {
    if (value === undefined || value === null || fresh || signal?.aborted) return;
    kept = {value};
    show(value, true);
  });
  try {
    const value = await load();
    if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
    fresh = true;
    show(value, false);
    return {value};
  } catch (error) {
    if (signal?.aborted || fresh) throw error;
    await saved;
    if (!kept) throw error;
    return {...kept, error};
  }
}
