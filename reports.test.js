import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { crawl } from './spider.js';

test('reports reflect partial scope, distinguish evidence, and regenerate offline', async t => {
  const root = mkdtempSync(join(tmpdir(),'reports-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const dir = join(root,'run');
  const host = 'https://sample.invalid';
  const url = path => host + path;
  const read = name => readFileSync(join(dir,name + '.csv'),'utf8');
  const routes = {
    '/robots.txt': ['User-agent: *\nDisallow: /blocked\nSitemap: ' + url('/map'),'text/plain'],
    '/map': ['<urlset><url><loc>' + url('/alone') + '</loc></url></urlset>','application/xml'],
    '/': ['<a href="/gone">Pricing</a><a href="/gone">Pricing again</a><a href="/chain">old</a><a href="/loop">loop</a><a href="/other">other</a><a href="/blocked">blocked</a><a href="/?p=2">filter</a><a href="https://outside.invalid/">external</a>'],
    '/other': ['<a href="/gone">plans</a><a href="/linked">linked</a><link rel="canonical" href="/gone"><link rel="canonical" href="/"><img src="/failure">'],
    '/linked': ['<title>Linked page</title>'],
    '/alone': ['<a href="/alone">self</a>'],
  };
  const redirects = { '/chain':'/hop', '/hop':'/gone', '/loop':'/back', '/back':'/loop' };
  const mock = t.mock.method(globalThis,'fetch',async address => {
    const path = new URL(address).pathname;
    if (redirects[path]) return new Response(null,{status:301,headers:{location:redirects[path]}});
    if (path === '/failure') throw new Error('offline');
    const [content,type] = routes[path] || ['missing','text/plain'];
    return new Response(content,{status:routes[path] ? 200 : 404, headers:{'content-type':type || 'text/html'}});
  });
  await crawl(dir,{seeds:[host],limit:1,delay:0,query:false});
  assert.match(read('coverage-summary'),/"fetched","1","spider","partial"/);
  assert.match(read('coverage'),/"query excluded"/);
  assert.match(read('coverage'),/"external origin"/);
  assert.equal(read('repairs').trim().split('\r\n').length,1);
  await crawl(dir,{resume:true});
  const repairs = read('repairs');
  assert.match(repairs,/"HTTP error","https:\/\/sample.invalid\/gone","https:\/\/sample.invalid\/gone","404","fetched","2"/);
  assert.match(repairs,/Pricing/);
  assert.match(repairs,/plans/);
  assert.match(repairs,/redirect loop/);
  assert.match(repairs,/\/chain → https:\/\/sample.invalid\/hop → https:\/\/sample.invalid\/gone/);
  assert.match(repairs,/canonical target requires review/);
  assert.match(repairs,/conflicting canonical declarations/);
  assert.match(repairs,/crawl failure/);
  assert.match(read('coverage'),/\/alone","fetched"[^\r\n]*sitemap entry without observed hyperlink/);
  assert.match(read('coverage'),/\/linked","fetched"[^\r\n]*linked indexable HTML absent/);
  assert.match(read('coverage-summary'),/"blocked","1","spider","drained","0"/);
  assert.match(read('coverage-summary'),/"failed","1","spider","drained","0"/);
  const calls = mock.mock.callCount();
  execFileSync(process.execPath,[new URL('./cli.js',import.meta.url).pathname,'report',dir]);
  assert.equal(read('repairs'),repairs);
  assert.equal(mock.mock.callCount(),calls);
  const list = join(root,'list');
  await crawl(list,{seeds:[host],mode:'list',delay:0});
  const coverage = readFileSync(join(list,'coverage.csv'),'utf8');
  assert.match(coverage,/"outside input list"/);
  assert.match(coverage,/"list","drained","0","no internal entries observed"/);
  assert.doesNotMatch(coverage,/absent from observed sitemap entries/);
});
