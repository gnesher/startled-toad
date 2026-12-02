import { loadBuffer } from 'cheerio';

export function address(raw, base) {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw, base);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

export function extract(bytes, url, charset) {
  const $ = loadBuffer(bytes, { encoding: { transportLayerEncodingLabel: charset } });
  const base = address($('base[href]').first().attr('href'), url) || url;
  const fields = {};
  const links = [];
  function field(name, value, length = false) {
    if (value == null) return;
    fields[name] = value.trim();
    if (length) fields[name + ' Length'] = Array.from(fields[name]).length;
  }
  const clean = value => value.replace(/\s+/gu, ' ').trim();
  for (const [name, selector, index] of [['Title 1','title',0], ['H1-1','h1',0], ['H2-1','h2',0], ['H2-2','h2',1]]) {
    const element = $(selector).eq(index);
    if (element.length) field(name, clean(element.text()), true);
  }
  for (const [name, key] of [['Meta Description 1','description'], ['Meta Keywords 1','keywords'], ['Meta Robots 1','robots']]) {
    const elements = $('meta[name]').filter((_, el) => $(el).attr('name').toLowerCase() === key);
    field(name, elements.first().attr('content'), key !== 'robots');
    if (key === 'robots') field('Meta Robots 2', elements.eq(1).attr('content'));
  }
  field('Language', $('html').attr('lang'));
  field('Meta Refresh 1', $('meta[http-equiv="refresh" i]').first().attr('content'));
  $('a[href],area[href],link[href],img[src],script[src],iframe[src],source[src],video[src],audio[src]').each((_, el) => {
    const node = $(el);
    const raw = node.attr('href') ?? node.attr('src');
    const target = address(raw, base);
    if (!target) return;
    const rel = (node.attr('rel') || '').toLowerCase();
    const kind = ['a','area'].includes(el.name) ? 'hyperlink' : el.name;
    links.push({ raw, target, kind, rel, text: kind === 'hyperlink' ? clean(node.text()) : node.attr('alt') || '' });
    if (kind === 'link') {
      for (const [token, name] of [['canonical','Canonical Link Element 1'], ['next','rel="next" 1'], ['prev','rel="prev" 1'], ['amphtml','amphtml Link Element']]) {
        if (rel.split(/\s+/).includes(token) && !(name in fields)) field(name, target);
      }
    }
  });
  $('script,style,template,nav,footer').remove();
  const words = $('body').prop('innerText') || '';
  fields['Word Count'] = words.trim() ? words.trim().split(/\s+/u).length : 0;
  return { fields, links };
}
