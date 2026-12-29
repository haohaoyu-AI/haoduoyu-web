// The Windows widget calls through the host page. Share the in-flight read with
// its toolbar. Reuse only after the server checks access, Beijing day and version.
function copyFocusSnapshot(current) {
  const s = current.session;
  const session = s && {...s, segments: s.segments.map(pair => [...pair])};
  return {session, today: {...current.today}, server_time: current.server_time};
}
// Always count from the original, millisecond-precise snapshot. Rounding each
// poll separately would lose fractions of a second. Never trust the device clock.
function confirmedFocusSnapshot(saved, reply) {
  const current = copyFocusSnapshot(saved), s = current.session;
  current.server_time = reply.server_time;
  if (s?.status !== "running") return current;
  const elapsed = Date.parse(reply.server_time) - Date.parse(saved.server_time);
  const room = (s.planned_seconds || 86400) * 1000 - saved.clock.focused_ms;
  const delta = Math.max(0, Math.min(elapsed, room));
  s.focused_seconds = Math.floor((saved.clock.focused_ms + delta) / 1000);
  s.remaining_seconds = s.planned_seconds === null ? null : Math.max(0, s.planned_seconds - s.focused_seconds);
  current.today.total_seconds = Math.floor((saved.clock.today_ms + delta) / 1000);
  return current;
}
export function createFocusRead(request, identity) {
  let owner, reading, saved;
  return function read(force = false) {
    const key = identity();
    if (force || key !== owner) { owner = key; reading = null; saved = null; }
    if (reading) return reading;
    const previous = saved;
    const job = request(previous?.marker || "check").then(data => {
      if (identity() !== key || job !== reading) throw new Error("专注状态已更新，请重新读取");
      if (data?.same === true) {
        if (!previous || previous.marker !== data.marker) throw new Error("请重新核对专注状态");
        if (Date.parse(data.server_time) < Date.parse(previous.server_time)) {
          saved = null;
          throw new Error("请重新核对专注时间");
        }
        return confirmedFocusSnapshot(previous, data);
      }
      saved = null;
      if (!data?.marker || !data.today || (data.session && !data.clock)) return data;
      saved = {...copyFocusSnapshot(data), marker: data.marker, clock: data.clock && {...data.clock}};
      return copyFocusSnapshot(saved);
    }).finally(() => { if (reading === job) reading = null; });
    reading = job;
    return job;
  };
}
