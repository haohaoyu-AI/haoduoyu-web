// 只供本地预览和测试使用。每次打开都是一个独立的临时库。
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

export function openReadingDB() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../server/schema.sql', import.meta.url), 'utf8'));
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        bind(...values) {
          return {
            async first() { return statement.get(...values) ?? null; },
            async all() { return {results: statement.all(...values)}; }
          };
        }
      };
    },
    close() { db.close(); }
  };
}
