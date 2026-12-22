#!/usr/bin/env node
// 사주시세 (SajuSise) — 일일 가격 스냅샷 점검·갱신 (외부 의존성 0, Node 18+)
//
// 실행:
//   node scripts/snapshot-update.mjs                 # 오늘(KST) 스냅샷 생성
//   node scripts/snapshot-update.mjs --dry-run       # 파일을 쓰지 않고 점검 결과만 출력
//   node scripts/snapshot-update.mjs --date 2026-12-22 [--force] [--json]
//
// 원칙
//  - 공개 웹 페이지·공식 스토어 공개 목록(HTTP fetch)만, 순차 요청 + 요청 간 1초 이상 + 20초 타임아웃 +
//    명시적 User-Agent 로 확인한다. robots.txt 를 존중한다(Disallow 대상은 확인하지 않고 기존 값 유지).
//  - 파싱 실패 · HTTP 4xx/5xx · JS 렌더링 필요 · 봇 차단 · 중복 라벨 모호성은 절대 값을 덮어쓰지 않는다.
//    → 기존 검증 값 유지 + 항목 status: "unchanged_unverified" + status_reason 기록. 추측/임의 수정 금지.
//  - fail-closed 가드: 단일 상품 실결제가 50% 이상 급변하거나 전체 상품 수가 줄면 데이터를 쓰지 않고
//    reports/snapshot-<date>.json 에 변경 리포트만 남긴 뒤 exit 2 (워크플로가 커밋·배포를 중단한다).
//  - 검증을 통과한 경우에만 data/prices/<date>.json 생성, data/changelog.json 갱신을 수행한다.
//    (public/api 산출물과 as_of_date 는 scripts/build.mjs 가 최신 스냅샷을 읽어 생성한다.)
//
// exit code: 0 = 적용/변경 없음/드라이런 정상 · 1 = 실행 오류 · 2 = 가드로 차단(자동 배포 중단)
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.SAJUSISE_DATA_DIR ? resolve(process.env.SAJUSISE_DATA_DIR) : join(ROOT, 'data');
const PRICES_DIR = join(DATA_DIR, 'prices');
const REPORTS_DIR = join(ROOT, 'reports');

export const USER_AGENT = 'SajuSiseSnapshotBot/1.0 (+https://sajusise.pages.dev/about/relations.html)';
export const GUARD_MAX_CHANGE_PCT = 50;
const FETCH_TIMEOUT_MS = 20_000;
const DEFAULT_DELAY_MS = Number(process.env.SNAPSHOT_REQUEST_DELAY_MS ?? 1100);

// ───────────────────────── 공통 유틸 ─────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseWon(text) {
  const m = String(text ?? '').match(/[\d,]+/);
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeHtml(input) {
  return String(input ?? '').replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, e) => {
    if (/^#x/i.test(e)) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (e.startsWith('#')) return String.fromCodePoint(parseInt(e.slice(1), 10));
    return HTML_ENTITIES[e.toLowerCase()] ?? m;
  });
}

