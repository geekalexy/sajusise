// /q/{slug} GEO 질의 페이지 · 404 · h1 · FAQ 섹션 빌드 산출물 검증
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUB = join(ROOT, 'public');

test('build: /q 16페이지·h1·FAQ·404·sitemap 산출물', () => {
  execFileSync(process.execPath, [join(ROOT, 'scripts/build.mjs')], {
    cwd: ROOT,
    env: { ...process.env, SITE_URL: 'https://sajusise.pages.dev' },
    stdio: 'pipe',
  });

  const cats = JSON.parse(readFileSync(join(ROOT, 'data', 'categories.json'), 'utf8')).categories
    .filter((c) => c.order >= 1 && c.order <= 16);
  assert.equal(cats.length, 16);

  for (const c of cats) {
    const file = join(PUB, 'q', `${c.id}.html`);
    assert.ok(existsSync(file), `missing ${c.id}.html`);
    const html = readFileSync(file, 'utf8');
    assert.equal((html.match(/<h1/g) || []).length, 1, `${c.id}: h1 count`);
    assert.ok(html.includes(`<link rel="canonical" href="https://sajusise.pages.dev/q/${c.id}.html">`));
    assert.ok(html.includes('application/ld+json'));
    assert.ok(html.includes('"@type": "FAQPage"'));
    assert.ok(html.includes('"@type": "BreadcrumbList"'));
  }

  const home = readFileSync(join(PUB, 'index.html'), 'utf8');
  assert.equal((home.match(/<h1/g) || []).length, 1, 'home h1');
  assert.ok(home.includes('id="faq"'));
  assert.equal((home.match(/class="faq-item"/g) || []).length, 6, 'faq items');
  assert.ok(home.includes('og:image'));

  assert.ok(existsSync(join(PUB, '404.html')));
  assert.ok(existsSync(join(PUB, 'favicon.svg')));
  assert.ok(existsSync(join(PUB, 'assets', 'og-image.png')));

  const sitemap = readFileSync(join(PUB, 'sitemap.xml'), 'utf8');
  assert.ok(sitemap.includes('/q/newyear.html'));
  assert.ok(!sitemap.includes('llms.txt'));
  assert.ok(sitemap.includes('/about/relations<'));
});

test('P1/P2 follow-ups: q index/404 메타, og dims, JSON-LD 이스케이프, faq-item 스타일', () => {
  const qidx = readFileSync(join(PUB, 'q', 'index.html'), 'utf8');
  assert.ok(qidx.includes('name="viewport"'), 'q index viewport');
  assert.ok(qidx.includes('name="description"'), 'q index description');
  assert.ok(qidx.includes('favicon.svg'), 'q index favicon');
  const nf = readFileSync(join(PUB, '404.html'), 'utf8');
  assert.ok(nf.includes('/q/'), '404 안내 링크');
  assert.ok(nf.includes('/about/relations'), '404 relations 링크');
  const q = readFileSync(join(PUB, 'q', 'newyear.html'), 'utf8');
  assert.ok(q.includes('og:image:width') && q.includes('og:image:height') && q.includes('og:image:alt'));
  assert.ok(q.includes('twitter:image:alt'));
  const home = readFileSync(join(PUB, 'index.html'), 'utf8');
  const m = home.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(m[1].includes('\\u003c') || !m[1].includes('<'), 'JSON-LD < escaped');
  assert.doesNotThrow(() => JSON.parse(m[1]));
  const css = readFileSync(join(PUB, 'assets', 'styles.css'), 'utf8');
  assert.ok(css.includes('.faq-item'), 'faq-item style');
});

test('relations·404 메타 보강 + /q 16페이지 전수 OG/Twitter', () => {
  const rel = readFileSync(join(PUB, 'about', 'relations.html'), 'utf8');
  assert.ok(rel.includes('og:title') && rel.includes('og:image'));
  assert.ok(rel.includes('twitter:card'));
  const rl = rel.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(rl, 'relations JSON-LD');
  const rld = JSON.parse(rl[1]);
  const types = rld['@graph'].map((x) => x['@type']);
  assert.ok(types.includes('AboutPage') && types.includes('BreadcrumbList'));
  const nf = readFileSync(join(PUB, '404.html'), 'utf8');
  assert.ok(nf.includes('name="description"'));
  const cats = JSON.parse(readFileSync(join(ROOT, 'data', 'categories.json'), 'utf8')).categories
    .filter((c) => c.order >= 1 && c.order <= 16);
  for (const c of cats) {
    const h = readFileSync(join(PUB, 'q', `${c.id}.html`), 'utf8');
    assert.ok(h.includes('og:image') && h.includes('twitter:image:alt'), `${c.id} meta`);
  }
});
