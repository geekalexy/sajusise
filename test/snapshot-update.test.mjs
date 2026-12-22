// 사주시세 일일 스냅샷 스크립트 단위 테스트 (파서·robots·병합·가드) — 네트워크 호출 없음
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseWunari,
  parseAppleIap,
  parseSajugate,
  parseMitjul,
  parseMyeongmun,
  parseChunmun,
  parseChosun,
  parseSajucheongungPlay,
  parseJeomsin,
  parseHellobot,
  robotsAllows,
  mergeServiceItems,
  evaluateGuards,
  GUARD_MAX_CHANGE_PCT,
} from '../scripts/snapshot-update.mjs';

// ───────────────────────── 파서 ─────────────────────────

test('parseWunari: 카드별 정가·할인가·판매 준비중', () => {
  const html = `
    <article class="shop-webtoon-card" data-product="annual">
      <del class="card-origin-price">18,000원</del><span class="card-discount-tag">28% OFF</span>
      <span class="card-price-tag">12,900원</span>
    </article>
    <article class="shop-webtoon-card" data-product="romance">
      <del class="card-origin-price">12,000원</del>
      <span class="card-price-tag">8,900원</span><span class="shop-price-note shop-card-sale-note">판매 준비중...</span>
    </article>`;
  const out = parseWunari(html);
  assert.deepEqual(out.products.get('wunari_newyear_2027'), { final_price_krw: 12900, list_price_krw: 18000, availability: 'available' });
  assert.equal(out.products.get('wunari_love').availability, 'preparing');
  assert.equal(out.unresolved.get('wunari_couple'), 'label_not_found_on_page');
});

test('parseAppleIap: 라벨 매칭과 중복 라벨 모호성은 미확인 처리', () => {
  const html = `
    <title>헬로우봇: 2027 신년운세·사주·타로 앱 - App Store</title>
    <div class="text-pair svelte-1"><span>하트 12</span> <span>￦3,300</span> </div>
    <div class="text-pair svelte-1"><span>하트 75</span> <span>￦14,000</span> </div>
    <div class="text-pair svelte-1"><span>하트 75</span> <span>￦11,000</span> </div>`;
  const out = parseHellobot(html);
  assert.equal(out.products.get('hellobot_hearts_12').final_price_krw, 3300);
  assert.equal(out.products.has('hellobot_hearts_75'), false);
  assert.match(out.unresolved.get('hellobot_hearts_75'), /^ambiguous_duplicate_label\(11000\/14000\)$/);
  assert.throws(() => parseJeomsin(html), /unexpected_page_title/);
});

test('parseSajugate: 상점 목록 이름·정가·할인가', () => {
  const html = `
    <li class="sct_li "><div class="sct_txt"><a href="/shop/item.php?it_id=TOKEN_4"> 토큰 4개 </a></div>
      <div class="sct_basic">토큰</div>
      <div class="sct_cost"> <span class="sct_discount">4,400원</span> 2,200원 </div></li>`;
  const out = parseSajugate(html);
  assert.deepEqual(out.products.get('sajugate_token_4'), { list_price_krw: 4400, final_price_krw: 2200 });
});

test('parseMitjul / parseMyeongmun: 문장 가격과 상품 버튼(취소선 정가)', () => {
  const mit = parseMitjul('<p>유료 「팔자 한 권」 14,900원 한 가지입니다.</p>');
  assert.deepEqual(mit.products.get('mitjul_palja_one_book'), { list_price_krw: 14900, final_price_krw: 14900 });

  const my = parseMyeongmun(`
    <button><h3>전권 묶음</h3>
      <p class="tnum text-[12px] line-through">63,900원</p><p class="tnum font-serif-kr">49,000원</p></button>
    <button><h3>오늘 하루 정밀</h3><p class="tnum font-serif-kr">990원</p></button>`);
  assert.deepEqual(my.products.get('myeongmun_all_pass'), { final_price_krw: 49000, list_price_krw: 63900 });
  assert.deepEqual(my.products.get('myeongmun_today_990'), { final_price_krw: 990, list_price_krw: null });
});