// HTML → 사람이 읽는 텍스트(스크립트/스타일 제거, 태그 → 공백, 공백 정규화)
export function htmlToText(html) {
  const withoutBlocks = String(html ?? '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtml(withoutBlocks).replace(/\s+/g, ' ').trim();
}

function normalizeSpaces(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

// KST 벽시계 기준 날짜/시각. 예: { date: '2026-12-22', iso: '2026-12-22T07:00:05+09:00', time: '07:00' }
export function toKst(now = new Date()) {
  const shifted = new Date(now.getTime() + 9 * 3600 * 1000);
  const iso = shifted.toISOString().slice(0, 19) + '+09:00';
  return { date: iso.slice(0, 10), time: iso.slice(11, 16), iso };
}

// ───────────────────────── robots.txt (간단 파서) ─────────────────────────

function pickRobotsRules(robotsTxt, agentToken) {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  for (const raw of String(robotsTxt ?? '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      if (!current) continue;
      current.rules.push({ allow: key === 'allow', path: value });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  const token = String(agentToken || '').toLowerCase();
  const specific = groups.filter((g) => g.agents.some((a) => a !== '*' && a !== '' && token.includes(a)));
  const chosen = specific.length > 0 ? specific : groups.filter((g) => g.agents.includes('*'));
  return chosen.flatMap((g) => g.rules).filter((r) => r.path !== '');
}

function robotsRuleMatches(rulePath, pathWithQuery) {
  let p = rulePath;
  let anchored = false;
  if (p.endsWith('$')) {
    anchored = true;
    p = p.slice(0, -1);
  }
  const re = new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + (anchored ? '$' : ''));
  return re.test(pathWithQuery);
}

// robots.txt 규칙 평가(가장 긴 패턴 우선, 동률이면 Allow). 규칙이 없으면 허용.
export function robotsAllows(robotsTxt, agentToken, pathWithQuery) {
  const rules = pickRobotsRules(robotsTxt, agentToken);
  let best = null;
  for (const rule of rules) {
    if (!robotsRuleMatches(rule.path, pathWithQuery)) continue;
    const len = rule.path.length;
    if (!best || len > best.len || (len === best.len && rule.allow && !best.allow)) {
      best = { len, allow: rule.allow };
    }
  }
  return best ? best.allow : true;
}

// ───────────────────────── 페이지 파서 ─────────────────────────
// 각 파서는 { products: Map<product_id, {final_price_krw, list_price_krw?, availability?}>,
//             unresolved: Map<product_id, reason>, warnings: string[] } 를 반환한다.
// 추적 중인 상품 라벨을 못 찾거나 값이 서로 충돌하면 products 에 넣지 않고 unresolved 에 사유를 남긴다.

export function parseWunari(html) {
  const products = new Map();
  const unresolved = new Map();
  const warnings = [];
  const productMap = {
    annual: 'wunari_newyear_2027',
    traditional: 'wunari_traditional',
    couple: 'wunari_couple',
    money: 'wunari_money',
    work: 'wunari_career',
    romance: 'wunari_love',
    study: 'wunari_study',
  };
  const found = new Map();
  for (const m of String(html).matchAll(/<article\b[^>]*data-product="([^"]+)"[^>]*>[\s\S]*?<\/article>/gi)) {
    const key = m[1];
    const seg = m[0];
    const pid = productMap[key];
    if (!pid) { warnings.push(`untracked_product:${key}`); continue; }
    const originM = seg.match(/card-origin-price[^>]*>\s*([\d,]+)\s*원/);
    const priceM = seg.match(/card-price-tag[^>]*>\s*([\d,]+)\s*원/);
    if (!priceM) { unresolved.set(pid, 'price_tag_missing'); continue; }
    if (found.has(pid)) { unresolved.set(pid, 'duplicate_card_on_page'); continue; }
    const final = parseWon(priceM[1]);
    const list = originM ? parseWon(originM[1]) : null;
    const availability = /판매\s*준비중/.test(seg) ? 'preparing' : 'available';
    found.set(pid, { final_price_krw: final, list_price_krw: list, availability });
  }
  for (const pid of Object.values(productMap)) {
    if (unresolved.has(pid)) continue;
    if (!found.has(pid)) { unresolved.set(pid, 'label_not_found_on_page'); continue; }
    products.set(pid, found.get(pid));
  }
  return { products, unresolved, warnings };
}

// App Store KR 공개 "앱 내 구입" 목록(<div class="text-pair"><span>이름</span><span>￦가격</span></div>)
export function parseAppleIap(html, labelMap, { titleCheck } = {}) {
  const products = new Map();
  const unresolved = new Map();
  const warnings = [];
  if (titleCheck) {
    const titleM = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleM ? decodeHtml(titleM[1]).trim() : '';
    if (!titleCheck.test(title)) throw new Error(`unexpected_page_title:${title.slice(0, 60)}`);
  }
  const byLabel = new Map();
  for (const m of String(html).matchAll(/<div class="text-pair[^"]*">\s*<span>([^<]+)<\/span>\s*<span>([^<]+)<\/span>\s*<\/div>/gi)) {
    const label = normalizeSpaces(decodeHtml(m[1]));
    const priceText = decodeHtml(m[2]).trim();
    const pm = priceText.match(/[₩￦]\s*([\d,]+)/);
    if (!pm) continue;
    const amount = parseWon(pm[1]);
    if (!Number.isFinite(amount)) continue;
    if (!byLabel.has(label)) byLabel.set(label, new Set());
    byLabel.get(label).add(amount);
  }
  for (const [label, pid] of labelMap) {
    const amounts = byLabel.get(normalizeSpaces(label));
    if (!amounts) { unresolved.set(pid, 'label_not_found_on_page'); continue; }
    if (amounts.size > 1) {
      unresolved.set(pid, `ambiguous_duplicate_label(${[...amounts].sort((a, b) => a - b).join('/')})`);
      continue;
    }
    products.set(pid, { final_price_krw: [...amounts][0], list_price_krw: null });
  }
  return { products, unresolved, warnings };
}

const JEOMSIN_LABELS = [
  ['1개월 광고 제거 월정액 (자동 갱신)', 'jeomsin_adfree_1m'],
  ['3개월 광고 제거 월정액 (자동 갱신)', 'jeomsin_adfree_3m'],
  ['소원카드 1개', 'jeomsin_wishcard_1'],
  ['소원카드 2개', 'jeomsin_wishcard_2'],
  ['소원카드 5개', 'jeomsin_wishcard_5'],
  ['소원카드 10개 + 1개', 'jeomsin_wishcard_10p1'],
];

const HELLOBOT_LABELS = [
  ['하트 12', 'hellobot_hearts_12'],
  ['하트 25', 'hellobot_hearts_25'],
  ['하트 50', 'hellobot_hearts_50'],
  ['하트 75', 'hellobot_hearts_75'],
  ['하트 100', 'hellobot_hearts_100'],
  ['하트 150', 'hellobot_hearts_150'],
  ['하트 200', 'hellobot_hearts_200'],
  ['헬로우봇 멤버십', 'hellobot_membership_monthly'],
];

const CHUNMYUNG_LABELS = [
  ['촛불 3개', 'chunmyung_candle_3'],
  ['촛불 10개', 'chunmyung_candle_10'],
  ['촛불 22개', 'chunmyung_candle_22'],
  ['촛불 46개', 'chunmyung_candle_46'],
  ['촛불 142개', 'chunmyung_candle_142'],
  ['촛불 244개', 'chunmyung_candle_244'],
];

export function parseJeomsin(html) {
  return parseAppleIap(html, JEOMSIN_LABELS, { titleCheck: /점신/ });
}
export function parseHellobot(html) {
  return parseAppleIap(html, HELLOBOT_LABELS, { titleCheck: /헬로우봇/ });
}
export function parseChunmyung(html) {
  const out = parseAppleIap(html, CHUNMYUNG_LABELS, { titleCheck: /천명/ });
  // App Store 소개 문구: "10,000원 부터 시작하는 합리적인 상담 가격"
  const text = htmlToText(html);
  if (/10,000\s*원\s*부터/.test(text)) {
    out.products.set('chunmyung_consult_min', { final_price_krw: 10000, list_price_krw: null });
  } else {
    out.unresolved.set('chunmyung_consult_min', 'label_not_found_on_page');
  }
  // 상담사 1곳 예시 페이지(요금이 상담사별로 달라 대표성 없음)는 자동 갱신 대상에서 제외하고 기존 값을 유지한다.
  out.unresolved.set('chunmyung_teller_example', 'manual_single_example_teller_not_auto_tracked');
  return out;
}

export function parseSajugate(html) {
  const products = new Map();
  const unresolved = new Map();
  const warnings = [];
  const productMap = {
    '토큰 4개': 'sajugate_token_4',
    '토큰 10개': 'sajugate_token_10',
    '토큰 20개': 'sajugate_token_20',
    '만세력PRO 1일 사용권': 'sajugate_manseyeokpro_1d',
    '만세력PRO 7일 사용권': 'sajugate_manseyeokpro_7d',
    '만세력PRO 30일 사용권': 'sajugate_manseyeokpro_30d',
    '만세력PRO 60일 사용권': 'sajugate_manseyeokpro_60d',
  };
  const found = new Map();
  for (const m of String(html).matchAll(/<li class="sct_li[^"]*"[^>]*>[\s\S]*?<\/li>/gi)) {
    const seg = m[0];
    const nameM = seg.match(/<div class="sct_txt">\s*<a[^>]*>([\s\S]*?)<\/a>/);
    if (!nameM) continue;
    const name = normalizeSpaces(decodeHtml(nameM[1].replace(/<[^>]+>/g, ' ')));
    const pid = productMap[name];
    if (!pid) { warnings.push(`untracked_product:${name}`); continue; }
    const costM = seg.match(/<div class="sct_cost">([\s\S]*?)<\/div>/);
    if (!costM) { unresolved.set(pid, 'cost_missing'); continue; }
    const prices = [...costM[1].matchAll(/([\d,]+)\s*원/g)].map((x) => parseWon(x[1])).filter((n) => Number.isFinite(n));
    if (prices.length === 0) { unresolved.set(pid, 'price_missing'); continue; }
    if (found.has(pid)) { unresolved.set(pid, 'duplicate_item_on_page'); continue; }
    found.set(pid, { list_price_krw: prices[0], final_price_krw: prices[prices.length - 1] });
  }
  for (const pid of Object.values(productMap)) {
    if (unresolved.has(pid)) continue;
    if (!found.has(pid)) { unresolved.set(pid, 'label_not_found_on_page'); continue; }
    products.set(pid, found.get(pid));
  }
  return { products, unresolved, warnings };
}

export function parseMitjul(html) {
  const products = new Map();
  const unresolved = new Map();
  const text = htmlToText(html);
  const m = text.match(/「팔자 한 권」\s*([\d,]+)\s*원/);
  if (!m) {
    unresolved.set('mitjul_palja_one_book', 'label_not_found_on_page');
  } else {
    const price = parseWon(m[1]);
    products.set('mitjul_palja_one_book', { list_price_krw: price, final_price_krw: price });
  }
  return { products, unresolved, warnings: [] };
}

export function parseMyeongmun(html) {
  const products = new Map();
  const unresolved = new Map();
  const warnings = [];
  const productMap = {
    '오늘 하루 정밀': 'myeongmun_today_990',
    '서른 날 운세': 'myeongmun_30days',
    '2027 열두 달 달력': 'myeongmun_calendar_2027',
    '2027 정미년 신년운세': 'myeongmun_newyear_2027',
    '평생 사주 정본': 'myeongmun_lifetime',
    '연애·인연 심층': 'myeongmun_love',
    '결혼운 정밀': 'myeongmun_marriage',
    '재물·금전운 정밀': 'myeongmun_money',
    '사주로 보는 적성·진로': 'myeongmun_aptitude',
    '타고난 나의 기질 심화편': 'myeongmun_temperament',
    '전권 묶음': 'myeongmun_all_pass',
  };
  const found = new Map();
  for (const bm of String(html).matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/gi)) {
    const seg = bm[0];
    const h3 = seg.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    if (!h3) continue;
    const name = normalizeSpaces(decodeHtml(h3[1].replace(/<[^>]+>/g, ' ')));
    const pid = productMap[name];
    if (!pid) { warnings.push(`untracked_product:${name}`); continue; }
    const entries = [...seg.matchAll(/<p class="tnum[^"]*">\s*([\d,]+)\s*원\s*<\/p>/gi)].map((m) => ({
      price: parseWon(m[1]),
      strike: /line-through/i.test(m[0]),
    }));
    const normal = entries.filter((e) => !e.strike);
    const strike = entries.filter((e) => e.strike);
    if (normal.length === 0) { unresolved.set(pid, 'price_missing'); continue; }
    if (found.has(pid)) { unresolved.set(pid, 'duplicate_card_on_page'); continue; }
    const final = normal[normal.length - 1].price;
    let list = strike.length > 0 ? strike[0].price : (normal.length > 1 ? normal[0].price : null);
    if (list !== null && !(list > final)) list = null;
    found.set(pid, { final_price_krw: final, list_price_krw: list });
  }
  for (const pid of Object.values(productMap)) {
    if (unresolved.has(pid)) continue;
    if (!found.has(pid)) { unresolved.set(pid, 'label_not_found_on_page'); continue; }
    products.set(pid, found.get(pid));
  }
  return { products, unresolved, warnings };
}

