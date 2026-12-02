import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import robotsParser from 'robots-parser';
import { extract, address } from './extract.js';
import { openRun } from './store.js';
import { exportRun } from './export.js';

const agent = 'StartledToad';
const maxBytes = 16 * 1024 * 1024;

function integer(value, min, name) {
  if (!Number.isSafeInteger(value) || value < min) throw new Error('Invalid ' + name);
  return value;
}

function settings(options) {
  const urls = values => [...new Set(values.map(value => {
    const url = address(value);
    if (!url) throw new Error('Invalid HTTP URL: ' + value);
    return url;
  }))];
  const seeds = urls(options.seeds || []);
  const mode = options.mode || 'spider';
  if (!seeds.length || !['spider', 'list'].includes(mode)) throw new Error('Provide seeds and spider or list mode');
  const sitemaps = urls(options.sitemaps || []);
  if (mode === 'list' && sitemaps.length) throw new Error('Sitemaps require spider mode');
  const origins = [...new Set([...seeds, ...urls(options.origins || [])].map(url => new URL(url).origin))];
  if (sitemaps.some(url => !origins.includes(new URL(url).origin))) throw new Error('Sitemap outside allowed origins');
  return { seeds, sitemaps, origins, mode, query: options.query !== false, storeHtml: !!options.storeHtml,
    delay: integer(options.delay ?? 250, 0, 'delay'), batch: integer(options.batch ?? 500, 1, 'batch') };
}

async function request(url) {
  const start = performance.now();
  let res;
  try {
    res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30000), headers: { 'User-Agent': agent } });
  } catch (error) {
    throw new Error(`GET ${url}: ${error.cause?.code || error.message}`, { cause: error });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body || []) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Response exceeds 16 MiB');
    chunks.push(chunk);
  }
  return { res, bytes: Buffer.concat(chunks), seconds: (performance.now() - start) / 1000 };
}

function sitemap(bytes) {
  const xml = (bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes, { maxOutputLength: maxBytes }) : bytes).toString();
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error('Invalid sitemap XML');
  const tree = new XMLParser({ removeNSPrefix: true, parseTagValue: false }).parse(xml);
  const index = 'sitemapindex' in tree;
  if (!index && !('urlset' in tree)) throw new Error('Expected sitemap index or URL set');
  const items = index ? tree.sitemapindex?.sitemap : tree.urlset?.url;
  return [].concat(items || []).filter(item => typeof item.loc === 'string').map(item => ({
    target: address(item.loc), raw: item.loc, kind: index ? 'sitemap' : 'sitemap-entry'
  })).filter(item => item.target);
}

function classify(fields, status, url) {
  if (status >= 300 && status < 400) return 'Redirected';
  if (status < 200 || status >= 400) return 'HTTP Error';
  const directives = ['Meta Robots 1','Meta Robots 2','X-Robots-Tag 1'].map(key => fields[key] || '').join(',');
  if (/\b(noindex|none)\b/i.test(directives)) return 'noindex';
  if (fields['Canonical Link Element 1'] && fields['Canonical Link Element 1'] !== url) return 'Canonicalised';
  return '';
}

