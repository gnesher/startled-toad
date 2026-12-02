import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { writeCsv } from './csv.js';

const contextColumns = ['mode','queue','pending','sitemap_evidence'];
const repairColumns = ['finding','url','destination','destination_status','destination_state','referring_pages','examples','evidence', ...contextColumns];
const coverageColumns = ['url','outcome','exclusion','http_status','error','in_sitemap','internal_hyperlink','observation', ...contextColumns];

function snapshot(db) {
  const config = JSON.parse(db.prepare('SELECT config FROM run').get().config);
  const pages = new Map();
  const counts = { fetched: 0, blocked: 0, failed: 0, pending: 0, excluded: 0 };
  for (const page of db.prepare(`
    SELECT url, state, status, error, role,
      json_extract(fields,'$."Indexability Status"') AS indexReason,
      json_extract(fields,'$."Word Count"') IS NOT NULL AS html
    FROM pages ORDER BY id`).iterate()) {
    pages.set(page.url, page);
    const outcome = { done: 'fetched', error: 'failed' }[page.state] || page.state;
    counts[outcome]++;
    page.outcome = outcome;
  }
  const hasSitemap = db.prepare("SELECT EXISTS(SELECT 1 FROM links WHERE kind='sitemap-entry' AND internal=1) AS found").get().found;
  const context = { sitemap_evidence: hasSitemap ? 'entries observed' : 'no internal entries observed', mode: config.mode, queue: counts.pending ? 'partial' : 'drained', pending: counts.pending };
  return { config, pages, counts, context, hasSitemap };
}

function* coverageRows(db, run) {
  // Union queued addresses with observed destinations, including scope exclusions.
  const rows = db.prepare(`
    WITH observed AS (
      SELECT target AS url, max(internal) internal,
        max(kind='hyperlink' AND internal=1 AND source<>target) linked,
        max(kind='sitemap-entry' AND internal=1) listed
      FROM links GROUP BY target
    )
    SELECT url,internal,linked,listed FROM observed
    UNION ALL SELECT url,1,0,0 FROM pages p WHERE NOT EXISTS
      (SELECT 1 FROM observed o WHERE o.url=p.url)
    ORDER BY url`);
  for (const row of rows.iterate()) {
    const page = run.pages.get(row.url);
    let exclusion = '', observation = '';
    if (!page) {
      run.counts.excluded++;
      if (!row.internal) exclusion = 'external origin';
      else if (run.config.mode === 'list') exclusion = 'outside input list';
      else if (!run.config.query && new URL(row.url).search) exclusion = 'query excluded';
      else exclusion = 'unqueued discovery';
    }
    if (row.listed && !row.linked) observation = 'sitemap entry without observed hyperlink from another internal URL';
    else if (run.hasSitemap && row.linked && !row.listed && page?.state === 'done' && page.status === 200 && page.html && !page.indexReason) {
      observation = 'linked indexable HTML absent from observed sitemap entries';
    }
    yield { url: row.url, outcome: page?.outcome || 'excluded', exclusion, http_status: page?.state === 'pending' ? null : page?.status,
      error: page?.state !== 'pending' ? page?.error : '', in_sitemap: row.listed, internal_hyperlink: row.linked,
      observation, ...run.context };
  }
}

function repairs(db, run) {
  const redirects = new Map();
  const canonicals = new Map();
  for (const link of db.prepare(`
    SELECT DISTINCT source,target,kind,rel FROM links WHERE kind IN ('link','redirect') ORDER BY source,target
  `).iterate()) {
    if (run.pages.get(link.source)?.state !== 'done') continue;
    if (link.kind === 'redirect') redirects.set(link.source, link.target);
    else if (link.rel.split(/\s+/).includes('canonical')) {
      if (!canonicals.has(link.source)) canonicals.set(link.source, new Set());
      canonicals.get(link.source).add(link.target);
    }
  }
  const impact = db.prepare(`SELECT count(DISTINCT source) AS n FROM links
    WHERE target=? AND kind='hyperlink' AND internal=1`);
  const examples = db.prepare(`SELECT source, min(text) AS anchor FROM links
    WHERE target=? AND kind='hyperlink' AND internal=1 GROUP BY source ORDER BY source LIMIT 3`);
  const findings = [];
  function add(finding, url, destination, evidence) {
    const page = run.pages.get(destination);
    findings.push({ finding, url, destination, destination_status: page?.state === 'pending' ? null : page?.status,
      destination_state: page?.outcome || 'outside queue', referring_pages: impact.get(url).n,
      examples: JSON.stringify(examples.all(url)), evidence, ...run.context });
  }
  for (const [url, page] of run.pages) {
    if (page.state === 'pending') continue;
    if (page.status >= 400) add('HTTP error', url, url, 'HTTP ' + page.status);
    else if (page.state === 'error') add('crawl failure', url, url, page.error);
  }
  for (const url of redirects.keys()) {
    const path = new Set();
    let end = url;
    while (redirects.has(end) && !path.has(end)) {
      path.add(end);
      end = redirects.get(end);
    }
    const target = run.pages.get(end);
    let finding;
    if (path.has(end)) finding = 'redirect loop';
    else if (target?.state !== 'pending' && target?.status >= 400) finding = 'redirect to HTTP error';
    else if (path.size >= 2) finding = 'redirect chain';
    if (finding) add(finding, url, end, [...path, end].join(' → '));
  }
  for (const [url, targets] of canonicals) {
    for (const destination of targets) {
      const target = run.pages.get(destination);
      if (targets.size > 1) add('conflicting canonical declarations', url, destination, [...targets].join(' | '));
      if (url === destination || !target || target.state === 'pending') continue;
      if (target.state === 'blocked' || target.state === 'error' || target.indexReason) {
        add('canonical target requires review', url, destination, target.error || target.indexReason);
      }
    }
  }
  return findings.sort((a,b) => b.referring_pages - a.referring_pages || a.url.localeCompare(b.url) || a.finding.localeCompare(b.finding));
}

export function writeReports(db, dir) {
  const run = snapshot(db);
  writeCsv(join(dir,'coverage.csv'), coverageColumns, coverageRows(db, run));
  writeCsv(join(dir,'coverage-summary.csv'), ['outcome','urls',...contextColumns],
    Object.entries(run.counts).map(([outcome, urls]) => ({ outcome, urls, ...run.context })));
  writeCsv(join(dir,'repairs.csv'), repairColumns, repairs(db, run));
}

export function reportSavedRun(dir) {
  const db = new DatabaseSync(join(dir,'crawl.sqlite'), { readOnly: true });
  try {
    db.exec('BEGIN');
    writeReports(db, dir);
    db.exec('COMMIT');
  } finally { db.close(); }
}
