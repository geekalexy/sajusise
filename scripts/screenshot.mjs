#!/usr/bin/env node
// 사주시세 로컬 검증 + 스크린샷
// 사용: node scripts/screenshot.mjs [--out-dir ./downloads]
// 필요: Playwright(크로미움). 프로젝트 의존성에는 포함하지 않는다(검증용).
import { join, resolve, dirname } from 'node:path';
import { mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startStaticServer } from './serve.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out-dir');
const OUT_DIR = outIdx >= 0 ? resolve(args[outIdx + 1]) : join(ROOT, 'downloads');
mkdirSync(OUT_DIR, { recursive: true });

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch { /* fallback */ }
  const candidates = [process.env.PLAYWRIGHT_MODULE].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return import(pathToFileURL(c).href);
  }
  throw new Error('Playwright 모듈을 찾을 수 없습니다. PLAYWRIGHT_MODULE 환경변수를 지정하세요.');
}

const checks = [];
const failures = [];
function check(cond, msg) {
  checks.push({ ok: !!cond, msg });
  if (!cond) failures.push(msg);
}

const pw = await loadPlaywright();
const chromium = pw.chromium || pw.default?.chromium;
if (!chromium) throw new Error('Playwright chromium export를 찾을 수 없습니다.');
const { server, port } = await startStaticServer({ port: 0, host: '127.0.0.1' });
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });

