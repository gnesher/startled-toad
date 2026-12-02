import { join } from 'node:path';
import { writeCsv } from './csv.js';
import { writeReports } from './reports.js';
import columns from './internal-columns.json' with { type: 'json' };

function* internalRows(db) {
  const query = db.prepare(`
    WITH incoming AS (
      SELECT target, count(*) n, count(DISTINCT source) u FROM links
      WHERE kind='hyperlink' AND internal=1 GROUP BY target
    ), outgoing AS (
      SELECT source, sum(internal) internal_count, count(DISTINCT CASE WHEN internal=1 THEN target END) unique_internal,
        sum(1-internal) external_count, count(DISTINCT CASE WHEN internal=0 THEN target END) unique_external
      FROM links WHERE kind='hyperlink' GROUP BY source
    )
    SELECT p.url,d.depth,p.state,p.status,p.fields,p.error,i.n,i.u,o.internal_count,o.unique_internal,o.external_count,o.unique_external
    FROM pages p LEFT JOIN click_depth d ON p.url=d.url LEFT JOIN incoming i ON p.url=i.target LEFT JOIN outgoing o ON p.url=o.source
    WHERE p.state!='pending' ORDER BY p.id`);
  for (const page of query.iterate()) {
    const fields = JSON.parse(page.fields || '{}');
    if (page.state === 'blocked' || page.state === 'error') {
      fields.Status = page.error;
      fields.Indexability = 'Non-Indexable';
      fields['Indexability Status'] = page.state === 'blocked' ? 'Blocked by robots.txt' : 'Crawl error';
    }
    yield { ...fields, Address: page.url, 'URL Encoded Address': page.url, 'Status Code': page.status,
      'Crawl Depth': page.depth, Inlinks: page.n || 0, 'Unique Inlinks': page.u || 0,
      Outlinks: page.internal_count || 0, 'Unique Outlinks': page.unique_internal || 0,
      'External Outlinks': page.external_count || 0, 'Unique External Outlinks': page.unique_external || 0 };
  }
}

export function exportRun(db, dir) {
  db.exec(`
    DROP TABLE IF EXISTS temp.click_depth;
    CREATE TEMP TABLE click_depth(url TEXT PRIMARY KEY, depth INTEGER);
    CREATE INDEX temp.click_level ON click_depth(depth);
    INSERT INTO click_depth SELECT url,0 FROM pages WHERE role='seed';
  `);
  const level = db.prepare(`
    INSERT OR IGNORE INTO click_depth
    SELECT l.target, ?+1 FROM click_depth d JOIN links l ON l.source=d.url
    WHERE d.depth=? AND l.internal=1 AND l.kind IN ('hyperlink','redirect')
      AND NOT EXISTS (SELECT 1 FROM click_depth old WHERE old.url=l.target)
  `);
  for (let depth = 0; level.run(depth, depth).changes > 0; depth++) {
    // Each iteration discovers the next shortest distance from any seed.
  }
  writeCsv(join(dir, 'internal_all.csv'), columns, internalRows(db));
  writeCsv(join(dir, 'links.csv'), ['source','target','kind','raw','rel','text','internal'], db.prepare('SELECT * FROM links ORDER BY rowid').iterate());
  writeCsv(join(dir, 'issues.csv'), ['url','issue'], db.prepare('SELECT * FROM issues ORDER BY issue,url').iterate());
  writeReports(db, dir);
}