export function parseChunmun(html) {
  const products = new Map();
  const unresolved = new Map();
  const text = htmlToText(html);
  const defs = [
    ['chunmun_traditional', '본질 탐색 정통사주', 'two'],
    ['chunmun_newyear_2027', '2027 정미년(丁未年) 신년운세', 'two'],
    ['chunmun_money', '부의 법칙 재물운', 'two'],
    ['chunmun_business', '성공 전략 사업운', 'two'],
    ['chunmun_love', '인연의 결 연애운', 'two'],
    ['chunmun_couple', '2인 합운 결혼운', 'two'],
    ['chunmun_study', '합격 성취 학업·시험 문서운', 'two'],
  ];
  for (const [pid, anchor] of defs) {
    const i = text.indexOf(anchor);
    if (i < 0) { unresolved.set(pid, 'label_not_found_on_page'); continue; }
    const slice = text.slice(i, i + 420);
    const m = slice.match(/([\d,]+)\s*원[^\d]{0,30}?([\d,]+)\s*원/);
    if (!m) { unresolved.set(pid, 'price_pattern_missing'); continue; }
    const list = parseWon(m[1]);
    const final = parseWon(m[2]);
    if (!(list > 0 && final > 0 && list >= final)) { unresolved.set(pid, `implausible_prices:${list}->${final}`); continue; }
    products.set(pid, { list_price_krw: list, final_price_krw: final });
  }
  return { products, unresolved, warnings: [] };
}