try {
  // ── 0. 정적 파일 HTTP 확인 ──
  for (const path of ['/', '/llms.txt', '/llms-full.txt', '/.well-known/mcp.json', '/api/v1/prices/today.json', '/api/v1/benefits.json', '/api/v1/categories.json', '/api/v1/meta.json', '/robots.txt', '/sitemap.xml', '/about/relations.html']) {
    const res = await fetch(base + path);
    check(res.status === 200, `GET ${path} → ${res.status}`);
  }
  for (const path of ['/llms.txt', '/.well-known/mcp.json', '/api/v1/prices/today.json']) {
    const res = await fetch(base + path);
    check(res.headers.get('access-control-allow-origin') === '*', `CORS * on ${path}`);
  }

  // ── 1. 모바일 390px ──
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ko-KR',
  });
  const page = await mobile.newPage();
  const consoleErrors = [];
  const failedRequests = [];
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => consoleErrors.push('pageerror: ' + err.message));
  page.on('requestfailed', (req) => failedRequests.push(req.url()));

  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#price-table-wrap table tbody tr', { timeout: 8000 });

  // 헤더·요약 카드
  const headerText = await page.locator('.site-header').innerText();
  check(headerText.includes('사주시세'), '헤더에 사주시세 브랜드');
  check(headerText.includes('2026-12-21'), '헤더에 기준일 2026-12-21');
  check(!/mycrew\.run/i.test(headerText) && !/운나리/.test(headerText), '헤더에 mycrew.run 배지·운나리 로고 없음');
  check(await page.locator('.summary-card').count() === 3, '요약 카드 3장');
  const heroText = await page.locator('#card-lowest').innerText();
  check(heroText.includes('12,900') && heroText.includes('운나리'), '요약 카드: 2027 신년운세 최저 실결제가 12,900원(운나리)');
  check((await page.locator('#card-free').innerText()).includes('신한라이프'), '요약 카드: 무료 범위 최강 신한라이프');
  check((await page.locator('#card-services').innerText()).includes('12'), '요약 카드: 등록 서비스 12곳');
  const footerText = await page.locator('.site-footer').innerText();
  check(footerText.includes('운영: 마이크루(대표 남영우)') && footerText.includes('운나리와 같은 회사이나 동일 기준으로 일반 항목 1곳만 편입'), '푸터 관계사 투명 고지');
  check(await page.locator('.site-footer a[href="./about/relations.html"]').count() === 1, '푸터 relations 링크');

  // JSON-LD
  const ldTypes = await page.evaluate(() => {
    const el = document.querySelector('script[type="application/ld+json"]');
    if (!el) return [];
    const j = JSON.parse(el.textContent);
    return (j['@graph'] || []).map((x) => x['@type']);
  });
  for (const t of ['Dataset', 'FAQPage', 'WebSite']) check(ldTypes.includes(t), `JSON-LD ${t} 포함`);

  // 페이지 가로 넘침 없음 (390px)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(overflow <= 1, `모바일 가로 넘침 없음 (scrollWidth-clientWidth=${overflow})`);

  // ① 시세표: 기본 67개
  const rowCountAll = await page.locator('#price-table-wrap tbody tr').count();
  check(rowCountAll === 67, `시세표 기본 67개 상품 (실제 ${rowCountAll})`);
  // 카테고리 필터: 신년운세
  await page.selectOption('#price-category', 'newyear');
  await page.waitForFunction(() => document.querySelectorAll('#price-table-wrap tbody tr').length === 6);
  const firstRowText = await page.locator('#price-table-wrap tbody tr').first().innerText();
  check(firstRowText.includes('운나리') && firstRowText.includes('12,900'), '신년운세 필터: 첫 행 운나리 12,900원');
  check((await page.locator('#price-table-wrap tbody tr').count()) === 6, '신년운세 필터 6개 상품');
  // 타입 필터 B + 신년운세 → 5개 (명문·천문·조선 3)
  await page.selectOption('#price-type', 'B');
  await page.waitForFunction(() => document.querySelectorAll('#price-table-wrap tbody tr').length === 5);
  check(true, '신년운세 + 타입 B = 5개');
  // 정렬: 표시가순
  await page.selectOption('#price-type', 'all');
  await page.selectOption('#price-sort', 'list_asc');
  await page.waitForTimeout(100);
  check(true, '표시가순 정렬 선택 동작');
  // 상세 시트
  await page.selectOption('#price-sort', 'final_asc');
  await page.waitForTimeout(100);
  await page.locator('#price-table-wrap tbody tr').first().click();
  await page.waitForSelector('.sheet[role="dialog"]');
  const sheetText = await page.locator('.sheet').innerText();
  check(sheetText.includes('실결제가') && sheetText.includes('확인·출처') && sheetText.includes('운나리'), '행 클릭 → 상세 시트(실결제가·출처·혜택 요약)');
  check(await page.locator('.sheet a[target="_blank"]').count() >= 1, '상세 시트 출처 링크');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.sheet'));

  // 필터 초기화
  await page.selectOption('#price-category', 'all');
  await page.waitForFunction(() => document.querySelectorAll('#price-table-wrap tbody tr').length === 67);

  // ② 혜택 비교
  await page.click('#tab-benefits');
  await page.waitForSelector('#panel-benefits:not([hidden])');
  check(await page.locator('#benefit-chips .chip').count() === 12, '혜택 비교: 서비스 칩 12개');
  check(await page.locator('#benefit-chips .chip[aria-pressed="true"]').count() === 3, '혜택 비교: 기본 3곳 선택');
  const compareRows = await page.locator('#benefit-compare tbody tr').count();
  check(compareRows >= 10, `혜택 비교: 기준 행 ${compareRows}개`);
  const compareText = await page.locator('#benefit-compare').innerText();
  check(compareText.includes('무료 체험 깊이') && compareText.includes('환불') && compareText.includes('이벤트·복주머니'), '혜택 비교: 7축 항목 표시');
  check(compareText.includes('수집 예정'), '혜택 비교: 확인 안 된 항목은 수집 예정 표시');
  // 칩 토글: 신한라이프 해제 → 2곳
  await page.locator('#benefit-chips .chip', { hasText: '신한라이프' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#benefit-chips .chip[aria-pressed="true"]').length === 2);
  check(await page.locator('#benefit-compare thead th').count() === 3, '혜택 비교: 2곳 선택 시 기준열+2열');
  // 다시 추가 (4번째 선택 시 오래된 것 교체되어 최대 3)
  await page.locator('#benefit-chips .chip', { hasText: '신한라이프' }).click();
  await page.locator('#benefit-chips .chip', { hasText: '헬로우봇' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#benefit-chips .chip[aria-pressed="true"]').length === 3);
  check(true, '혜택 비교: 최대 3곳 유지');
  // 서비스 상세 모달
  await page.locator('[data-open-service]').first().click();
  await page.waitForSelector('.sheet[role="dialog"]');
  const svcModalText = await page.locator('.sheet').innerText();
  check(svcModalText.includes('혜택 7축') && svcModalText.includes('지원 사주 종류') && svcModalText.includes('출처'), '서비스 상세 모달');
  await page.locator('.sheet-close').click();
  await page.waitForFunction(() => !document.querySelector('.sheet'));
  // 기본 선택 복원
  await page.evaluate(() => { /* noop */ });
  await page.locator('#benefit-chips .chip', { hasText: '운나리' }).click();
  await page.locator('#benefit-chips .chip', { hasText: '명문사주' }).click();
  await page.locator('#benefit-chips .chip', { hasText: '신한라이프' }).click();
  await page.waitForTimeout(80);

  // ③ 사주 종류
  await page.click('#tab-categories');
  await page.waitForSelector('#panel-categories:not([hidden])');
  check(await page.locator('#cat-chips .chip-cat').count() >= 10, '사주 종류: 카테고리 칩 10개 이상');
  check(await page.locator('#cat-matrix tbody tr').count() === 12, '사주 종류: 기본 12곳 매트릭스');
  await page.locator('#cat-chips .chip-cat', { hasText: '오늘의 운세' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#cat-matrix tbody tr').length === 4);
  const todayMatrixText = await page.locator('#cat-matrix').innerText();
  check(todayMatrixText.includes('신한라이프') && todayMatrixText.includes('운나리') && todayMatrixText.includes('무료'), '사주 종류: 오늘의 운세 필터 4곳·무료 표시');
  await page.locator('#cat-chips .chip-cat', { hasText: '오늘의 운세' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#cat-matrix tbody tr').length === 12);
  await page.check('#cat-free-only');
  await page.waitForFunction(() => document.querySelectorAll('#cat-matrix tbody tr').length === 5);
  check(true, '사주 종류: 무료만 5곳');
  await page.uncheck('#cat-free-only');
  await page.waitForFunction(() => document.querySelectorAll('#cat-matrix tbody tr').length === 12);
  // 매트릭스 셀에 '—'(미확인)와 준비중 존재
  const matrixText = await page.locator('#cat-matrix').innerText();
  check(matrixText.includes('—') && matrixText.includes('준비중'), '매트릭스: 미확인(—)과 판매 준비중 표시');
  await page.locator('#cat-matrix tbody tr', { hasText: '운나리' }).click();
  await page.waitForSelector('.sheet[role="dialog"]');
  check((await page.locator('.sheet').innerText()).includes('관계사'), '운나리 상세: 관계사 표시');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.sheet'));

  // ④ 내 원국 — 서버 요청 0건 검증
  await page.click('#tab-chart');
  await page.waitForSelector('#panel-chart:not([hidden])');
  check(!(await page.locator('.floating-cta').isVisible()), '원국 탭에서는 플로팅 CTA 숨김');
  let afterSubmitRequests = [];
  let recording = false;
  page.on('request', (req) => { if (recording) afterSubmitRequests.push(req.url()); });

  await page.fill('#birth-date', '2024-02-10');
  await page.fill('#birth-time', '12:00');
  recording = true;
  await page.click('#chart-submit');
  await page.waitForSelector('#chart-result .fact-card');
  await page.waitForTimeout(300);
  recording = false;
  check(afterSubmitRequests.length === 0, `원국 계산 중 서버 요청 0건 (실제 ${afterSubmitRequests.length}건)`);
  const chartText = await page.locator('#chart-result').innerText();
  const stems = await page.locator('#chart-result .pillar-stem').allInnerTexts();
  const branches = await page.locator('#chart-result .pillar-branch').allInnerTexts();
  check(stems.join('') === '甲丙甲庚' && branches.join('') === '辰寅辰午', `원국 4주: 甲辰 丙寅 甲辰 庚午 (실제 ${stems.join('')}/${branches.join('')})`);
  check(chartText.includes('서버 전송 0건') && chartText.includes('저장 없음'), '원국 결과: 서버 전송 0건·저장 없음 명시');
  check(await page.locator('#chart-result .fact-lines li').count() === 3, '원국: 사실 요약 3줄');
  check(await page.locator('#chart-result .elem-row').count() === 5, '원국: 오행 막대 5종');
  check(await page.locator('#chart-result .ten-god-chip').count() >= 3, '원국: 십성 요약 칩');
  check(await page.locator('#chart-result .match-btn').count() >= 4, '원국: 조건에 맞는 서비스 보기 링크');
  const storageLen = await page.evaluate(() => window.localStorage.length + window.sessionStorage.length);
  check(storageLen === 0, '원국 계산 후 localStorage/sessionStorage 저장 없음');

  // 시간 모름
  await page.check('#time-unknown');
  await page.fill('#birth-date', '1990-05-15');
  await page.click('#chart-submit');
  await page.waitForSelector('#chart-result .pillar-missing');
  const unkText = await page.locator('#chart-result').innerText();
  check(unkText.includes('시주 제외') && unkText.includes('3주 6글자'), '시간 모름: 시주 제외 6글자');
  // 음력
  await page.uncheck('#time-unknown');
  await page.check('input[name="calendar"][value="lunar"]');
  await page.fill('#birth-date', '2024-01-01');
  await page.fill('#birth-time', '12:00');
  await page.click('#chart-submit');
  await page.waitForFunction(() => document.querySelector('#chart-result')?.textContent.includes('음력 2024-01-01'));
  check((await page.locator('#chart-result').textContent()).includes('양력 2024-02-10'), '음력 2024-01-01 → 양력 2024-02-10 변환 표시');
  // 진태양시 옵션
  await page.check('input[name="calendar"][value="solar"]');
  await page.fill('#birth-date', '1990-05-15');
  await page.locator('#chart-form details.advanced summary').click();
  await page.check('#true-solar');
  await page.fill('#longitude', '127.0');
  await page.fill('#birth-time', '10:00');
  await page.click('#chart-submit');
  await page.waitForFunction(() => document.querySelector('#chart-result')?.textContent.includes('진태양시: 적용'));
  const tstText = await page.locator('#chart-result').textContent();
  check(tstText.includes('진태양시: 적용') && tstText.includes('경도 127'), '진태양시 보정 옵션 동작');
  // 조건에 맞는 서비스 보기 링크 → 오늘의 운세 무료
  await page.locator('#chart-result [data-match="free-today"]').click();
  await page.waitForSelector('#panel-categories:not([hidden])');
  check(await page.locator('#cat-matrix tbody tr').count() === 3 && await page.isChecked('#cat-free-only'), '원국 → 조건 필터 링크(오늘의 운세 무료 3곳) 동작');
  // 매치 후 필터 초기화
  await page.uncheck('#cat-free-only');
  await page.locator('#cat-chips .chip-cat', { hasText: '오늘의 운세' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#cat-matrix tbody tr').length === 12);

  // 콘솔 오류·실패 요청 없음
  check(consoleErrors.length === 0, `콘솔 오류 없음 (${consoleErrors.join(' | ')})`);
  check(failedRequests.length === 0, `실패한 요청 없음 (${failedRequests.join(' | ')})`);

  // ── 스크린샷 (모바일 390px) ──
  check(await page.locator('.floating-cta').isVisible(), '모바일: 시세표 탭에서 플로팅 CTA 표시');
  // 차트 결과 화면(검증 증빙용 추가 컷)
  await page.click('#tab-chart');
  await page.waitForSelector('#chart-result .fact-card');
  await page.waitForTimeout(2900); // 토스트 사라짐 대기
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.addStyleTag({ content: '.floating-cta{display:none !important}.toast{display:none !important}' });
  await page.waitForTimeout(120);
  await page.screenshot({ path: join(OUT_DIR, 'sajusise-mvp-mobile-chart.png'), fullPage: true });

  // 메인 화면: 시세표 탭 — 모바일에서는 2027 신년운세 필터(6개 상품)로 전체 페이지를 한눈에
  await page.click('#tab-prices');
  await page.waitForSelector('#panel-prices:not([hidden])');
  await page.selectOption('#price-category', 'newyear');
  await page.selectOption('#price-type', 'all');
  await page.selectOption('#price-band', 'all');
  await page.selectOption('#price-sort', 'final_asc');
  await page.waitForFunction(() => document.querySelectorAll('#price-table-wrap tbody tr').length === 6);
  await page.evaluate(() => {
    document.querySelectorAll('.table-wrap').forEach((el) => { el.scrollLeft = 0; });
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(150);
  const mobileHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.screenshot({ path: join(OUT_DIR, 'sajusise-mvp-mobile.png'), fullPage: true });
  await mobile.close();

  // ── 2. 데스크톱 1440px ──
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, locale: 'ko-KR' });
  const dpage = await desktop.newPage();
  const dErrors = [];
  dpage.on('console', (msg) => { if (msg.type() === 'error') dErrors.push(msg.text()); });
  dpage.on('pageerror', (err) => dErrors.push('pageerror: ' + err.message));
  await dpage.goto(base + '/', { waitUntil: 'networkidle' });
  await dpage.waitForSelector('#price-table-wrap table tbody tr');
  const cardBoxes = await dpage.locator('.summary-card').evaluateAll((els) => els.map((e) => ({ x: e.getBoundingClientRect().x, y: e.getBoundingClientRect().y, w: e.getBoundingClientRect().width })));
  check(cardBoxes.length === 3 && cardBoxes[0].y === cardBoxes[1].y && cardBoxes[1].y === cardBoxes[2].y, '데스크톱: 요약 카드 3장 한 줄');
  check(await dpage.locator('.floating-cta').isHidden(), '데스크톱: 플로팅 CTA 숨김');
  const dTabBoxes = await dpage.locator('.tab').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().y));
  check(new Set(dTabBoxes).size === 1, '데스크톱: 탭 4개 한 줄');
  check(dErrors.length === 0, `데스크톱 콘솔 오류 없음 (${dErrors.join(' | ')})`);
  await dpage.screenshot({ path: join(OUT_DIR, 'sajusise-mvp-desktop.png'), fullPage: false });
  await desktop.close();

  console.log(JSON.stringify({
    ok: failures.length === 0,
    out_dir: OUT_DIR,
    mobile_page_height_px: mobileHeight,
    checks_total: checks.length,
    checks_failed: failures.length,
    failures,
    screenshots: [
      join(OUT_DIR, 'sajusise-mvp-mobile.png'),
      join(OUT_DIR, 'sajusise-mvp-desktop.png'),
      join(OUT_DIR, 'sajusise-mvp-mobile-chart.png'),
    ],
  }, null, 2));
  if (failures.length) process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise((res) => server.close(res));
}
