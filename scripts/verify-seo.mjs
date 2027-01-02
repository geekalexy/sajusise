// 빌드 산출물의 경로, HTML 메타, JSON-LD 및 로컬 HTTP 응답 검사.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startStaticServer } from './serve.mjs';

const root = fileURLToPath(new URL('../public', import.meta.url));
const site = new URL(process.env.SITE_URL || 'https://sajusise.com').origin;
const read = path => readFileSync(root + path, 'utf8');
function* files(dir = '') {
  for (const entry of readdirSync(root + dir, { withFileTypes: true })) {
    const path = dir + '/' + entry.name;
    if (entry.isDirectory()) yield* files(path);
    else if (path.endsWith('.html')) yield path;
  }
}
const pages = new Map();
const redirects = new Map();
for (const line of read('/_redirects').trim().split('\n')) {
  const [from, to, status] = line.split(/\s+/);
  assert.equal(status, '301', line);
  assert(!redirects.has(from), line);
  redirects.set(from, to);
}
const titles = new Set();
let schemas = 0;
for (const file of files()) {
  const html = read(file);
  if (file === '/404.html') {
    assert.match(html, /noindex/);
    continue;
  }
  const path = file.replace(/(?<=\/)index\.html$/, '').replace(/\.html$/, '');
  assert.equal(redirects.get(file), path, file);
  assert(!pages.has(path) && !/noindex/i.test(html), path);
  pages.set(path, html);
  assert.equal([...html.matchAll(/<h1\b/g)].length, 1, path);
  const title = html.match(/<title>(.+?)<\/title>/)?.[1];
  assert(title && !titles.has(title), path + ' title: ' + title);
  titles.add(title);
  assert.deepEqual([...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map(m => m[1]), [site + path]);
  const scripts = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1, path);
  const ld = JSON.parse(scripts[0][1]);
  assert.equal(ld['@context'], 'https://schema.org');
  const graph = ld['@graph'] || [ld];
  const node = type => graph.find(n => n['@type'] === type);
  schemas += graph.length;
  if (path === '/') {
    const dataset = node('Dataset');
    assert(dataset.name && dataset.description && dataset.spatialCoverage === '대한민국');
  } else {
    const type = path === '/q/' ? 'CollectionPage' : path.startsWith('/q/') ? 'WebPage' : 'AboutPage';
    assert.equal(node(type)?.url, site + path, path);
    if (type !== 'CollectionPage') {
      const crumbs = node('BreadcrumbList').itemListElement;
      assert.equal(crumbs.at(-1).item, site + path);
      crumbs.forEach((c, i) => assert(c.name && c.position === i + 1, path));
    }
  }
  if (path === '/' || /^\/q\/.+/.test(path)) {
    const faq = node('FAQPage').mainEntity;
    assert(faq.length && faq.every(q => q['@type'] === 'Question' && q.name &&
      q.acceptedAnswer?.['@type'] === 'Answer' && q.acceptedAnswer.text), path);
  }
}
const locations = [...read('/sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]);
assert.deepEqual(locations.sort(), [...pages.keys()].map(p => site + p).sort());
assert(read('/robots.txt').includes('Sitemap: ' + site + '/sitemap.xml'));
for (const [from, to] of redirects) assert(!pages.has(from) && pages.has(to), from + ' → ' + to);

let links = 0;
for (const [path, html] of pages) {
  if (/^\/q\/.+/.test(path)) assert(pages.get('/q/').includes('href="' + path + '"'), path);
  for (const [, raw] of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
    const url = new URL(raw.replaceAll('&amp;', '&'), site + path);
    if (url.origin !== site) continue;
    links++;
    const dest = url.pathname;
    const label = path + ' → ' + raw;
    assert(!redirects.has(dest), label);
    assert(pages.has(dest) || statSync(root + dest, { throwIfNoEntry: false })?.isFile(), label);
    // src/app.js의 해시 기반 탭도 해당 패널이 실제로 존재해야 한다.
    if (dest === '/' && /^#(prices|benefits|categories|chart)$/.test(url.hash)) url.hash = '#panel-' + url.hash.slice(1);
    if (url.hash && pages.has(dest)) assert(pages.get(dest).includes('id="' + decodeURIComponent(url.hash.slice(1)) + '"'), label);
  }
}
const { server, port } = await startStaticServer({ port: 0 });
try {
  for (const path of [...pages.keys(), ...redirects.keys()]) {
    const target = redirects.get(path);
    const res = await fetch('http://127.0.0.1:' + port + path + '?check=1', { redirect: 'manual', method: 'HEAD' });
    assert.equal(res.status, target ? 301 : 200, path);
    if (target) assert.equal(res.headers.get('location'), target + '?check=1', path);
    else assert.match(res.headers.get('content-type'), /^text\/html/);
  }
} finally {
  server.close();
}
console.log('SEO OK — HTML·canonical·sitemap·200 ' + pages.size + ', JSON-LD 노드 ' + schemas + ', 내부 링크·리소스 ' + links + ', 301 ' + redirects.size);
