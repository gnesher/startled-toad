#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { crawl } from './spider.js';

import { reportSavedRun } from './reports.js';

const help = `startled-toad spider URL [URL ...] [--origin URL] [--sitemap URL] [--skip-query]
startled-toad list urls.txt
startled-toad resume RUN_DIRECTORY [--retry-errors]
startled-toad report RUN_DIRECTORY
New runs accept --out NEW_DIRECTORY --batch 500 --delay 250 --store-html.
Crawl commands accept --limit N to stop after N additional URLs and export a snapshot.`;
try {
  const { values, positionals: [command, ...args] } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean' }, 'retry-errors': { type: 'boolean' }, out: { type: 'string' }, limit: { type: 'string' }, batch: { type: 'string' },
    delay: { type: 'string' }, origin: { type: 'string', multiple: true }, sitemap: { type: 'string', multiple: true },
    'skip-query': { type: 'boolean' }, 'store-html': { type: 'boolean' }
  }});
  if (values.help || !command) console.log(help);
  else if (command === 'report') {
    if (args.length !== 1 || Object.keys(values).length) throw new Error('Usage: startled-toad report RUN_DIRECTORY');
    reportSavedRun(args[0]);
    console.log('Wrote repairs.csv, coverage.csv and coverage-summary.csv in', args[0]);
  } else {
    if (!['spider','list','resume'].includes(command) || !args.length || (command !== 'spider' && args.length !== 1)) throw new Error(help);
    const resume = command === 'resume';
    if (resume && Object.keys(values).some(key => !['limit','retry-errors'].includes(key))) throw new Error('Resume accepts --limit and --retry-errors');
    if (!resume && values['retry-errors']) throw new Error('--retry-errors requires resume');
    const seeds = command === 'list' ? readFileSync(args[0],'utf8').split(/\r?\n/).map(url => url.trim()).filter(Boolean) : args;
    const dir = resume ? args[0] : values.out || 'seo-crawl-' + randomUUID();
    console.log('Crawl directory:', dir);
    console.log(await crawl(dir, { resume, retryErrors: values['retry-errors'], mode: command, seeds, origins: values.origin, sitemaps: values.sitemap,
      query: !values['skip-query'], storeHtml: values['store-html'], limit: values.limit === undefined ? undefined : Number(values.limit),
      batch: values.batch === undefined ? undefined : Number(values.batch), delay: values.delay === undefined ? undefined : Number(values.delay),
      progress: count => console.log('Checkpoint:', count) }));
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
