/* Build replaces only the marked configuration. This file never caches itself. */
const SHELL_CONFIG = /* HAODUOYU_SHELL_START */ {"version":"372f76ab2d26d4a5c67a8c5ae440834ed048abc8154c7c4a4c7e6482529c96a0","assets":[{"url":"/","sha256":"6299298a55cca777beb82edf6ce942379f08b0062e9f4c39ff9af513046c02af"},{"url":"/app.js","sha256":"3c3864076d25a74c2f5a7d2f1cc4c06340f13290ea116ae404f84e220793a47e"},{"url":"/favicon.svg","sha256":"0add2ece5e8921e902546e380695cf4b7f4ed689f0d72cec41cf352bb46be56b"},{"url":"/glass.css","sha256":"d42b630bfdf0717f7356ffc08bbc654edd64d0dfa805d84ed2e225617e53163e"},{"url":"/manifest.webmanifest","sha256":"45ee2a86c9a5a0c3b630e257e6c999e38d8cfc707158346100bc1a78a8cbefc7"},{"url":"/memos.css","sha256":"32d38d0dd02dd379fa885c38e007241dc5c390387b95615de16778866f8115ab"},{"url":"/mobile.css","sha256":"daa31bc011ccebd1a5cc4bb023772168758e71ea635d33781ace78c631b9d030"},{"url":"/native-record-pcm.js","sha256":"dd7fa157a119632fe9ea2a0e6456b5917adb32b8ed467a95f08ccf70b30360a1"},{"url":"/offline.css","sha256":"4b9aebdc7c676e434f21d36ce5c1a2b19af68d182cd6aa0d7e4db385aa9fed87"},{"url":"/review.css","sha256":"c78ae96b2f220b5256464f9f49121f84aaa008b1a429701c214e0d8bcf35d2ce"},{"url":"/skin-init.js","sha256":"d0b655c0101b82c9c074005b05709ecb5c86a61e78a7ee80f165683b7cfe3747"},{"url":"/style.css","sha256":"35aceecdbc0897c80a7b3dca88a24bf14885681f09bf7b801e4a2edc43292503"},{"url":"/sw-update.css","sha256":"8a9500d0a0b8cdb2543704b28e1dba99b029afb0af3725434b3448bd3239cd23"},{"url":"/tinyasr-local.css","sha256":"6d33f6d96c16b0ea507205862464401cde6e5c85ccde6d4c1b685f7fed19162a"},{"url":"/tokens.css","sha256":"df0445059c7224750857f456d0b0bbaf187f0838e09d444d6d848546db0b477a"},{"url":"/workbench.css","sha256":"edd8fa7df1fbc57492bedaca8739a8996b46ce22437920c72dea6fbc4f271c52"}]} /* HAODUOYU_SHELL_END */;

