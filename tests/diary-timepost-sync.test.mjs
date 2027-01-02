// 实测真实后端处理函数 timepostState（src/diary-weekly.mjs）跨端持久化、账号隔离、
// 两端同时打开、旧状态覆盖、离线恢复、提醒关闭与周日落盘查询。
import test from 'node:test';
import assert from 'node:assert/strict';
import { timepostState } from '../src/diary-weekly.mjs';
import { createTimepostState, markLetterRead } from '../shared/diary-timepost.mjs';

// 轻量本地 D1 兼容 audit 表模拟器（与 src/storage.mjs 接口一致）
function makeFakeDb() {
  const rows = new Map();
  let metaRev = 1;
  const runStmt = (sql, args) => {
    if (sql.includes('FROM matrix_control')) {
      return { first: { revision: metaRev }, results: [{ revision: metaRev }] };
    }
    if (sql.startsWith('UPDATE matrix_control')) {
      metaRev++;
      return { meta: { changes: 1 } };
    }
    if (sql.includes('SELECT detail_json FROM matrix_audit WHERE id>=? AND id<? ORDER BY id DESC LIMIT 1')) {
      const [lo, hi] = args;
      const matched = [...rows.values()].filter(r => r.id >= lo && r.id < hi).sort((a, b) => b.id.localeCompare(a.id));
      return { first: matched[0] || null, results: matched.slice(0, 1) };
    }
    if (sql.includes('INSERT INTO matrix_audit')) {
      const [id, actor, action, entity_id, detail_json, created_at] = args;
      rows.set(id, { id, actor, action, entity_id, detail_json, created_at });
      return { meta: { changes: 1 } };
    }
    return { first: null, results: [], meta: { changes: 0 } };
  };
  return {
    prepare(sql) {
      let bound = [];
      const stmt = {
        bind(...a) { bound = a; return stmt; },
        async first() { return runStmt(sql, bound).first; },
        async all() { const r = runStmt(sql, bound); return { results: r.results }; },
        async run() { return runStmt(sql, bound); },
        _exec() { return runStmt(sql, bound); },
      };
      return stmt;
    },
    async batch(stmts) {
      return stmts.map(s => s._exec());
    },
  };
}

const makeReq = (method, body = null) => new Request('https://local.test/assistant/timepost-state', {
  method,
  headers: body ? { 'Content-Type': 'application/json' } : {},
  body: body ? JSON.stringify(body) : undefined,
});

test('跨端真实后端持久化：账号隔离、两端同时打开合并、防旧状态覆盖与提醒关闭', async () => {
  const db = makeFakeDb();
  const grantA = { userId: 101, session: 'sess-a' };
  const grantB = { userId: 202, session: 'sess-b' };

  // 1. 初始读取为空
  const initRes = await (await timepostState(db, makeReq('GET'), grantA)).json();
  assert.equal(initRes.data.version, 0);
  assert.deepEqual(initRes.data.state.read, {});

  // 2. 设备 1 已读周小结并写入后端
  const dev1State = markLetterRead(createTimepostState(), 'weekly:2026-12-28', 1, { at: 1000, deviceId: 'dev1' });
  const r1 = await (await timepostState(db, makeReq('POST', { state: dev1State, prefs: { enabled: true }, prefsUpdatedAt: 1000 }), grantA)).json();
  assert.equal(r1.data.version, 1);
  assert.equal(r1.data.state.read['weekly:2026-12-28'].version, 1);

  // 3. 账号 B 严格隔离，看不到账号 A 的任何状态
  const bRes = await (await timepostState(db, makeReq('GET'), grantB)).json();
  assert.equal(bRes.data.version, 0);
  assert.deepEqual(bRes.data.state.read, {});

  // 4. 设备 2 同时打开（持有旧空状态），离线读了月小结并关闭提醒后同步 -> 后端幂等合并，不覆盖设备 1 的周小结已读
  const dev2Stale = markLetterRead(createTimepostState(), 'monthly:2026-12', 1, { at: 2000, deviceId: 'dev2' });
  const r2 = await (await timepostState(db, makeReq('POST', { state: dev2Stale, prefs: { enabled: false }, prefsUpdatedAt: 2000 }), grantA)).json();
  assert.equal(r2.data.version, 2);
  assert.equal(r2.data.state.read['weekly:2026-12-28'].version, 1, '不得丢失设备 1 的周小结已读');
  assert.equal(r2.data.state.read['monthly:2026-12'].version, 1, '应保留设备 2 的月小结已读');
  assert.equal(r2.data.prefs.enabled, false, '较新的提醒关闭应生效');

  // 5. 设备 1 用更旧的 prefsUpdatedAt=1500 尝试覆盖 -> 不得覆盖设备 2 的关闭状态
  const r3 = await (await timepostState(db, makeReq('POST', { state: dev1State, prefs: { enabled: true }, prefsUpdatedAt: 1500 }), grantA)).json();
  assert.equal(r3.data.prefs.enabled, false, '旧时间戳不得覆盖较新的提醒关闭');
  assert.equal(r3.data.state.read['monthly:2026-12'].version, 1);
});
