import { Database } from 'bun:sqlite';
import { AdminStore } from '../worker/lib/admin-store.ts';

/** An AdminStore over in-memory SQLite, optionally one holding an earlier release's tables. */
export function createMemoryAdminStore(
  clock: () => number = () => Date.now(),
  db = new Database(':memory:'),
) {
  db.exec('PRAGMA foreign_keys = ON');
  let alarm: number | null = null;
  const store = new AdminStore(
    {
      sql: {
        exec(sql: string, ...params: (string | number | null)[]) {
          if (sql.includes('CREATE TABLE') || sql.includes('ALTER TABLE'))
            return db.exec(sql);
          const statement = db.query(sql);
          const trimmed = sql.trim();
          if (
            trimmed.startsWith('SELECT') ||
            trimmed.startsWith('PRAGMA') ||
            sql.includes('RETURNING id')
          )
            return { toArray: () => statement.all(...params) };
          return { rowsWritten: statement.run(...params).changes };
        },
      } as unknown as SqlStorage,
      transactionSync: (fn) => db.transaction(fn)(),
      getAlarm: async () => alarm,
      setAlarm: async (at) => {
        alarm = Number(at);
      },
    },
    clock,
  );
  return { store, db, alarmAt: () => alarm };
}