export function parseChosun(html) {
  const products = new Map();
  const unresolved = new Map();
  const text = htmlToText(html);
  const defs = [
    ['chosun_csat', '수능사주'],
    ['chosun_newyear_2027', '2027 신년운세'],
    ['chosun_aekttaem_newyear', '2027 액땜 신년운세'],
    ['chosun_seolhwa_newyear', '2027 설화의 신년사주'],
    ['chosun_traditional_lifetime', '평생운명 정통사주'],
    ['chosun_job_guide', '2027 취업공략 사주'],
  ];
  for (const [pid, anchor] of defs) {
    const i = text.indexOf(anchor);
    if (i < 0) { unresolved.set(pid, 'label_not_found_on_page'); continue; }
    const slice = text.slice(i, i + 240);
    const m = slice.match(/([\d,]+)\s*원\s*(\d+)\s*%\s*([\d,]+)\s*원/);
    if (!m) { unresolved.set(pid, 'price_pattern_missing'); continue; }
    const list = parseWon(m[1]);
    const final = parseWon(m[3]);
    if (!(list > 0 && final > 0 && list >= final)) { unresolved.set(pid, `implausible_prices:${list}->${final}`); continue; }
    products.set(pid, { list_price_krw: list, final_price_krw: final });
  }
  return { products, unresolved, warnings: [] };
}

export function parseSajucheongungPlay(html) {
  const products = new Map();
  const unresolved = new Map();
  const raw = String(html);
  if (!/kr\.co\.mentorbank\.www\.n46saju/.test(raw)) throw new Error('unexpected_page(package_id_missing)');
  // 앱 설명은 <script> 안 JSON(\u003cbr\u003e 이스케이프)에 있으므로 태그 제거 없이 원문에서 찾는다.
  const text = decodeHtml(raw.replace(/\\u003cbr\\u003e/gi, ' ').replace(/\\u003c[^>]*?\\u003e/gi, ' '));
  const m = text.match(/30초\s*(\d[\d,]*)\s*원\s*~\s*(\d[\d,]*)\s*원/);
  if (!m) {
    unresolved.set('sajucheongung_nanum_30s', 'price_range_not_found');
  } else {
    const lo = parseWon(m[1]);
    const hi = parseWon(m[2]);
    if (!(lo > 0 && hi >= lo)) unresolved.set('sajucheongung_nanum_30s', `implausible_range:${lo}-${hi}`);
    else products.set('sajucheongung_nanum_30s', { final_price_krw: lo, list_price_krw: null });
  }
  // 선불·060 요금은 제3자 인용(C등급)뿐이라 공식 재확인 전까지 자동 갱신하지 않는다.
  unresolved.set('sajucheongung_prepaid_30s', 'manual_third_party_citation_only');
  unresolved.set('sajucheongung_060_30s', 'manual_third_party_citation_only');
  return { products, unresolved, warnings: [] };
}

// 자동 확인이 가능한 공개 소스. 여기 없는 서비스(포스텔러·신한라이프)는 수동 확인 대상으로 기존 값을 유지한다.
export const SOURCES = [
  {
    serviceId: 'wunari',
    page: '운나리 공식 판매 페이지',
    url: 'https://wunari.mycrew.run/',
    parse: parseWunari,
  },
  {
    serviceId: 'jeomsin',
    page: 'App Store KR 공개 앱 내 구입 목록',
    url: 'https://apps.apple.com/kr/app/2027점신-신년-관상-사주-타로-궁합-상담-만세력/id960571015',
    parse: parseJeomsin,
  },
  {
    serviceId: 'hellobot',
    page: 'App Store KR 공개 앱 내 구입 목록',
    url: 'https://apps.apple.com/kr/app/id1294957719',
    parse: parseHellobot,
  },
  {
    serviceId: 'sajugate',
    page: '사주게이트 공식 상점',
    url: 'https://www.sajugate.com/shop/',
    parse: parseSajugate,
  },
  {
    serviceId: 'mitjul',
    page: '밑줄사주 공식 비교 페이지',
    url: 'https://mitjulsaju.com/compare',
    parse: parseMitjul,
  },
  {
    serviceId: 'myeongmun',
    page: '명문사주 공식 가격 페이지',
    url: 'https://myeongmunsaju.com/pricing',
    parse: parseMyeongmun,
  },
  {
    serviceId: 'chunmun',
    page: '천문사주 공식 홈페이지',
    url: 'https://www.chunmunsaju.com/',
    parse: parseChunmun,
  },
  {
    serviceId: 'chosun',
    page: '조선사주 공식 정통사주 페이지',
    url: 'https://chosunsaju.com/saju/traditional',
    parse: parseChosun,
  },
  {
    serviceId: 'chunmyung',
    page: 'App Store KR 공개 앱 내 구입 목록·소개 문구',
    url: 'https://apps.apple.com/kr/app/id1523393136',
    parse: parseChunmyung,
  },
  {
    serviceId: 'sajucheongung',
    page: 'Google Play 공개 앱 소개 문구',
    url: 'https://play.google.com/store/apps/details?id=kr.co.mentorbank.www.n46saju',
    parse: parseSajucheongungPlay,
  },
];

