# Startled Toad

<img src="docs/startled-toad.png" width="160" alt="Startled Toad mascot">

[Quick-start guide](https://gnesher.github.io/startled-toad/)

A standalone Node 24 HTTP crawler for public sites. It runs from this directory with its own lockfile. Each crawl has an ID, a saved configuration and a local SQLite database. A URL and its outgoing links commit together so interrupted runs can resume.

The crawler identifies itself as `StartledToad` when requesting pages and reading robots.txt.

## Run

```sh
npm ci
node cli.js spider https://example.org --out first-crawl --store-html
node cli.js list urls.txt --out list-crawl --limit 500
node cli.js resume list-crawl --limit 500
node cli.js resume list-crawl --retry-errors
```

Use a new output directory for every independent snapshot. Spider mode follows HTTP links, linked resources, redirects and sitemap entries on the seed origins. Add another allowed origin with `--origin https://cdn.example.org`. Robots-advertised sitemap indexes and gzip sitemaps are supported, or supply `--sitemap URL`. Every extracted link occurrence retains its source, target, original attribute, relation and link text or alt text. External destinations are recorded. Query strings are preserved. Use `--skip-query` to keep discovered query URLs in the graph while omitting them from the queue.

List mode accepts one absolute HTTP(S) URL per line and fetches the unique inputs. Redirect destinations and other discoveries are recorded. Runs process up to 500 queued URLs per batch by default and continue until the queue drains. Change that size with `--batch`. Use `--limit` to cap the work in one invocation, then resume the same directory. Requests are sequential with a 250 ms default pause, configurable via `--delay`. Each origin's robots policy is cached for the run. A robots network/server failure pauses the crawl with the queue preserved. Resume with `--retry-errors` to revisit failed fetches and HTTP 429/503 responses.

## Review a crawl

| File | Contents |
| --- | --- |
| crawl.sqlite | Run settings, discovery queue, response headers, status, page fields, discovery source, all link occurrences and robots policies. With `--store-html`, the pages.body column contains gzip-compressed response HTML. |
| internal_all.csv | One row per processed internal URL, including blocked and failed URLs. Uses the column names and ordering of a 73-column Screaming Frog Internal All export. |
| links.csv | Occurrences including repeated anchors, resources, sitemap entries and redirects. |
| issues.csv | HTTP/fetch errors, missing titles and descriptions, and duplicate titles among HTTP 200 pages. |

CSV files are regenerated on completion and on reaching the invocation limit. SQLite is usable between checkpoints. For example, this query finds pages that link to broken destinations:

```sql
SELECT l.source, l.target, p.status, l.text
FROM links l JOIN pages p ON p.url = l.target
WHERE l.kind = 'hyperlink' AND p.status >= 400;
```

The library entry point accepts the same settings:

```js
import { crawl } from './spider.js';
await crawl('review', { seeds: ['https://example.org/'], mode: 'spider', batch: 500 });
```

## Coverage and comparison

The parser reads HTTP response HTML. It extracts titles, the first description and H1, two H2s, robots directives, canonical and pagination elements and linked resources. Incoming and outgoing hyperlink metrics distinguish occurrences from unique sources or destinations. Exported crawl depth measures the shortest hyperlink/redirect path from any seed. A sitemap-only discovery has a blank click depth. SQLite pages.depth records discovery depth across all edge types.

The export has schema compatibility. Unsupported fields stay blank, including pixel widths, rendered JavaScript metrics, near duplicates and proprietary scores. Indexability is a local rule based on HTTP status, robots blocking, noindex and the first HTML canonical. Browser rendering, CSS URL discovery, srcset, HTTP Link canonicals and authenticated crawling are outside this version. Each HTTP response has a 30-second timeout and a 16 MiB decoded body limit. Full-site coverage depends on scope and discoverability.

Run `npm test` for the independent HTTP fixture. To measure agreement against a native export taken with equivalent seeds, settings and page versions:

```sh
python3 compare.py native/internal_all.csv review/internal_all.csv
python3 compare.py native/internal_all.csv review/internal_all.csv --field 'Title 1'
```

The comparison counts addresses unique to each crawl and reports exact populated matches, differences and jointly empty values for shared addresses.

## Repair and coverage reports

A crawl writes the following reports at the invocation limit and when the queue drains. To refresh them from an existing Startled Toad database without fetching pages, run `node cli.js report RUN_DIRECTORY`.

| File | How to use it |
| --- | --- |
| repairs.csv | Start with the findings referenced by the most distinct internal hyperlink sources. Each row gives the affected URL, up to three referring URLs with anchor text, and the observed destination and status. Checks cover HTTP errors, crawl failures, multi-hop redirects, loops, redirects ending in HTTP errors, competing HTML canonicals, and canonicals pointing to a blocked, failed or non-indexable target. |
| coverage-summary.csv | Counts unique URLs by outcome. Fetched includes completed HTTP responses such as 404s. Failed covers request or processing errors. Blocked, pending and excluded have separate counts. |
| coverage.csv | Look up each known URL, its HTTP status or error, scope exclusion, observed sitemap membership and incoming hyperlinks from other internal URLs. Filter the observation column for sitemap entries with no observed internal hyperlink and linked indexable HTML missing from observed sitemaps. |

All three reports include crawl mode, queue state, pending count and whether internal sitemap entries were observed. A drained list covers its supplied inputs. A drained spider covers the URLs discovered under its configured scope. Missing-link and sitemap observations can change as pending pages are fetched. The sitemap omission check requires at least one observed internal sitemap entry and a fetched, indexable HTTP 200 HTML page. The repair impact count applies to the URL in the finding. Full link evidence is available in links.csv.

## Licence

Startled Toad is source-available under the [Elastic License 2.0](LICENSE). Internal commercial use is permitted. The licence restricts providing a hosted or managed service that gives third parties access to a substantial set of the software’s features or functionality.
