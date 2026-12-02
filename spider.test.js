import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { crawl } from './spider.js';

test('cross-batch discovery, graph evidence, list isolation and repeatable exports', async t => {
  let origin;
  const hits = [];
  const server = createServer((req,res) => {
    hits.push(req.url);
    const routes = {
      '/robots.txt': ['text/plain','User-agent: *\nDisallow: /private\nSitemap: ' + origin + '/index.xml'],
      '/index.xml': ['text/xml','<sitemapindex><sitemap><loc>' + origin + '/map.xml</loc></sitemap></sitemapindex>'],
      '/map.xml': ['text/xml','<urlset><url><loc>' + origin + '/orphan</loc></url></urlset>'],
      '/': ['text/html; charset=utf-8','<title>Á &amp; B</title><base href="/dir/"><h1>News</h1><a href="item">One</a><a href="item#two" rel="nofollow">Two</a><img src="/image"><a href="/private">private</a><a href="/?page=2">page</a><a href="https://example.invalid/">external</a>'],
      '/orphan': ['text/html','<meta name="robots" content="noindex"><link rel="canonical" href="/">'],
      '/image': ['image/png','image'],
    };
    if (req.url === '/dir/item') { res.writeHead(308,{ location: '/missing' }); res.end(); return; }
    const route = routes[req.url];
    res.writeHead(route ? 200 : 404, { 'content-type': route?.[0] || 'text/plain' });
    res.end(route?.[1] || 'missing');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  const root = mkdtempSync(join(tmpdir(),'startled-toad-test-'));
  t.after(() => { server.close(); rmSync(root,{recursive:true,force:true}); });
  const dir = join(root,'spider');
  const first = await crawl(dir,{ seeds: [origin], batch: 2, limit: 1, delay: 0, query: false, storeHtml: true });
  assert.ok(first.pending > 0);
  const final = await crawl(dir,{ resume: true });
  assert.equal(final.pending,0);
  const db = new DatabaseSync(join(dir,'crawl.sqlite'),{ readOnly:true });
  const page = path => db.prepare('SELECT * FROM pages WHERE url=?').get(origin + path);
  assert.equal(page('/private').state,'blocked');
  assert.ok(!hits.includes('/private') && !hits.includes('/?page=2'));
  assert.equal(hits.filter(url => url === '/').length,1);
  assert.equal(page('/missing').status,404);
  assert.equal(page('/orphan').role,'sitemap-entry');
  assert.equal(JSON.parse(page('/orphan').fields)['Indexability Status'],'noindex');
  assert.equal(JSON.parse(page('/').fields)['Title 1'],'Á & B');
  assert.match(gunzipSync(page('/').body).toString(),/href="item#two"/);
  assert.equal(db.prepare("SELECT count(*) n FROM links WHERE target=?").get(origin + '/dir/item').n,2);
  db.close();
  const csv = readFileSync(join(dir,'internal_all.csv'),'utf8');
  const item = csv.split('\r\n').find(line => line.startsWith('"' + origin + '/dir/item"')).split('","');
  assert.equal(item[44],'2');
  assert.equal(item[45],'1');
  assert.equal((await crawl(dir,{resume:true})).processed,0);
  assert.equal(readFileSync(join(dir,'internal_all.csv'),'utf8'),csv);
  const list = await crawl(join(root,'list'),{mode:'list',seeds:[origin,origin],delay:0});
  assert.equal(list.processed,1);
  assert.equal(list.pending,0);
});

test('500 URL list checkpoint resumes the final row and retries a transient failure', async t => {
  const root = mkdtempSync(join(tmpdir(),'startled-toad-batch-'));
  t.after(() => rmSync(root,{ recursive:true, force:true }));
  const origin = 'https://fixture.invalid';
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/robots.txt')) return new Response('', { status:404 });
    if (url.endsWith('/0') && attempts++ === 0) return new Response('', { status:503 });
    return new Response('<title>Page</title><a href="/0">Home</a>',{ headers:{'content-type':'text/html'} });
  });
  const dir = join(root,'batch');
  const seeds = Array.from({length:501}, (_,i) => origin + '/' + i);
  const first = await crawl(dir,{ mode:'list', seeds, delay:0, limit:500 });
  assert.equal(first.processed,500);
  assert.equal(first.pending,1);
  assert.equal((await crawl(dir,{ resume:true })).processed,1);
  assert.equal((await crawl(dir,{ resume:true, retryErrors:true })).processed,1);
  const db = new DatabaseSync(join(dir,'crawl.sqlite'),{ readOnly:true });
  assert.equal(db.prepare('SELECT count(*) n FROM links').get().n,501);
  assert.equal(db.prepare("SELECT count(*) n FROM pages WHERE status=200").get().n,501);
  db.close();
});