// ───────────────────────── 스냅샷 병합 로직 ─────────────────────────

function buildVerifiedItem(prev, cand, { nowIso, prevFinals }) {
  if (!cand || typeof cand !== 'object') return { error: 'empty_candidate' };
  let newFinal;
  if (prev.price_type === 'free') {
    newFinal = 0;
  } else {
    newFinal = cand.final_price_krw;
    if (!Number.isInteger(newFinal) || newFinal < 0) return { error: `invalid_final_price:${newFinal}` };
  }
  let newList = (cand.list_price_krw !== undefined && cand.list_price_krw !== null)
    ? cand.list_price_krw
    : (prev.list_price_krw ?? null);
  if (newList !== null && !Number.isInteger(newList)) return { error: `invalid_list_price:${newList}` };
  let newInstant;
  if (newList !== null) {
    if (newList < newFinal) return { error: `list_below_final:${newList}<${newFinal}` };
    newInstant = newList - newFinal - (prev.coupon_krw || 0);
    if (newInstant < 0 || !Number.isInteger(newInstant)) return { error: `implausible_discount:${newInstant}` };
  } else {
    newInstant = prev.instant_discount_krw ?? null;
    if (prev.list_price_krw === null && newFinal !== prev.final_price_krw) newInstant = null;
  }
  const newAvailability = (cand.availability === 'available' || cand.availability === 'preparing')
    ? cand.availability
    : prev.availability;

  const changes = [];
  if (newFinal !== prev.final_price_krw) changes.push({ field: 'final_price_krw', before: prev.final_price_krw, after: newFinal });
  if (newList !== (prev.list_price_krw ?? null)) changes.push({ field: 'list_price_krw', before: prev.list_price_krw ?? null, after: newList });
  if (newInstant !== (prev.instant_discount_krw ?? null)) changes.push({ field: 'instant_discount_krw', before: prev.instant_discount_krw ?? null, after: newInstant });
  if (newAvailability !== prev.availability) changes.push({ field: 'availability', before: prev.availability, after: newAvailability });

  let changeKrw = null;
  let changePct = null;
  let isAllTimeLow = null;
  if (typeof prev.final_price_krw === 'number' && typeof newFinal === 'number') {
    changeKrw = newFinal - prev.final_price_krw;
    changePct = prev.final_price_krw > 0 ? Math.round((changeKrw / prev.final_price_krw) * 1000) / 10 : null;
    if (Array.isArray(prevFinals) && prevFinals.length > 0) isAllTimeLow = newFinal < Math.min(...prevFinals);
  }

  const item = {
    ...prev,
    list_price_krw: newList,
    instant_discount_krw: newInstant,
    final_price_krw: newFinal,
    prev_final_price_krw: prev.final_price_krw ?? null,
    change_krw: changeKrw,
    change_pct: changePct,
    is_all_time_low: isAllTimeLow,
    availability: newAvailability,
    last_verified_at: nowIso,
    status: changes.length > 0 ? 'verified_changed' : 'verified',
  };
  delete item.status_reason;
  return { item, changes };
}

function carryUnverifiedItem(prev, reason, history) {
  const prevFinals = (history || []).map((h) => h.final).filter((n) => typeof n === 'number');
  const item = { ...prev };
  item.prev_final_price_krw = prev.final_price_krw ?? null;
  if (typeof prev.final_price_krw === 'number') {
    item.change_krw = 0;
    item.change_pct = 0;
    item.is_all_time_low = prevFinals.length > 0 ? prev.final_price_krw < Math.min(...prevFinals) : null;
  } else {
    item.change_krw = prev.change_krw ?? null;
    item.change_pct = prev.change_pct ?? null;
    item.is_all_time_low = prev.is_all_time_low ?? null;
  }
  item.last_verified_at = prev.last_verified_at;
  item.status = 'unchanged_unverified';
  item.status_reason = reason;
  return item;
}

// 한 서비스의 직전 스냅샷 항목들 + 소스 점검 결과 → 새 항목들·변경 로그·소스 체크 기록.
// outcome = null 이면 수동/자동 소스 없음(기존 값 유지).
export function mergeServiceItems({ prevItems, service, source = null, outcome = null, nowIso, historyByProduct = new Map(), targetDate }) {
  const items = [];
  const changes = [];
  let verified = 0;
  let changed = 0;
  let unverified = 0;
  const unverifiedReasons = {};

  for (const prev of prevItems) {
    let cand = null;
    let reason = null;
    if (!outcome) {
      reason = 'manual_no_public_price_page';
    } else if (!outcome.ok) {
      reason = outcome.reason || 'source_failed';
    } else {
      cand = outcome.parsed.products.get(prev.product_id) || null;
      if (!cand) reason = outcome.parsed.unresolved.get(prev.product_id) || 'label_not_found_on_page';
    }

    if (cand) {
      const prevFinals = (historyByProduct.get(prev.product_id) || []).map((h) => h.final);
      const built = buildVerifiedItem(prev, cand, { nowIso, prevFinals });
      if (!built.error) {
        items.push(built.item);
        verified += 1;
        if (built.changes.length > 0) {
          changed += 1;
          for (const c of built.changes) {
            changes.push({
              date: targetDate,
              service_id: prev.service_id,
              service_name: prev.service_name,
              product_id: prev.product_id,
              field: c.field,
              before: c.before,
              after: c.after,
              reason: `일일 자동 점검 — ${source?.page || '공개 페이지'}`,
              source_url: prev.source_url,
            });
          }
        }
        continue;
      }
      reason = built.error;
    }

    unverified += 1;
    unverifiedReasons[reason] = (unverifiedReasons[reason] || 0) + 1;
    items.push(carryUnverifiedItem(prev, reason, historyByProduct.get(prev.product_id)));
  }

  let status;
  if (!outcome || !outcome.ok) status = 'unchanged_unverified';
  else if (verified === 0) status = 'unchanged_unverified';
  else if (verified < prevItems.length) status = 'partial';
  else if (changed > 0) status = 'verified_changed';
  else status = 'verified';

  const sourceCheck = {
    service_id: service.id,
    service_name: service.name,
    status,
    mode: source ? 'auto' : 'manual',
    page: source?.page ?? null,
    source_url: source?.url ?? null,
    http_status: outcome?.http_status ?? null,
    checked_at: nowIso,
    products_total: prevItems.length,
    products_verified: verified,
    products_changed: changed,
    products_unverified: unverified,
    reason: outcome ? (outcome.ok ? null : outcome.reason) : 'manual_no_public_price_page',
    ...(Object.keys(unverifiedReasons).length ? { unverified_reasons: unverifiedReasons } : {}),
    ...(outcome?.robots ? { robots: outcome.robots } : {}),
    ...(outcome?.parsed?.warnings?.length ? { warnings: outcome.parsed.warnings } : {}),
  };
  return { items, changes, sourceCheck };
}

