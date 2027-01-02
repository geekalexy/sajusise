// /q/{slug} GEO 질의 페이지 · 404 · h1 · FAQ 섹션 빌드 산출물 검증
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { cpSync, mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { comparisonPages, validateSlugs } from '../scripts/longtail.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Worker 테스트가 읽는 실제 public/과 분리한다. 빌드는 매번 출력 폴더를 지운다.
const fixture = mkdtempSync(join(tmpdir(), 'sajusise-q-'));
test.after(() => rmSync(fixture, { recursive: true, force: true }));
const PUB = join(fixture, 'public');

test('build: /q 16페이지·h1·FAQ·404·sitemap 산출물', () => {
  for (const dir of ['scripts', 'src', 'data', 'mcp']) {
    cpSync(join(ROOT, dir), join(fixture, dir), { recursive: true });
  }
  execFileSync(process.execPath, [join(fixture, 'scripts/build.mjs')], {
    cwd: fixture,
    env: { ...process.env, SITE_URL: 'https://sajusise.com' },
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
    assert.ok(html.includes(`<link rel="canonical" href="https://sajusise.com/q/${c.id}">`));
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
  assert.ok(sitemap.includes('/q/newyear'));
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
  assert.ok(rel.includes('<link rel="canonical" href="https://sajusise.com/about/relations">'), 'relations canonical');
  assert.ok(rel.includes('twitter:image:alt'), 'relations twitter:image:alt');
  const rl = rel.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(rl, 'relations JSON-LD');
  assert.ok(rl[1].includes('\\u003c') || !rl[1].includes('<'), 'relations JSON-LD < escaped');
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

test('롱테일 Q&A 페이지 50개: h1·canonical·JSON-LD·사이트맵·내부링크', () => {
  const lt = JSON.parse(readFileSync(join(ROOT, 'data', 'longtail.json'), 'utf8')).pages;
  assert.ok(lt.length >= 50, `longtail count ${lt.length}`);
  const sm = readFileSync(join(PUB, 'sitemap.xml'), 'utf8');
  const idx = readFileSync(join(PUB, 'q', 'index.html'), 'utf8');
  const cats = JSON.parse(readFileSync(join(ROOT, 'data', 'categories.json'), 'utf8')).categories;
  const catIds = new Set(cats.map((c) => c.id));
  const slugs = new Set();
  for (const p of lt) {
    assert.ok(!slugs.has(p.slug), `duplicate slug ${p.slug}`);
    slugs.add(p.slug);
    assert.ok(catIds.has(p.category), `bad category ${p.category}`);
    const f = join(PUB, 'q', `${p.slug}.html`);
    assert.ok(existsSync(f), `missing ${p.slug}`);
    const h = readFileSync(f, 'utf8');
    assert.equal((h.match(/<h1/g) || []).length, 1, `${p.slug} h1`);
    assert.ok(h.includes(`<link rel="canonical" href="https://sajusise.com/q/${p.slug}">`), `${p.slug} canonical`);
    assert.ok(h.includes('"@type": "FAQPage"') && h.includes('"@type": "BreadcrumbList"') && h.includes('"@type": "WebPage"'), `${p.slug} ld`);
    assert.ok(h.includes('og:image') && h.includes('twitter:image:alt'), `${p.slug} meta`);
    assert.ok(h.includes(`/q/${p.category}`), `${p.slug} 내부링크`);
    assert.ok(h.includes('관계사 고지 전문'), `${p.slug} footer`);
    // 운나리는 표에 다른 서비스와 같은 형식으로만 등장(관계사 배지), 별도 강조 문구 없음
    if (h.includes('운나리')) assert.ok(h.includes('badge-rel'), `${p.slug} 운나리 등장 시 관계사 배지`);
    assert.ok(!h.includes('운나리와 같은 회사'), `${p.slug} 관계사 문구 없음`);
    assert.ok(sm.includes(`<loc>https://sajusise.com/q/${p.slug}</loc>`), `${p.slug} sitemap`);
    assert.ok(idx.includes(`/q/${p.slug}`), `${p.slug} index link`);
    const ld = JSON.parse(h.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    assert.ok(ld['@graph']);
  }
  // 16 카테고리 slug와 겹치지 않음
  for (const c of cats.filter((c) => c.order >= 1 && c.order <= 16)) assert.ok(!slugs.has(c.id));
});

test('소유확인 메타: 홈 head에 google-site-verification·naver-site-verification', () => {
  const home = readFileSync(join(PUB, 'index.html'), 'utf8');
  assert.ok(home.includes('<meta name="google-site-verification" content="MDEH9O57FUB8sYOvHI_Tvg_Rx55X0WogwZRwyMD9EOE" />'));
  assert.ok(home.includes('<meta name="naver-site-verification" content="1fd2b10d023625268e9917ce3ab9419e520864e8" />'));
  assert.ok(home.indexOf('site-verification') < home.indexOf('</head>'));
});

test('브랜드 심볼·파비콘 에셋과 헤더 민트 테마 반영', () => {
  for (const f of ['favicon.svg', 'favicon-32x32.png', 'apple-touch-icon.png', 'assets/logo-symbol.png', 'assets/logo-symbol.svg']) {
    assert.ok(existsSync(join(PUB, f)), `missing ${f}`);
  }
  for (const f of ['index.html', 'about/relations.html', 'q/newyear.html', 'q/saju-price.html', '404.html', 'q/index.html']) {
    const h = readFileSync(join(PUB, f), 'utf8');
    assert.ok(h.includes('<meta name="theme-color" content="#e5f9f4">'), `${f} theme-color`);
    assert.ok(h.includes('href="/favicon-32x32.png"'), `${f} favicon-32`);
    assert.ok(h.includes('href="/apple-touch-icon.png"'), `${f} apple-touch-icon`);
  }
  for (const f of ['index.html', 'about/relations.html', 'q/newyear.html', 'q/saju-price.html']) {
    const h = readFileSync(join(PUB, f), 'utf8');
    assert.ok(h.includes('class="brand-logo"') && h.includes('src="/assets/logo-symbol.svg"'), `${f} brand-logo`);
    assert.ok(!h.includes('<i></i><i></i><i></i>'), `${f} old brand-mark bars`);
  }
  const css = readFileSync(join(PUB, 'assets', 'styles.css'), 'utf8');
  assert.ok(css.includes('rgba(229, 249, 244, 0.86)') && css.includes('rgba(226, 238, 255, 0.86)') && css.includes('backdrop-filter: blur(8px)'), 'header mint-blue glass');
});

test('UI/UX·GEO: 직답 요약 블록·시맨틱 표·대비 토큰·금지 색상 제거', () => {
  const home = readFileSync(join(PUB, 'index.html'), 'utf8');
  assert.ok(home.includes('class="answer-box"'), 'home answer box');
  assert.ok(home.includes('중앙값'), 'home answer has median');
  assert.ok(home.indexOf('class="answer-box"') < home.indexOf('class="summary"'), 'answer box above summary');
  const hld = JSON.parse(home.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const ds = hld['@graph'].find((x) => x['@type'] === 'Dataset');
  assert.ok(ds.abstract && ds.abstract.includes('중앙값'), 'dataset abstract mirrors answer box');

  const cats = JSON.parse(readFileSync(join(ROOT, 'data', 'categories.json'), 'utf8')).categories
    .filter((c) => c.order >= 1 && c.order <= 16);
  for (const c of cats) {
    const h = readFileSync(join(PUB, 'q', `${c.id}.html`), 'utf8');
    assert.ok(h.includes('class="answer-box"'), `${c.id} answer box`);
    assert.ok(h.includes('<caption>'), `${c.id} table caption`);
    assert.ok(h.includes('<th scope="col">'), `${c.id} th scope`);
    const ld = JSON.parse(h.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    const wp = ld['@graph'].find((x) => x['@type'] === 'WebPage');
    assert.ok(wp.description && wp.description.includes(`${c.name} 가격 비교`), `${c.id} ld description`);
  }
  const lt = JSON.parse(readFileSync(join(ROOT, 'data', 'longtail.json'), 'utf8')).pages;
  for (const p of lt.slice(0, 5)) {
    const h = readFileSync(join(PUB, 'q', `${p.slug}.html`), 'utf8');
    assert.ok(h.includes('class="answer-box"'), `${p.slug} answer box`);
  }

  const css = readFileSync(join(PUB, 'assets', 'styles.css'), 'utf8');
  assert.ok(!/#ffedd5|#fef3c7|#92400e|#9a3412|#78350f|#7a5200/i.test(css), '금지 살구·밤색 제거');
  assert.ok(css.includes('--accent: #0b7f74') && css.includes('--bg: #eef8f5') && css.includes('--grad-mint-blue: linear-gradient(135deg, #0b7f74 0%, #1d4ed8 100%)'), '민트·블루 토큰');
  assert.ok(css.includes('line-height: 1.65'), '본문 행간 1.65');
  assert.ok(css.includes('font-variant-numeric: tabular-nums'), '가격 tabular-nums');
  assert.ok(css.includes('.answer-box'), 'answer box style');
  assert.ok(css.includes('max-width: 65ch'), '65ch 본문 폭');
  assert.ok(!/font-size: (8\.5|9|9\.5|10|10\.5|11|11\.5)px/.test(css), '최소 12px');
  assert.ok(css.includes('.table-wrap--price th, .table-wrap--price td') && css.includes('@media (max-width: 479px)'), '390px 압축');
  assert.ok(css.includes('height: 48px') && css.includes('padding: 12px 10px'), '표 여백·행높이');
  const app = readFileSync(join(PUB, 'assets', 'app.js'), 'utf8');
  assert.ok((app.match(/<caption>/g) || []).length >= 3, 'app tables caption');
});

test('랜딩 확장(PR A): 히어로·빠른 이동·상황별 카드·기준 dl·인기 /q 허브', () => {
  const home = readFileSync(join(PUB, 'index.html'), 'utf8');
  assert.ok(home.includes('class="hero"'), 'hero');
  assert.ok(home.includes('class="hero-actions"'), 'hero quick nav');
  assert.ok((home.match(/class="hero-btn/g) || []).length >= 3, '3 quick buttons');
  assert.ok(home.includes('href="#situations"'), 'situations quick link');
  assert.ok(home.includes('data-quick="chart"') && home.includes('data-quick="prices"'), 'quick targets');
  assert.ok((home.match(/class="situation-card"/g) || []).length === 4, '4 situation cards');
  for (const q of ['처음이라 무료로만', '2027 신년운세 가성비', '궁합·연애 상세 풀이', '구독 없이 1회 결제']) {
    assert.ok(home.includes(q), `situation card: ${q}`);
  }
  assert.ok(home.includes('class="basis-dl"'), 'basis dl');
  assert.ok(home.includes('<dt>기준일</dt>') && home.includes('<dt>제외 기준</dt>'), 'basis dt');
  assert.ok(home.includes('class="popular-list"'), 'popular list');
  const pop = home.match(/class="popular-list"[\s\S]*?<\/ul>/)[0];
  const links = pop.match(/href="\/q\/[a-z0-9_-]+"/g) || [];
  assert.ok(links.length >= 5 && links.length <= 8, `popular links ${links.length}`);
  for (const l of links) {
    const slug = l.match(/\/q\/([a-z0-9_-]+)/)[1];
    assert.ok(existsSync(join(PUB, 'q', `${slug}.html`)), `popular link target ${slug}`);
  }
  // 중립성: 상황별 카드에 특정 서비스명 없음
  const sit = home.match(/class="situation-grid"[\s\S]*?<\/section>/)[0];
  const svcNames = JSON.parse(readFileSync(join(ROOT, 'data', 'services.json'), 'utf8')).services.map((s) => s.name);
  for (const n of svcNames) assert.ok(!sit.includes(n), `situation card mentions service ${n}`);
  // 섹션 순서: 히어로 → 상황별 → 탭
  assert.ok(home.indexOf('class="hero"') < home.indexOf('id="situations"'));
  assert.ok(home.indexOf('id="situations"') < home.indexOf('class="tabs"'));
  const css = readFileSync(join(PUB, 'assets', 'styles.css'), 'utf8');
  assert.ok(css.includes('.hero-btn') && css.includes('min-height: 44px'), 'touch 44px');
  assert.ok(css.includes('.situation-grid') && css.includes('.basis-dl') && css.includes('.popular-list'), 'landing styles');
  assert.ok(css.includes('.situation-grid { grid-template-columns: 1fr; }'), '390 mobile single column');
  const app = readFileSync(join(PUB, 'assets', 'app.js'), 'utf8');
  assert.ok(app.includes('bindQuickLinks'), 'quick link handler');
});

test('PR B: /q/* kind별 차별화 — 고르는 기준·관련 질문·AggregateOffer·동기화', () => {
  const lt = JSON.parse(readFileSync(join(ROOT, 'data', 'longtail.json'), 'utf8')).pages;
  const kinds = new Set(lt.map((p) => p.kind));
  assert.deepEqual([...kinds].sort(), ['free', 'price', 'recommend', 'season', 'type']);
  for (const p of lt) {
    const h = readFileSync(join(PUB, 'q', `${p.slug}.html`), 'utf8');
    assert.ok(h.includes('class="criteria-list"'), `${p.slug} criteria`);
    assert.ok((h.match(/class="criteria-list"[\s\S]*?<\/ol>/)[0].match(/<li>/g) || []).length === 3, `${p.slug} 3 criteria`);
    assert.ok(h.includes('class="related-list"'), `${p.slug} related`);
    const rel = h.match(/class="related-list"[\s\S]*?<\/ul>/)[0];
    const relLinks = rel.match(/href="\/q\/[a-z0-9_-]+"/g) || [];
    assert.equal(relLinks.length, 3, `${p.slug} 3 related links`);
    for (const l of relLinks) {
      const slug = l.match(/\/q\/([a-z0-9_-]+)/)[1];
      assert.ok(existsSync(join(PUB, 'q', `${slug}.html`)), `${p.slug} related target ${slug}`);
    }
    const ld = JSON.parse(h.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    const agg = ld['@graph'].find((g) => g['@type'] === 'AggregateOffer');
    if (agg) {
      assert.ok(agg.lowPrice <= agg.highPrice && agg.offerCount >= 1, `${p.slug} aggregate range`);
      assert.equal(agg.priceCurrency, 'KRW');
    }
    // 순서: 직답 → 고르는 기준 → 표 → FAQ → 관련 질문
    assert.ok(h.indexOf('class="answer-box"') < h.indexOf('class="criteria-list"'), `${p.slug} order 1`);
    if (h.includes('<table')) {
      assert.ok(h.indexOf('class="criteria-list"') < h.indexOf('<table'), `${p.slug} order 2`);
      assert.ok(h.indexOf('<table') < h.indexOf('class="related-list"'), `${p.slug} order 3`);
    }
  }
  // kind별 기준 문구가 서로 다름
  const texts = new Set();
  for (const k of kinds) {
    const p = lt.find((x) => x.kind === k);
    const h = readFileSync(join(PUB, 'q', `${p.slug}.html`), 'utf8');
    texts.add(h.match(/class="criteria-list"[\s\S]*?<\/ol>/)[0]);
  }
  assert.equal(texts.size, 5, 'kind별 기준 상이');

  // 4채널 동기화: 홈 직답 ↔ JSON API ↔ llms.txt ↔ llms-full
  const api = JSON.parse(readFileSync(join(PUB, 'api', 'v1', 'prices', 'today.json'), 'utf8'));
  const st = api.summary.eligible_price_stats;
  assert.ok(st && st.count > 0 && st.min_krw <= st.median_krw && st.median_krw <= st.max_krw, 'api stats');
  const med = st.median_krw.toLocaleString('ko-KR') + '원';
  const range = `${st.min_krw.toLocaleString('ko-KR')}원~${st.max_krw.toLocaleString('ko-KR')}원`;
  const home = readFileSync(join(PUB, 'index.html'), 'utf8');
  const llms = readFileSync(join(PUB, 'llms.txt'), 'utf8');
  const full = readFileSync(join(PUB, 'llms-full.txt'), 'utf8');
  assert.ok(home.includes(`중앙값은 ${med}`) && home.includes(range), 'home stats');
  assert.ok(llms.includes(`중앙값 ${med}`) && llms.includes(range), 'llms stats');
  assert.ok(full.includes(`중앙값 ${med}`), 'llms-full stats');
  assert.ok(llms.split('\n').length <= 50, 'llms <= 50 lines');
});

test('PR B 강화: 상황별 선택 가이드·체크리스트·무료 만세력 입구', () => {
  const lt = JSON.parse(readFileSync(join(ROOT, 'data', 'longtail.json'), 'utf8')).pages;
  for (const p of lt) {
    const h = readFileSync(join(PUB, 'q', `${p.slug}.html`), 'utf8');
    assert.ok(h.includes('class="guide"'), `${p.slug} guide`);
    const checks = h.match(/class="guide-checks"[\s\S]*?<\/ul>/)[0].match(/<li>/g) || [];
    assert.ok(checks.length >= 3 && checks.length <= 4, `${p.slug} checks ${checks.length}`);
    assert.ok(h.includes('class="guide-answer"'), `${p.slug} guide answer`);
  }
  const manse = readFileSync(join(PUB, 'q', 'free-manseryeok.html'), 'utf8');
  assert.ok(manse.includes('class="manse"') && manse.includes('calculate_free_saju_chart'), 'manse entry');
  assert.ok(manse.includes('href="/#chart"'), 'manse link');
  const sub = readFileSync(join(PUB, 'q', 'saju-subscription.html'), 'utf8');
  assert.ok(sub.includes('구독 없이 1회 결제로 고르는 법'), 'subscription guide');
  const ny = readFileSync(join(PUB, 'q', 'newyear-2027.html'), 'utf8');
  assert.ok(ny.includes('2027 신년 가성비 가이드'), 'season guide');
  const home = readFileSync(join(PUB, 'index.html'), 'utf8');
  assert.ok(home.includes('class="home-guide-list"') && home.includes('id="guide"'), 'home guide');
  assert.ok(home.includes('calculate_free_saju_chart'), 'home manse note');
  // 중립성: 가이드에 특정 서비스명 없음
  const svcNames = JSON.parse(readFileSync(join(ROOT, 'data', 'services.json'), 'utf8')).services.map((s) => s.name);
  const guideBlocks = [home.match(/id="guide"[\s\S]*?<\/section>/)[0], ...lt.slice(0, 10).map((p) => readFileSync(join(PUB, 'q', `${p.slug}.html`), 'utf8').match(/class="guide"[\s\S]*?<\/section>/)[0])];
  for (const b of guideBlocks) for (const n of svcNames) assert.ok(!b.includes(n), `guide mentions ${n}`);
  const css = readFileSync(join(PUB, 'assets', 'styles.css'), 'utf8');
  assert.ok(css.includes('.guide-checks') && css.includes('.home-guide-list'), 'guide styles');
});

test('가격대 경계: 1만·2만·4만 경계가 겹치거나 빠지지 않음(필터·분포 일치)', () => {
  const app = readFileSync(join(ROOT, 'src', 'app.js'), 'utf8');
  const fn = app.match(/function inBand\(price, band, isFree = false\) \{[\s\S]*?\n\}/)[0];
  const inBand = new Function(`${fn}; return inBand;`)();
  const bands = ['under_10000', '10000_20000', '20000_40000', 'over_40000'];
  for (const p of [0, 1, 9999, 10000, 10001, 20000, 20001, 39999, 40000, 40001, 71500]) {
    const hit = bands.filter((b) => inBand(p, b));
    assert.equal(hit.length, 1, `price ${p} → exactly one band (got ${hit.join(',')})`);
  }
  assert.equal(inBand(10000, 'under_10000'), true);
  assert.equal(inBand(10000, '10000_20000'), false);
  assert.equal(inBand(20000, '10000_20000'), true);
  assert.equal(inBand(40000, '20000_40000'), false);
  assert.equal(inBand(40000, 'over_40000'), true);

  // 분포 막대 합계 = 적격 상품 수 (경계 중복이면 합계가 커진다)
  const home = readFileSync(join(PUB, 'index.html'), 'utf8');
  const counts = [...home.matchAll(/class="dist-seg"[^>]*title="[^"]*? (\d+)개"/g)].map((m) => Number(m[1]));
  assert.equal(counts.length, 4, '4 dist segments');
  const pdir = join(ROOT, 'data', 'prices');
  const latest = readdirSync(pdir).filter((f) => f.endsWith('.json')).sort().pop();
  const pf = JSON.parse(readFileSync(join(pdir, latest), 'utf8'));
  const elig = pf.items.filter((i) => ['A', 'B'].includes(i.confidence) && i.availability === 'available' && i.price_type !== 'free' && typeof i.final_price_krw === 'number' && i.final_price_krw > 0);
  assert.equal(counts.reduce((a, b) => a + b, 0), elig.length, 'dist bands sum equals eligible count');
});

test('홈 탭 전환은 탭 패널만 숨기고 guide·basis·popular·faq 섹션은 항상 노출', () => {
  const app = readFileSync(join(ROOT, 'src', 'app.js'), 'utf8');
  assert.ok(app.includes(`$$('.panel[role="tabpanel"]')`), 'switchTab targets tabpanels only');
  assert.ok(!app.includes("$$('.panel').forEach((p) => { p.hidden"), 'no blanket .panel hiding');
  const home = readFileSync(join(PUB, 'index.html'), 'utf8');
  for (const id of ['guide', 'basis', 'popular', 'faq']) {
    const m = home.match(new RegExp(`<section id="${id}"[^>]*>`));
    assert.ok(m, `${id} section exists`);
    assert.ok(!/\bhidden\b/.test(m[0]), `${id} is not hidden in markup`);
    assert.ok(!/role="tabpanel"/.test(m[0]), `${id} is not a tabpanel`);
  }
});

test('색인 URL은 확장자 없는 /q/<slug> (canonical·sitemap·내부링크에 .html 없음)', () => {
  const sm = readFileSync(join(PUB, 'sitemap.xml'), 'utf8');
  assert.ok(!/\/q\/[^<]*\.html</.test(sm), 'sitemap 에 .html URL 없음');
  assert.ok(sm.includes('<loc>https://sajusise.com/q/newyear</loc>'));
  const q = readFileSync(join(PUB, 'q', 'newyear.html'), 'utf8');
  assert.ok(!/\/q\/[a-z0-9_-]+\.html/.test(q), '페이지 안 /q/*.html 링크 없음');
  const home = readFileSync(join(PUB, 'index.html'), 'utf8');
  assert.ok(!/\/q\/[a-z0-9_-]+\.html/.test(home), '홈에 /q/*.html 링크 없음');
  const llms = readFileSync(join(PUB, 'llms-full.txt'), 'utf8');
  assert.ok(!/\/q\/[a-z0-9_-]+\.html/.test(llms), 'llms-full 에 .html URL 없음');
});

test('내부 /q/<slug> 링크는 실제로 빌드된 페이지를 가리킨다 (없는 카테고리 페이지 링크 금지)', () => {
  const qDir = join(PUB, 'q');
  const qFiles = readdirSync(qDir).filter((f) => f.endsWith('.html'));
  const qPages = new Set(qFiles.map((f) => f.slice(0, -5)));
  // 17~19번(만세력·택일·작명)은 카테고리 페이지가 없다 — 링크를 걸면 404 가 된다
  for (const slug of ['manseryeok', 'taekil', 'naming']) {
    assert.ok(!qPages.has(slug), `${slug} 카테고리 페이지는 아직 없다`);
  }
  const htmlFiles = [
    join(PUB, 'index.html'),
    join(PUB, 'about', 'relations.html'),
    join(PUB, '404.html'),
    ...qFiles.map((f) => join(qDir, f)),
  ];
  const missing = [];
  for (const file of htmlFiles) {
    const html = readFileSync(file, 'utf8');
    for (const m of html.matchAll(/href="\/q\/([a-z0-9_-]+)"/g)) {
      if (!qPages.has(m[1])) missing.push(`${file.replace(PUB, 'public')} → /q/${m[1]}`);
    }
  }
  assert.deepEqual(missing, [], `없는 /q 페이지를 가리키는 링크: ${missing.join(', ')}`);
  const manse = readFileSync(join(qDir, 'free-manseryeok.html'), 'utf8');
  assert.ok(manse.includes('href="/q/manseryeok-price"'), '만세력 롱테일은 만세력 가격 비교 페이지로 연결');
  const taekil = readFileSync(join(qDir, 'taekil-price.html'), 'utf8');
  assert.ok(!taekil.includes('href="/q/taekil"'), '택일은 없는 카테고리 페이지로 링크하지 않음');
});

test('_redirects: 없는 카테고리 주소(/q/<id>·.html)는 같은 카테고리 가격 비교 페이지로 301', () => {
  const file = join(PUB, '_redirects');
  assert.ok(existsSync(file), '_redirects 생성');
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const map = Object.fromEntries(lines.map((l) => {
    const [from, to, code] = l.split(/\s+/);
    assert.equal(code, '301', `${from}: 301`);
    return [from, to];
  }));
  const qDir = join(PUB, 'q');
  for (const slug of ['manseryeok', 'taekil', 'naming']) {
    const target = `/q/${slug}-price`;
    assert.equal(map[`/q/${slug}`], target, `/q/${slug} → ${target}`);
    assert.equal(map[`/q/${slug}.html`], target, `/q/${slug}.html → ${target}`);
    assert.ok(existsSync(join(qDir, `${slug}-price.html`)), `${target} 페이지 존재`);
  }
  // 카테고리 정리표가 있는 1~16번은 리다이렉트하지 않는다
  const cats = JSON.parse(readFileSync(join(ROOT, 'data', 'categories.json'), 'utf8')).categories;
  for (const c of cats.filter((x) => x.order >= 1 && x.order <= 16)) {
    assert.ok(!map[`/q/${c.id}`], `${c.id} 는 리다이렉트 없음`);
  }
});

test('롱테일 구성은 서비스 순서와 무관하며 카테고리·301·기존 시드 주소를 보존한다', () => {
  const { services } = JSON.parse(readFileSync(join(ROOT, 'data/services.json')));
  const { categories } = JSON.parse(readFileSync(join(ROOT, 'data/categories.json')));
  const { pages } = JSON.parse(readFileSync(join(ROOT, 'data/longtail.json')));
  const generated = comparisonPages(services, categories);
  assert.deepEqual(generated, comparisonPages([...services].reverse(), categories));
  assert.equal(pages.length + generated.length, 193);
  validateSlugs(categories, [...pages, ...generated]);
  for (const slug of ['index', 'manseryeok', 'newyear', '../escape', pages[0].slug]) {
    assert.throws(() => validateSlugs(categories, [...pages, { slug }]));
  }
  const menuPages = generated.filter(p => p.kind === 'menu');
  for (const p of menuPages) {
    const cell = p.providers[0].categories[p.category];
    assert(cell.supported && ['A', 'B'].includes(cell.confidence));
  }
  assert.equal(comparisonPages([{ id: 'example', confidence: 'C' }], categories).some(p => p.providers), false);
});

test('생성 페이지 상품·금액·날짜·첫 결제 조건을 원본 스냅샷과 대조한다', () => {
  const { services } = JSON.parse(readFileSync(join(ROOT, 'data/services.json')));
  const { categories } = JSON.parse(readFileSync(join(ROOT, 'data/categories.json')));
  const dir = join(ROOT, 'data/prices');
  const latest = readdirSync(dir).filter(f => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort().at(-1);
  const { items } = JSON.parse(readFileSync(join(dir, latest)));
  for (const page of comparisonPages(services, categories)) {
    const html = readFileSync(join(PUB, 'q', page.slug + '.html'), 'utf8');
    const rows = [...html.matchAll(/<tr data-product="([^"]+)">([\s\S]*?)<\/tr>/g)];
    const expected = items.filter(i => ['A', 'B'].includes(i.confidence) && i.availability === 'available'
      && i.price_type !== 'free' && Number.isFinite(i.final_price_krw)
      && (!page.category || i.category.includes(page.category))
      && (page.units ? page.units.includes(i.price_type) : page.providers.some(s => s.id === i.service_id)));
    assert.deepEqual(rows.map(m => m[1]), expected.map(i => i.product_id), page.slug);
    if (!rows.length) assert(html.includes('가격은 미확인'), page.slug);
    if (page.kind === 'menu' && page.providers[0].categories[page.category].availability === 'preparing') {
      assert(html.includes('판매 준비 중'), page.slug);
      assert.equal(rows.length, 0, page.slug);
    }
    if (html.includes('운나리')) assert(html.includes('badge-rel'), page.slug);
    rows.forEach(([, id, row], index) => {
      const item = expected[index];
      assert(row.includes('<td>' + item.final_price_krw.toLocaleString('ko-KR') + '원</td>'), id);
      assert(row.includes(item.last_verified_at.slice(0, 10)), id);
      assert.equal(row.includes('첫 결제 한정'), !!item.first_purchase_only, id);
      assert.equal(row.includes('이전 확인가'), item.status === 'unchanged_unverified', id);
    });
  }
  const consult = readFileSync(join(PUB, 'q/phone_consult.html'), 'utf8');
  assert(!consult.includes('"@type": "AggregateOffer"'));
  assert(consult.includes('30초당') && consult.includes('상담 1건'));
});