(() => {
  'use strict';
  const ORIGIN = self.location.origin;
  const PREFIX = 'haoduoyu-shell-v1-';
  const PINS = 'haoduoyu-shell-clients-v1';
  const INTERNAL = '/__haoduoyu_sw_internal__/';
  const READY = ORIGIN + INTERNAL + 'ready';
  const ACTIVE = ORIGIN + INTERNAL + 'active';
  const VERSION = /^[a-f0-9]{64}$/;
  const CLIENT = /^[a-zA-Z0-9_-]{1,128}$/;
  const REQUIRED = ['/', '/app.js', '/tokens.css', '/mobile.css', '/style.css', '/memos.css',
    '/glass.css', '/workbench.css', '/sw-update.css', '/favicon.svg', '/manifest.webmanifest'];
  const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const allowedPath = path => REQUIRED.includes(path) || path === '/skin-init.js' || path === '/native-record-pcm.js' || /^\/[a-z0-9][a-z0-9._-]{0,99}\.css$/.test(path);
  function configuration(value) {
    if (!plain(value) || !VERSION.test(value.version) || !Array.isArray(value.assets) || value.assets.length > 64) return null;
    if (Object.keys(value).some(key => !['version', 'assets'].includes(key))) return null;
    const seen = new Set();
    for (const asset of value.assets) {
      if (!plain(asset) || Object.keys(asset).some(key => !['url', 'sha256'].includes(key)) ||
          !allowedPath(asset.url) || !VERSION.test(asset.sha256) || seen.has(asset.url)) return null;
      seen.add(asset.url);
    }
    return REQUIRED.every(path => seen.has(path)) ? value : null;
  }
  const config = configuration(SHELL_CONFIG);
  const cacheName = version => PREFIX + version;
  const requestKey = path => ORIGIN + path;
  const pinKey = id => ORIGIN + INTERNAL + 'client/' + id;
  const unavailable = () => new Response('应用外壳暂不可用，请联网后重试。', {
    status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
  });

  async function digest(bytes) {
    const result = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(result), byte => byte.toString(16).padStart(2, '0')).join('');
  }
  async function verifiedAsset(asset) {
    const response = await fetch(requestKey(asset.url), { cache: 'no-store', credentials: 'omit', redirect: 'error' });
    if (response.status !== 200 || response.redirected || response.type === 'opaque' ||
        await digest(await response.clone().arrayBuffer()) !== asset.sha256) throw new Error('SHELL_HASH_MISMATCH');
    return response;
  }
  async function ready(version) {
    if (!VERSION.test(version) || !await caches.has(cacheName(version))) return null;
    const cache = await caches.open(cacheName(version));
    try {
      const response = await cache.match(READY);
      if (!response) return null;
      const record = await response.json();
      return configuration(record.config)?.version === version && Number.isFinite(record.installedAt) ? record : null;
    } catch { return null; }
  }
  async function install() {
    if (!config) throw new Error('SHELL_CONFIG_MISSING');
    const existing = await ready(config.version);
    if (existing && JSON.stringify(existing.config) === JSON.stringify(config)) {
      const cache = await caches.open(cacheName(config.version));
      const present = await Promise.all(config.assets.map(async asset => {
        const response = await cache.match(requestKey(asset.url));
        return response && await digest(await response.arrayBuffer()) === asset.sha256;
      }));
      if (present.every(Boolean)) return;
    }
    // Validate the whole generation before publishing any newly downloaded file.
    const responses = await Promise.all(config.assets.map(verifiedAsset));
    const existed = await caches.has(cacheName(config.version));
    const cache = await caches.open(cacheName(config.version));
    try {
      for (let index = 0; index < config.assets.length; index++)
        await cache.put(requestKey(config.assets[index].url), responses[index]);
      await cache.put(READY, Response.json({ config, installedAt: Date.now() }));
    } catch (error) {
      if (!existed) await caches.delete(cacheName(config.version));
      throw error;
    }
  }
  async function pin(id, version) {
    if (!CLIENT.test(id || '') || !await ready(version)) return;
    await (await caches.open(PINS)).put(pinKey(id), Response.json({ version }));
  }
  async function pinned(id) {
    if (!CLIENT.test(id || '')) return null;
    try {
      const response = await (await caches.open(PINS)).match(pinKey(id));
      const version = response && (await response.json()).version;
      return VERSION.test(version) ? version : null;
    } catch { return null; }
  }
  async function activate() {
    if (!config || !await ready(config.version)) throw new Error('SHELL_NOT_READY');
    const metadata = await caches.open(PINS);
    const keep = new Set([config.version]);
    try {
      const previous = await metadata.match(ACTIVE);
      const version = previous && (await previous.json()).version;
      if (VERSION.test(version) && await ready(version)) keep.add(version);
    } catch {}
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const live = new Set(windows.map(client => client.id));
    for (const request of await metadata.keys()) {
      if (request.url === ACTIVE) continue;
      const id = new URL(request.url).pathname.slice((INTERNAL + 'client/').length);
      const version = await pinned(id);
      if (live.has(id) && version && await ready(version)) keep.add(version);
      else await metadata.delete(request);
    }
    const generations = [];
    for (const name of await caches.keys()) {
      if (!name.startsWith(PREFIX)) continue;
      const version = name.slice(PREFIX.length), record = await ready(version);
      if (record) generations.push({ version, installedAt: record.installedAt });
    }
    // Preserve one complete previous generation even after browser shutdown or
    // a navigation whose browser supplied no resultingClientId. Rollback can reuse it.
    const previous = generations.filter(item => item.version !== config.version)
      .sort((a, b) => b.installedAt - a.installedAt)[0];
    if (previous) keep.add(previous.version);
    for (const name of await caches.keys())
      if (name.startsWith(PREFIX) && !keep.has(name.slice(PREFIX.length))) await caches.delete(name);
    await metadata.put(ACTIVE, Response.json({ version: config.version }));
    // No clients.claim(): installing for the first time must not take over a
    // document that has already loaded some files from the network.
  }
  async function intact(asset, generation) {
    try {
      const response = await (await caches.open(cacheName(generation))).match(requestKey(asset.url));
      return Boolean(response) && await digest(await response.arrayBuffer()) === asset.sha256;
    } catch { return false; } // An unreadable copy is downloaded again, like a damaged one.
  }
  let updating = false;
  async function refresh(asset, generation) {
    try {
      // Every release changes "/" because it carries the shell version, so this small page alone tells
      // whether anything is new. Other files are downloaded again only when their cached bytes are wrong.
      if (asset.url !== '/' && await intact(asset, generation)) {
        if (asset.url !== '/app.js') return;
        // Every page loads app.js, including the Windows cached page that is never navigated through here.
        asset = config.assets.find(item => item.url === '/');
        generation = config.version;
      }
      const response = await verifiedAsset(asset);
      await (await caches.open(cacheName(generation))).put(requestKey(asset.url), response);
    } catch (error) {
      if (error.message === 'SHELL_HASH_MISMATCH' && !updating && !self.registration?.installing && !self.registration?.waiting) {
        updating = true;
        try { await self.registration.update(); } catch {} finally { updating = false; }
      }
    }
  }
  async function shellResponse(event, url, navigation) {
    const requested = navigation ? null : url.searchParams.get('__shell');
    if (requested !== null && !VERSION.test(requested)) return { response: unavailable() };
    const version = navigation ? config.version : requested || await pinned(event.clientId) || config.version;
    const record = await ready(version);
    if (!record) return { response: unavailable() };
    const path = navigation ? '/' : url.pathname;
    const asset = record.config.assets.find(item => item.url === path);
    if (!asset) return { response: await fetch(event.request, { cache: 'no-store' }) };
    const id = navigation ? event.resultingClientId || event.clientId : event.clientId;
    await pin(id, version);
    const cache = await caches.open(cacheName(version));
    let response = await cache.match(requestKey(path));
    if (!response) {
      try {
        response = await verifiedAsset(asset);
        await cache.put(requestKey(path), response.clone());
      } catch { return { response: unavailable() }; }
    }
    // The worklet is pinned by this shell's digest. Reuse it for each new AudioContext.
    if (path === '/native-record-pcm.js') return { response };
    return { response, background: refresh(asset, version) };
  }
  function networkOnly(path) {
    return path === '/api/v1' || path.startsWith('/api/v1/') ||
      ['/health', '/auth', '/login', '/logout'].some(prefix => path === prefix || path.startsWith(prefix + '/'));
  }
  let activating = false, skipTimer = null;
  const SKIP_WAIT_MS = 1500, SKIP_RETRY_MS = 300, MAX_SKIP_RETRIES = 10;
  function clearSkipTimer() {
    if (skipTimer !== null && typeof clearTimeout === 'function') clearTimeout(skipTimer);
    skipTimer = null;
  }
  function scheduleSkipWaiting(attempt = 0) {
    clearSkipTimer();
    if (activating || typeof setTimeout !== 'function') return;
    skipTimer = setTimeout(() => {
      skipTimer = null;
      if (activating) return;
      const state = self.serviceWorker?.state;
      if (state === 'activating' || state === 'activated' || state === 'redundant') return;
      if (state && state !== 'installed' && attempt < MAX_SKIP_RETRIES) {
        scheduleSkipWaiting(attempt + 1);
        return;
      }
      Promise.resolve(self.skipWaiting()).catch(() => {});
    }, attempt ? SKIP_RETRY_MS : SKIP_WAIT_MS);
  }
  // Activate only after every shell asset passes its integrity check and the
  // install job settles so queued client registration messages cannot race
  // active worker shutdown. Existing documents stay pinned; new navigations get the new shell.
  self.addEventListener('install', event => event.waitUntil(install().then(() => scheduleSkipWaiting())));
  self.addEventListener('activate', event => {
    activating = true;
    clearSkipTimer();
    event.waitUntil(activate());
  });
  self.addEventListener('fetch', event => {
    const url = new URL(event.request.url);
    if (url.origin !== ORIGIN) return;
    if (networkOnly(url.pathname)) {
      event.respondWith(fetch(event.request, { cache: 'no-store' }));
      return;
    }
    if (!config || event.request.method !== 'GET') return;
    const navigation = event.request.mode === 'navigate' && ['/', '/index.html'].includes(url.pathname);
    if (!navigation && !allowedPath(url.pathname)) return;
    const task = shellResponse(event, url, navigation);
    event.respondWith(task.then(result => result.response));
    event.waitUntil(task.then(result => result.background).catch(() => {}));
  });
  self.addEventListener('message', event => {
    const source = event.source;
    if (!source || source.type !== 'window') return;
    try { if (new URL(source.url).origin !== ORIGIN) return; } catch { return; }
    if (event.data?.type === 'HAODUOYU_SHELL_CLIENT_VERSION')
      event.waitUntil(pin(source.id, event.data.version));
    if (event.data?.type === 'HAODUOYU_SHELL_ACTIVATE') {
      clearSkipTimer();
      event.waitUntil(self.skipWaiting()); // Retain compatibility with older update buttons.
    }
  });
})();