// fail-closed 가드: 단일 상품 실결제가 50% 이상 급변 / 전체 상품 수 감소
export function evaluateGuards(prevItems, nextItems, { maxChangePct = GUARD_MAX_CHANGE_PCT } = {}) {
  const violations = [];
  const prevBy = new Map(prevItems.map((it) => [it.product_id, it]));
  for (const it of nextItems) {
    if (it.status !== 'verified' && it.status !== 'verified_changed') continue;
    const prev = prevBy.get(it.product_id);
    if (!prev) continue;
    const a = prev.final_price_krw;
    const b = it.final_price_krw;
    if (typeof a === 'number' && typeof b === 'number' && a > 0 && b !== a) {
      const pct = Math.abs((b - a) / a) * 100;
      if (pct >= maxChangePct) {
        violations.push({
          type: 'single_price_change',
          service_id: it.service_id,
          product_id: it.product_id,
          prev_final_price_krw: a,
          new_final_price_krw: b,
          change_pct: Math.round(pct * 10) / 10,
        });
      }
    }
  }
  if (nextItems.length < prevItems.length) {
    violations.push({ type: 'item_count_drop', prev_count: prevItems.length, next_count: nextItems.length });
  }
  return violations;
}

// ───────────────────────── HTTP 클라이언트(순차·저속·robots) ─────────────────────────

function createHttpClient({ delayMs = DEFAULT_DELAY_MS, timeoutMs = FETCH_TIMEOUT_MS, fetchImpl = (...a) => fetch(...a) } = {}) {
  let lastAt = 0;
  const robotsCache = new Map();

  async function politeFetch(url, accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8') {
    if (lastAt > 0) {
      const wait = delayMs - (Date.now() - lastAt);
      if (wait > 0) await sleep(wait);
    }
    lastAt = Date.now();
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'user-agent': USER_AGENT, accept, 'accept-language': 'ko-KR,ko;q=0.9,en;q=0.5' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      return {
        ok: res.ok,
        status: res.status,
        finalUrl: res.url || url,
        contentType: (res.headers.get('content-type') || '').toLowerCase(),
        text,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        error: err && (err.name === 'TimeoutError' || err.name === 'AbortError') ? 'timeout' : String(err?.message || err),
        contentType: '',
        text: '',
      };
    }
  }

  async function checkRobots(url) {
    const u = new URL(url);
    let entry = robotsCache.get(u.origin);
    if (!entry) {
      const res = await politeFetch(`${u.origin}/robots.txt`, 'text/plain,*/*');
      if (res.status === 404 || res.status === 410) entry = { kind: 'none', status: res.status };
      else if (res.status >= 400 && res.status < 500) entry = { kind: 'none', status: res.status };
      else if (!res.ok) entry = { kind: 'unreachable', status: res.status, error: res.error || `http_${res.status}` };
      else entry = { kind: 'rules', status: res.status, text: res.text };
      robotsCache.set(u.origin, entry);
    }
    const pathWithQuery = u.pathname + u.search;
    if (entry.kind === 'none') return { allowed: true, robots_status: entry.status, note: 'robots_not_found' };
    if (entry.kind === 'unreachable') return { allowed: false, robots_status: entry.status, note: `robots_unreachable:${entry.error}` };
    const allowed = robotsAllows(entry.text, 'SajuSiseSnapshotBot', pathWithQuery);
    return { allowed, robots_status: entry.status, note: allowed ? 'allowed_by_robots' : 'disallowed_by_robots' };
  }

  return { politeFetch, checkRobots };
}

async function checkSource(source, client, { nowIso }) {
  const robots = await client.checkRobots(source.url);
  if (!robots.allowed) {
    return { ok: false, http_status: null, reason: robots.note.startsWith('robots_unreachable') ? robots.note : 'robots_disallowed', robots, checked_at: nowIso };
  }
  const res = await client.politeFetch(source.url);
  if (!res.ok) {
    const reason = res.status > 0 ? `http_${res.status}` : `fetch_error:${res.error}`;
    return { ok: false, http_status: res.status || null, reason, robots, checked_at: nowIso };
  }
  if (!/html|text\/(plain)?/.test(res.contentType) && res.contentType !== '') {
    return { ok: false, http_status: res.status, reason: `unexpected_content_type:${res.contentType}`, robots, checked_at: nowIso };
  }
  try {
    const parsed = source.parse(res.text);
    return { ok: true, http_status: res.status, parsed, robots, final_url: res.finalUrl, checked_at: nowIso };
  } catch (err) {
    return { ok: false, http_status: res.status, reason: `parse_error:${err.message}`, robots, checked_at: nowIso };
  }
}