test('parseChunmun / parseChosun: 앵커 뒤 첫 가격 쌍만 읽는다', () => {
  const chunmun = parseChunmun(`
    <section>천문 프리미엄 정통사주 정가 45,000원 특별 할인 29,900 원</section>
    <section>2027 정미년(丁未年) 신년운세 정가 45,000원 신년 특가 29,900 원</section>
    <section>📜 본질 탐색 정통사주 • 원국 격국 • 재물·직업·인연의 총평 39,000원 22,900원 신청하기</section>`);
  assert.deepEqual(chunmun.products.get('chunmun_traditional'), { list_price_krw: 39000, final_price_krw: 22900 });
  assert.deepEqual(chunmun.products.get('chunmun_newyear_2027'), { list_price_krw: 45000, final_price_krw: 29900 });

  const chosun = parseChosun(`
    <div>수능사주 아이의 노력에 217,000원 70 % 65,000원</div>
    <div>2027 신년운세 내년엔 115,000원 67 % 37,900원</div>`);
  assert.deepEqual(chosun.products.get('chosun_csat'), { list_price_krw: 217000, final_price_krw: 65000 });
  assert.deepEqual(chosun.products.get('chosun_newyear_2027'), { list_price_krw: 115000, final_price_krw: 37900 });
});

test('parseSajucheongungPlay: 스크립트 안 설명문의 30초 요금 범위(최저값)', () => {
  const html = `kr.co.mentorbank.www.n46saju ... "6. 콕콕나눔상담 : 30초 400원 ~ 600원 서비스 이용 가능( 2배 이상의 혜택 )"`;
  const out = parseSajucheongungPlay(html);
  assert.equal(out.products.get('sajucheongung_nanum_30s').final_price_krw, 400);
  assert.equal(out.unresolved.get('sajucheongung_prepaid_30s'), 'manual_third_party_citation_only');
  assert.throws(() => parseSajucheongungPlay('<html>other app</html>'), /unexpected_page/);
});

// ───────────────────────── robots.txt ─────────────────────────

