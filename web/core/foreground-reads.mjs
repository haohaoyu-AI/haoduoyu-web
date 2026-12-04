// Only compare successful business reads belonging to the currently displayed PWA page.
// A stable response leaves the live DOM (including open details and focus) untouched.
const endpoints = {
  ideas: /^\/ideas$/,
  "ai-reports": /^\/(ai-reports(?:\/one-page)?|work-reminders|review\/(reports|ai))$/,
  notes: /^\/(note-entries(?:\/(?:labels|month))?|daily-notes|daily-scores|diary-titles\/[\d-]+)$/,
  review: /^\/review\//,
  todos: /^\/(unscheduled-todos|todo-templates)$/,
  settings: /^\/(todo-preferences|api-keys|audit|review\/ai(?:\/models)?)$/
};
let current;
async function fingerprint(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).join(",");
}
export function observePageRead(page, path, options, stamp) {
  if (!globalThis.crypto?.subtle || options.method && options.method !== "GET" || !endpoints[page]?.test(path.split("?")[0])) return;
  // Later review pages are pinned to the first page's revision. Re-read the first page to detect changes.
  if (path.includes("&read_revision=")) return;
  if (current?.stamp !== stamp) current = {stamp, reads:new Map()};
  const pageReads = current;
  const headers = options.headers, envelope = options.envelope;
  const key = JSON.stringify([path, headers, Boolean(envelope)]);
  return value => {
    if (current === pageReads) pageReads.reads.set(key, {path, headers, envelope, digest:fingerprint(value).catch(() => null)});
  };
}
export async function pageReadsChanged(stamp, read, signal) {
  if (current?.stamp !== stamp || !current.reads.size) return true;
  const results = await Promise.all([...current.reads.values()].map(async previous => {
    const {path, headers, envelope} = previous;
    try {
      const data = await read(path, {headers, envelope, signal, suppressAuthRedirect:true});
      return await previous.digest !== await fingerprint(data);
    } catch (error) {
      if ([401,403,404,409].includes(error.status)) return true;
      throw error;
    }
  }));
  return results.some(Boolean);
}
