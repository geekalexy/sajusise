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
