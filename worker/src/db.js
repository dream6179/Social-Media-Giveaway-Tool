// Unified SQLite adapter supporting:
// 1. Cloudflare Durable Object SQLite (ctx.storage.sql)
// 2. Cloudflare D1 (env.DB)
// 3. Node.js built-in node:sqlite (for local automated testing)

export function createDoSqlAdapter(sqlStorage) {
  return {
    driver: 'do-sqlite',
    async exec(sql) {
      sqlStorage.exec(sql);
    },
    async query(sql, params = []) {
      const cursor = sqlStorage.exec(sql, ...params);
      return cursor.toArray();
    },
    async first(sql, params = []) {
      const cursor = sqlStorage.exec(sql, ...params);
      const rows = cursor.toArray();
      return rows.length > 0 ? rows[0] : null;
    },
    async run(sql, params = []) {
      const cursor = sqlStorage.exec(sql, ...params);
      // Consume cursor so rowsWritten is accurate in DO SQLite
      const rows = cursor.toArray();
      return {
        changes: cursor.rowsWritten ?? rows.length,
        rows
      };
    }
  };
}

export function createD1Adapter(d1) {
  return {
    driver: 'd1',
    async exec(sql) {
      await d1.exec(sql);
    },
    async query(sql, params = []) {
      const res = await d1.prepare(sql).bind(...params).all();
      return res.results || [];
    },
    async first(sql, params = []) {
      const res = await d1.prepare(sql).bind(...params).first();
      return res ?? null;
    },
    async run(sql, params = []) {
      const res = await d1.prepare(sql).bind(...params).all();
      return {
        changes: res.meta?.changes ?? 0,
        rows: res.results || []
      };
    }
  };
}

export function createNodeSqliteAdapter(databaseSync) {
  return {
    driver: 'node-sqlite',
    async exec(sql) {
      databaseSync.exec(sql);
    },
    async query(sql, params = []) {
      const stmt = databaseSync.prepare(sql);
      return stmt.all(...params);
    },
    async first(sql, params = []) {
      const stmt = databaseSync.prepare(sql);
      const row = stmt.get(...params);
      return row ?? null;
    },
    async run(sql, params = []) {
      const stmt = databaseSync.prepare(sql);
      if (/\bRETURNING\b/i.test(sql)) {
        const rows = stmt.all(...params);
        return { changes: rows.length, rows };
      }
      const info = stmt.run(...params);
      return { changes: Number(info.changes ?? 0), rows: [] };
    }
  };
}
