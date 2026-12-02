import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function openRun(dir, config) {
  if (config) mkdirSync(dir, { recursive: false });
  const db = new DatabaseSync(join(dir, 'crawl.sqlite'), { readOnly: false });
  if (!config) {
    try { return { db, config: JSON.parse(db.prepare('SELECT config FROM run').get().config) }; }
    catch (error) { db.close(); throw error; }
  }
  db.exec(`
    PRAGMA journal_mode=WAL;
    BEGIN;
    CREATE TABLE run(id TEXT PRIMARY KEY, config TEXT, started TEXT);
    CREATE TABLE pages(id INTEGER PRIMARY KEY, url TEXT UNIQUE, depth INTEGER, source TEXT,
      role TEXT, state TEXT DEFAULT 'pending', status INTEGER, fields TEXT, headers TEXT, body BLOB, error TEXT);
    CREATE INDEX queue ON pages(state,depth,id);
    CREATE TABLE links(source TEXT, target TEXT, kind TEXT, raw TEXT, rel TEXT, text TEXT, internal INTEGER);
    CREATE INDEX targets ON links(target,kind);
    CREATE INDEX sources ON links(source,kind);
    CREATE TABLE robots(origin TEXT PRIMARY KEY, rules TEXT);
    CREATE VIEW issues AS
      SELECT url, 'fetch error' issue FROM pages WHERE state='error'
      UNION ALL SELECT url, 'HTTP ' || status FROM pages WHERE status >= 400
      UNION ALL SELECT url, 'missing title' FROM pages WHERE state='done' AND status=200
        AND json_extract(fields,'$."Word Count"') IS NOT NULL AND coalesce(json_extract(fields,'$."Title 1"'),'')=''
      UNION ALL SELECT url, 'missing description' FROM pages WHERE state='done' AND status=200
        AND json_extract(fields,'$."Word Count"') IS NOT NULL AND coalesce(json_extract(fields,'$."Meta Description 1"'),'')=''
      UNION ALL SELECT url, 'duplicate title' FROM (
        SELECT url, count(*) OVER (PARTITION BY json_extract(fields,'$."Title 1"')) n
        FROM pages WHERE status=200 AND coalesce(json_extract(fields,'$."Title 1"'),'')<>'') WHERE n>1;
  `);
  db.prepare('INSERT INTO run VALUES(?,?,?)').run(randomUUID(), JSON.stringify(config), new Date().toISOString());
  const insert = db.prepare('INSERT OR IGNORE INTO pages(url,depth,source,role) VALUES(?,0,NULL,?)');
  for (const url of config.seeds) insert.run(url, 'seed');
  for (const url of config.sitemaps) insert.run(url, 'sitemap');
  db.exec('COMMIT');
  return { db, config };
}