// ───────────────────────── 파일 IO ─────────────────────────

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function listSnapshotDates() {
  if (!existsSync(PRICES_DIR)) return [];
  return readdirSync(PRICES_DIR)
    .map((f) => f.match(/^(\d{4}-\d{2}-\d{2})\.json$/)?.[1])
    .filter(Boolean)
    .sort();
}

function buildReport({ targetDate, prevDate, nowIso, dryRun, violations, checkSummary, changes, sourceChecks, nextItems }) {
  return {
    kind: 'sajusise_snapshot_update_report',
    date_kst: targetDate,
    prev_date_kst: prevDate,
    generated_at: nowIso,
    dry_run: dryRun,
    status: violations.length > 0 ? 'blocked_by_guard' : (dryRun ? 'dry_run_ok' : 'applied'),
    guards: { max_single_change_pct: GUARD_MAX_CHANGE_PCT, violations },
    summary: checkSummary,
    changes,
    source_checks: sourceChecks,
    planned_items: nextItems.map((it) => ({
      service_id: it.service_id,
      product_id: it.product_id,
      product_name: it.product_name,
      prev_final_price_krw: it.prev_final_price_krw,
      final_price_krw: it.final_price_krw,
      change_krw: it.change_krw,
      change_pct: it.change_pct,
      status: it.status,
      ...(it.status_reason ? { status_reason: it.status_reason } : {}),
    })),
  };
}

function printReportLines(report, { verbose = false } = {}) {
  const label = report.dry_run ? 'DRY-RUN' : (report.status === 'blocked_by_guard' ? '차단' : '적용');
  console.log(`사주시세 일일 스냅샷 점검 [${label}] 대상일 ${report.date_kst} (직전 ${report.prev_date_kst}) · ${report.generated_at}`);
  for (const sc of report.source_checks) {
    const extra = sc.status === 'unchanged_unverified' || sc.status === 'partial'
      ? ` · 사유 ${sc.reason || JSON.stringify(sc.unverified_reasons || {})}`
      : '';
    console.log(`  - ${sc.service_id} (${sc.service_name}) [${sc.status}${sc.mode === 'manual' ? '·manual' : ''}] 확인 ${sc.products_verified}/${sc.products_total} · 변경 ${sc.products_changed} · 미확인 유지 ${sc.products_unverified}${extra}`);
  }
  const s = report.summary;
  console.log(`요약: 상품 ${s.products_total}개 — 검증 ${s.products_verified}(변동 ${s.products_changed}) · 미확인 유지 ${s.products_unchanged_unverified}`);
  if (report.changes.length > 0) {
    console.log('변경 내역:');
    for (const c of report.changes) console.log(`  · ${c.service_name} ${c.product_id} ${c.field}: ${c.before} → ${c.after}`);
  } else {
    console.log('변경 내역: 없음');
  }
  if (report.guards.violations.length > 0) {
    console.log('⚠️ fail-closed 가드 위반 — 자동 반영/배포를 중단합니다:');
    for (const v of report.guards.violations) console.log(`  · ${JSON.stringify(v)}`);
  }
  if (verbose) console.log(JSON.stringify(report, null, 2));
}

// ───────────────────────── main ─────────────────────────

function parseArgs(argv) {
  const args = { dryRun: false, force: false, json: false, date: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--force') args.force = true;
    else if (a === '--json') args.json = true;
    else if (a === '--date') { args.date = argv[++i]; }
    else if (a.startsWith('--date=')) args.date = a.slice('--date='.length);
    else throw new Error(`알 수 없는 인자: ${a}`);
  }
  if (args.date && !/^\d{4}-\d{2}-\d{2}$/.test(args.date)) throw new Error(`--date 형식은 YYYY-MM-DD 여야 합니다: ${args.date}`);
  return args;
}