export async function crawl(dir, options = {}) {
  const limit = integer(options.limit ?? Number.MAX_SAFE_INTEGER, 1, 'limit');
  const { db, config } = openRun(dir, options.resume ? null : settings(options));
  const allowed = url => config.origins.includes(new URL(url).origin);
  const next = db.prepare("SELECT * FROM pages WHERE state='pending' ORDER BY depth,id LIMIT ?");
  const queue = db.prepare('INSERT OR IGNORE INTO pages(url,depth,source,role) VALUES(?,?,?,?)');
  const state = db.prepare('SELECT state FROM pages WHERE id=?');
  const edge = db.prepare('INSERT INTO links VALUES(?,?,?,?,?,?,?)');
  const save = db.prepare('UPDATE pages SET state=?, status=?, fields=?, headers=?, body=?, error=? WHERE id=?');
  const cached = new Map();
  async function robots(origin) {
    if (cached.has(origin)) return cached.get(origin);
    let rules = db.prepare('SELECT rules FROM robots WHERE origin=?').get(origin)?.rules;
    if (rules === undefined) {
      let url = origin + '/robots.txt';
      for (let hops = 0; hops <= 5; hops++) {
        const { res, bytes } = await request(url);
        if ([301,302,303,307,308].includes(res.status)) {
          url = address(res.headers.get('location'), url);
          if (!url || !allowed(url)) throw new Error('Out-of-scope robots redirect for ' + origin);
          continue;
        }
        if ([401,403].includes(res.status)) rules = 'User-agent: *\nDisallow: /';
        else if ([404,410].includes(res.status)) rules = '';
        else if (res.ok) rules = bytes.toString();
        else throw new Error('robots.txt returned ' + res.status + ' for ' + origin);
        break;
      }
      if (rules === undefined) throw new Error('Too many robots redirects for ' + origin);
      db.prepare('INSERT INTO robots VALUES(?,?)').run(origin, rules);
      await sleep(config.delay);
    }
    const policy = robotsParser(origin + '/robots.txt', rules);
    cached.set(origin, policy);
    return policy;
  }
  let processed = 0;
  try {
    if (options.retryErrors && options.resume) {
      db.exec("UPDATE pages SET state='pending' WHERE state='error' OR status IN (429,503)");
    }
    while (processed < limit) {
      const batch = next.all(Math.min(config.batch, limit - processed));
      if (!batch.length) break;
      for (const page of batch) {
        db.exec('BEGIN IMMEDIATE');
        try {
          if (state.get(page.id).state !== 'pending') {
            db.exec('COMMIT');
            continue;
          }
          const origin = new URL(page.url).origin;
          const policy = await robots(origin);
          if (config.mode === 'spider' && page.role === 'seed') {
            for (const raw of policy.getSitemaps()) {
              const url = address(raw, origin);
              if (url && allowed(url)) queue.run(url, 0, origin + '/robots.txt', 'sitemap');
            }
          }
          if (policy.isAllowed(page.url, agent) === false) {
            save.run('blocked', null, '{}', null, null, 'Blocked by robots.txt', page.id);
          } else {
            await sleep(Math.max(config.delay, (policy.getCrawlDelay(agent) || 0) * 1000));
            let status = null, headers = null, body = null;
            const fields = { 'Crawl Timestamp': new Date().toISOString() };
            let links = [], error = null;
            try {
              const { res, bytes, seconds } = await request(page.url);
              status = res.status;
              headers = JSON.stringify(Object.fromEntries(res.headers));
              const type = res.headers.get('content-type') || '';
              Object.assign(fields, { Status: res.statusText, 'Content Type': type, 'Size (Bytes)': bytes.length,
                'Response Time': seconds.toFixed(3), 'Last Modified': res.headers.get('last-modified'),
                'X-Robots-Tag 1': res.headers.get('x-robots-tag') });
              const location = res.headers.get('location');
              if (location && [301,302,303,307,308].includes(status)) {
                const target = address(location, page.url);
                if (target) {
                  fields['Redirect URL'] = target;
                  links.push({ target, raw: location, kind: 'redirect' });
                }
              } else if (res.ok && page.role === 'sitemap') {
                links = sitemap(bytes);
              } else if (/^(text\/html|application\/xhtml\+xml)\b/i.test(type)) {
                if (config.storeHtml) body = gzipSync(bytes);
                const parsed = extract(bytes, page.url, /charset=["']?([^;"'\s]+)/i.exec(type)?.[1]);
                Object.assign(fields, parsed.fields);
                links = parsed.links;
              }
              fields['Indexability Status'] = classify(fields, status, page.url);
              fields.Indexability = fields['Indexability Status'] ? 'Non-Indexable' : 'Indexable';
              fields['Body SHA256'] = createHash('sha256').update(bytes).digest('hex');
            } catch (cause) { error = cause.message; }
            if (page.fields !== null) db.prepare('DELETE FROM links WHERE source=?').run(page.url);
            for (const link of links) {
              const internal = allowed(link.target);
              edge.run(page.url, link.target, link.kind, link.raw, link.rel || '', link.text || '', Number(internal));
              if (config.mode === 'spider' && internal && (config.query || !new URL(link.target).search)) {
                const role = page.role === 'sitemap' && link.kind === 'redirect' ? 'sitemap' : link.kind;
                queue.run(link.target, page.depth + 1, page.url, role);
              }
            }
            save.run(error ? 'error' : 'done', status, JSON.stringify(fields), headers, body, error, page.id);
          }
          db.exec('COMMIT');
          processed++;
        } catch (error) { db.exec('ROLLBACK'); throw error; }
      }
      options.progress?.(processed);
    }
    const pending = db.prepare("SELECT count(*) n FROM pages WHERE state='pending'").get().n;
    db.exec('BEGIN IMMEDIATE');
    exportRun(db, dir);
    db.exec('COMMIT');
    return { processed, pending, dir };
  } finally { db.close(); }
}