test('robotsAllows: * 차단·특정 봇 지정·가장 긴 규칙 우선', () => {
  const sajuGate = 'User-agent: Yeti\nAllow: /\n\nUser-agent: *\nDisallow: /\nAllow: /ads.txt\n';
  assert.equal(robotsAllows(sajuGate, 'SajuSiseSnapshotBot', '/shop/'), false);
  assert.equal(robotsAllows(sajuGate, 'SajuSiseSnapshotBot', '/ads.txt'), true);
  const open = 'User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /checkout/\n';
  assert.equal(robotsAllows(open, 'SajuSiseSnapshotBot', '/pricing'), true);
  assert.equal(robotsAllows(open, 'SajuSiseSnapshotBot', '/api/v1/x'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /store/history\n', 'SajuSiseSnapshotBot', '/store/free'), true);
  assert.equal(robotsAllows('', 'SajuSiseSnapshotBot', '/'), true);
  const specific = 'User-agent: SajuSiseSnapshotBot\nDisallow: /private/\n\nUser-agent: *\nAllow: /\n';
  assert.equal(robotsAllows(specific, 'SajuSiseSnapshotBot', '/private/x'), false);
  assert.equal(robotsAllows(specific, 'SajuSiseSnapshotBot', '/public'), true);
});

// ───────────────────────── 병합·가드 ─────────────────────────

const baseItem = {
  service_id: 'wunari', service_name: '운나리', product_id: 'wunari_newyear_2027', product_name: '2027 신년운세',
  category: ['newyear'], price_type: 'one_time',
  list_price_krw: 18000, instant_discount_krw: 5100, coupon_krw: 0, final_price_krw: 12900,
  first_purchase_only: false, coupon_stackable: null,
  prev_final_price_krw: null, change_krw: null, change_pct: null, is_all_time_low: null,
  source_url: 'https://wunari.mycrew.run/', source_type: 'official_page', confidence: 'A',
  last_verified_at: '2026-12-21T07:00:00+09:00', availability: 'available', note: '테스트',
};
const service = { id: 'wunari', name: '운나리' };
const source = { page: '운나리 공식 판매 페이지', url: 'https://wunari.mycrew.run/' };

function parseOutcome(products) {
  return { ok: true, http_status: 200, parsed: { products: new Map(Object.entries(products)), unresolved: new Map(), warnings: [] } };
}

test('mergeServiceItems: 검증 성공 → verified_changed + 변동 계산 + 변경 로그', () => {
  const outcome = parseOutcome({
    wunari_newyear_2027: { final_price_krw: 10900, list_price_krw: 18000 },
  });
  const merged = mergeServiceItems({
    prevItems: [baseItem], service, source, outcome,
    nowIso: '2026-12-22T07:00:00+09:00', targetDate: '2026-12-22',
    historyByProduct: new Map([['wunari_newyear_2027', [{ date: '2026-12-21', final: 12900 }]]]),
  });
  assert.equal(merged.sourceCheck.status, 'verified_changed');
  const it = merged.items[0];
  assert.equal(it.status, 'verified_changed');
  assert.equal(it.final_price_krw, 10900);
  assert.equal(it.instant_discount_krw, 7100);
  assert.equal(it.prev_final_price_krw, 12900);
  assert.equal(it.change_krw, -2000);
  assert.equal(it.change_pct, -15.5);
  assert.equal(it.is_all_time_low, true);
  assert.equal(it.last_verified_at, '2026-12-22T07:00:00+09:00');
  assert.ok(merged.changes.some((c) => c.field === 'final_price_krw' && c.before === 12900 && c.after === 10900));
});

test('mergeServiceItems: 실패·누락·모호성은 값을 덮어쓰지 않고 unchanged_unverified', () => {
  const failed = mergeServiceItems({
    prevItems: [baseItem], service, source,
    outcome: { ok: false, http_status: 503, reason: 'http_503' },
    nowIso: '2026-12-22T07:00:00+09:00', targetDate: '2026-12-22',
  });
  assert.equal(failed.items[0].status, 'unchanged_unverified');
  assert.equal(failed.items[0].status_reason, 'http_503');
  assert.equal(failed.items[0].final_price_krw, 12900);
  assert.equal(failed.items[0].list_price_krw, 18000);
  assert.equal(failed.items[0].last_verified_at, '2026-12-21T07:00:00+09:00');
  assert.equal(failed.changes.length, 0);

  const ambiguous = mergeServiceItems({
    prevItems: [baseItem], service, source,
    outcome: { ok: true, http_status: 200, parsed: { products: new Map(), unresolved: new Map([['wunari_newyear_2027', 'ambiguous_duplicate_label(1/2)']]), warnings: [] } },
    nowIso: '2026-12-22T07:00:00+09:00', targetDate: '2026-12-22',
  });
  assert.equal(ambiguous.items[0].status, 'unchanged_unverified');
  assert.equal(ambiguous.items[0].status_reason, 'ambiguous_duplicate_label(1/2)');
  assert.equal(ambiguous.sourceCheck.status, 'unchanged_unverified');

  const manual = mergeServiceItems({
    prevItems: [baseItem], service, source: null, outcome: null,
    nowIso: '2026-12-22T07:00:00+09:00', targetDate: '2026-12-22',
  });
  assert.equal(manual.items[0].status, 'unchanged_unverified');
  assert.equal(manual.items[0].status_reason, 'manual_no_public_price_page');
  assert.equal(manual.sourceCheck.mode, 'manual');
});

test('evaluateGuards: 단일 상품 50% 이상 급변·상품 수 감소는 fail-closed', () => {
  assert.equal(GUARD_MAX_CHANGE_PCT, 50);
  const okItem = { ...baseItem, status: 'verified_changed', prev_final_price_krw: 12900, final_price_krw: 12700 };
  assert.equal(evaluateGuards([baseItem], [okItem]).length, 0);

  const edge = { ...baseItem, status: 'verified_changed', prev_final_price_krw: 10000, final_price_krw: 15000 };
  const v1 = evaluateGuards([{ ...baseItem, final_price_krw: 10000 }], [edge]);
  assert.equal(v1.length, 1);
  assert.equal(v1[0].type, 'single_price_change');
  assert.equal(v1[0].change_pct, 50);

  const unverified = { ...baseItem, status: 'unchanged_unverified', status_reason: 'robots_disallowed' };
  assert.equal(evaluateGuards([baseItem], [unverified]).length, 0);

  const drop = evaluateGuards([baseItem, { ...baseItem, product_id: 'p2' }], [unverified]);
  assert.equal(drop.length, 1);
  assert.equal(drop[0].type, 'item_count_drop');
});