export async function run(argv = process.argv.slice(2), { now = new Date(), fetchImpl, delayMs } = {}) {
  const args = parseArgs(argv);
  const kst = toKst(now);
  const nowIso = kst.iso;
  const targetDate = args.date || kst.date;
  const snapshotDates = listSnapshotDates();
  if (snapshotDates.length === 0) throw new Error('data/prices 에 스냅샷 파일이 없습니다');
  const latestDate = snapshotDates[snapshotDates.length - 1];
  if (targetDate < latestDate) throw new Error(`대상 날짜(${targetDate})가 최신 스냅샷(${latestDate})보다 이전입니다`);

  if (targetDate === latestDate && !args.force) {
    const message = `${targetDate} 스냅샷이 이미 있습니다 — 변경 없음(--force 로 재점검·갱신)`;
    console.log(`ℹ️ ${message}`);
    return { exitCode: 0, report: { kind: 'sajusise_snapshot_update_report', date_kst: targetDate, status: 'exists_noop', message } };
  }

  const prevDates = snapshotDates.filter((d) => d < targetDate);
  if (prevDates.length === 0) throw new Error('직전 스냅샷이 없어 전일 비교 스냅샷을 만들 수 없습니다');
  const prevDate = prevDates[prevDates.length - 1];
  const allSnapshots = snapshotDates
    .map((d) => ({ date: d, data: readJson(join(PRICES_DIR, `${d}.json`)) }))
    .filter((s) => s.date < targetDate);
  const prevSnap = allSnapshots[allSnapshots.length - 1].data;
  if (prevSnap.date_kst !== prevDate) throw new Error(`직전 스냅샷 date_kst 불일치: ${prevSnap.date_kst}`);
  const prevItems = prevSnap.items;
  const prevByProduct = new Map(prevItems.map((it) => [it.product_id, it]));

  // 상품별 과거 실결제가 이력(대상일 이전)
  const historyByProduct = new Map();
  for (const snap of allSnapshots) {
    for (const it of snap.data.items || []) {
      if (typeof it.final_price_krw !== 'number') continue;
      if (!historyByProduct.has(it.product_id)) historyByProduct.set(it.product_id, []);
      historyByProduct.get(it.product_id).push({ date: snap.date, final: it.final_price_krw });
    }
  }

  const servicesFile = readJson(join(DATA_DIR, 'services.json'));
  const services = servicesFile.services;
  const sourceByService = new Map(SOURCES.map((s) => [s.serviceId, s]));
  const client = createHttpClient({ delayMs: delayMs ?? DEFAULT_DELAY_MS, fetchImpl });

  const nextItems = [];
  const sourceChecks = [];
  const changes = [];

  for (const service of services) {
    const svcPrevItems = prevItems.filter((it) => it.service_id === service.id);
    const source = sourceByService.get(service.id) || null;
    let outcome = null;
    if (source) {
      try {
        outcome = await checkSource(source, client, { nowIso });
      } catch (err) {
        outcome = { ok: false, http_status: null, reason: `check_error:${err.message}`, checked_at: nowIso };
      }
    }
    const merged = mergeServiceItems({
      prevItems: svcPrevItems,
      service,
      source,
      outcome,
      nowIso,
      historyByProduct,
      targetDate,
    });
    nextItems.push(...merged.items);
    changes.push(...merged.changes);
    sourceChecks.push(merged.sourceCheck);
  }

  const violations = evaluateGuards(prevItems, nextItems, { maxChangePct: GUARD_MAX_CHANGE_PCT });

  const verifiedCount = nextItems.filter((it) => it.status === 'verified' || it.status === 'verified_changed').length;
  const changedCount = nextItems.filter((it) => it.status === 'verified_changed').length;
  const unverifiedCount = nextItems.filter((it) => it.status === 'unchanged_unverified').length;
  const checkSummary = {
    checked_at: nowIso,
    products_total: nextItems.length,
    products_verified: verifiedCount,
    products_changed: changedCount,
    products_unchanged_unverified: unverifiedCount,
    sources_verified: sourceChecks.filter((c) => c.products_verified > 0).length,
    sources_unverified: sourceChecks.filter((c) => c.products_verified === 0).length,
    sources_manual: sourceChecks.filter((c) => c.mode === 'manual').length,
  };

  const report = buildReport({ targetDate, prevDate, nowIso, dryRun: args.dryRun, violations, checkSummary, changes, sourceChecks, nextItems });

  if (args.dryRun) {
    printReportLines(report, { verbose: args.json });
    return { exitCode: 0, report };
  }

  mkdirSync(REPORTS_DIR, { recursive: true });
  const reportPath = join(REPORTS_DIR, `snapshot-${targetDate}.json`);
  writeFileSync(reportPath, JSON.stringify(report, null, 2));

  if (violations.length > 0) {
    printReportLines(report);
    console.error(`⛔ fail-closed 가드로 반영·배포를 중단했습니다. 리포트: ${reportPath}`);
    return { exitCode: 2, report, reportPath };
  }

  // data_version: 같은 날짜가 이미 있으면(force) 접미사 증가, 없으면 .1
  const existingPath = join(PRICES_DIR, `${targetDate}.json`);
  let suffix = 1;
  if (existsSync(existingPath)) {
    const old = readJson(existingPath);
    const m = String(old.data_version || '').match(/\.(\d+)$/);
    if (m) suffix = Number(m[1]) + 1;
  }
  const dataVersion = `${targetDate}.${suffix}`;
  const firstAfterRestart = prevSnap.prev_date_kst === null;
  const newSnapshot = {
    schema_version: '1.0',
    date_kst: targetDate,
    generated_at: nowIso,
    data_version: dataVersion,
    prev_date_kst: prevDate,
    history_note: `전일(${prevDate}) 스냅샷과 비교했습니다. 공개 소스에서 확인하지 못한 항목은 값을 바꾸지 않고 기존 검증 값을 유지하며 status "unchanged_unverified" 로 표시합니다.`,
    check_summary: checkSummary,
    source_checks: sourceChecks,
    items: nextItems,
  };

  // changelog 갱신
  const changelogPath = join(DATA_DIR, 'changelog.json');
  const changelog = existsSync(changelogPath) ? readJson(changelogPath) : { schema_version: '1.0', items: [] };
  const summaryEntry = {
    date: targetDate,
    service_id: null,
    service_name: null,
    product_id: null,
    field: 'daily_check',
    before: prevDate,
    after: `검증 ${verifiedCount}건(변동 ${changedCount}건) · 기존값 유지(미확인) ${unverifiedCount}건`,
    reason: `일일 스냅샷 점검${firstAfterRestart ? ' (첫 전일 비교)' : ''}`,
    source_url: null,
  };
  const nextChangelog = {
    schema_version: changelog.schema_version || '1.0',
    date_kst: targetDate,
    generated_at: nowIso,
    data_version: dataVersion,
    note: '가격 스냅샷 변경 로그. 필드별 변동과 일일 점검 결과를 기록한다. 값이 확인되지 않은 항목은 변동 없음으로 기록하지 않고 status(unchanged_unverified)로 남긴다.',
    items: [...(changelog.items || []), ...changes, summaryEntry],
  };

  writeFileSync(existingPath, JSON.stringify(newSnapshot, null, 2) + '\n');
  writeFileSync(changelogPath, JSON.stringify(nextChangelog, null, 2) + '\n');

  printReportLines(report);
  console.log(`✅ 기록: data/prices/${targetDate}.json (data_version ${dataVersion}) · data/changelog.json 갱신 · 리포트 reports/snapshot-${targetDate}.json`);
  return { exitCode: 0, report, reportPath };
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  run()
    .then(({ exitCode }) => { process.exitCode = exitCode; })
    .catch((err) => {
      console.error(`❌ snapshot-update 실패: ${err.message}`);
      process.exitCode = 1;
    });
}
