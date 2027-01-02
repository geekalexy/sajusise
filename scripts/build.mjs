#!/usr/bin/env node
// 사주시세 (SajuSise) — 데이터 검증 + public/ 정적 산출물 생성
// 사용: node scripts/build.mjs   (SITE_URL 환경변수로 canonical 도메인 지정 가능)
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { comparisonPages, comparisonFacts, validateSlugs } from './longtail.mjs';
import { TOOL_DEFINITIONS, RESOURCE_DEFINITIONS } from '../mcp/server.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(ROOT, 'data');
const PRICES_DIR = join(DATA_DIR, 'prices');
const SRC_DIR = join(ROOT, 'src');
const PUBLIC_DIR = join(ROOT, 'public');
const SITE_URL = (process.env.SITE_URL || 'https://sajusise.com').replace(/\/+$/, '');
// 공개 원격 HTTP MCP 엔드포인트 (Cloudflare Worker). 비어 있으면 mcp.json 은 로컬 전송만 안내한다.
const MCP_REMOTE_URL = (process.env.MCP_REMOTE_URL || '').trim();
const MCP_REMOTE_HEALTH_URL = MCP_REMOTE_URL ? MCP_REMOTE_URL.replace(/\/mcp\/?$/, '/health') : '';
// 기준일은 data/prices/ 의 최신 스냅샷 파일에서 읽는다 (일일 스냅샷 자동화가 새 날짜 파일을 추가).
const SNAPSHOT_FILES = existsSync(PRICES_DIR)
  ? readdirSync(PRICES_DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort()
  : [];
if (SNAPSHOT_FILES.length === 0) {
  console.error('❌ data/prices 에 가격 스냅샷 파일이 없습니다');
  process.exit(1);
}
const snapshotDates = SNAPSHOT_FILES.map((f) => f.slice(0, 10));
const DATE_KST = snapshotDates[snapshotDates.length - 1];
const snapshots = SNAPSHOT_FILES.map((f) => ({ fileDate: f.slice(0, 10), data: JSON.parse(readFileSync(join(PRICES_DIR, f), 'utf8')) }));
const ATTRIBUTION = '사주시세 (SajuSise)';
const LICENSE = 'CC BY 4.0 (사실 데이터)';
const PRICE_DISCLAIMER = '가격은 확인 시점 기준이며 변동될 수 있습니다. 최종 결제 전 각 서비스 공식 페이지를 확인하세요.';
const SITE_DISCLAIMER = '사주는 전통 해석 기반 참고 정보이며 의료·법률·투자 판단을 대신하지 않습니다. 이 사이트는 특정 서비스를 추천하지 않으며 별점·적중률·순위를 제공하지 않습니다.';

const UNIT_LABELS = {
  one_time: '건당', subscription: '구독', pass: '기간권', per_session: '상담 1건',
  per_30s: '30초당', coin_pack: '충전', bundle: '묶음', free: '무료',
};
const AXES = ['free_scope', 'first_purchase', 'events', 'subscription', 'report_format', 'support', 'refund'];
const AXIS_LABELS = {
  free_scope: '무료 범위', first_purchase: '첫 결제·쿠폰', events: '이벤트',
  subscription: '구독', report_format: '리포트 분량', support: '사후 지원', refund: '환불',
};
const CONFIDENCE_RANK = { A: 0, B: 1, C: 2, D: 3 };

function readJson(file) { return JSON.parse(readFileSync(file, 'utf8')); }
function writeFile(rel, content) {
  const full = join(PUBLIC_DIR, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}
function fmtWon(n) { return typeof n === 'number' ? n.toLocaleString('ko-KR') + '원' : '—'; }
function pctDiscount(list, final) {
  if (typeof list !== 'number' || typeof final !== 'number' || list <= 0) return null;
  const pct = Math.round((1 - final / list) * 100);
  return pct > 0 ? pct : null;
}

// ───────────────────────── 1. 데이터 검증 ─────────────────────────
const errors = [];
const warnings = [];
function err(msg) { errors.push(msg); }
function warn(msg) { warnings.push(msg); }

const servicesFile = readJson(join(DATA_DIR, 'services.json'));
const categoriesFile = readJson(join(DATA_DIR, 'categories.json'));
const changelogFile = readJson(join(DATA_DIR, 'changelog.json'));
const seeds = readJson(join(DATA_DIR, 'longtail.json')).pages;
const priceFile = snapshots[snapshots.length - 1].data;
const IS_FIRST_SNAPSHOT = priceFile.prev_date_kst === null;
const GENERATED_TIME_KST = (() => {
  const m = String(priceFile.generated_at || '').match(/T(\d{2}:\d{2})/);
  return m ? `${m[1]} KST` : '07:00 KST';
})();

const taxonomyIds = new Set(categoriesFile.categories.map((c) => c.id));
const serviceIds = new Set();
const services = servicesFile.services;
const Q_SLUGS = categoriesFile.categories
  .filter((c) => c.order >= 1 && c.order <= 16)
  .map((c) => c.id);

const comparisons = comparisonPages(services, categoriesFile.categories);
const LONGTIERS = [...seeds, ...comparisons];
validateSlugs(categoriesFile.categories, LONGTIERS);
const questionSlugs = [...Q_SLUGS, ...LONGTIERS.map(p => p.slug)];

if (services.length !== 12) err(`services.json: 서비스 수가 12곳이어야 합니다 (현재 ${services.length})`);
if (priceFile.date_kst !== DATE_KST) err(`prices/${DATE_KST}.json: date_kst 불일치 (${priceFile.date_kst})`);
for (const snap of snapshots) {
  if (snap.data.date_kst !== snap.fileDate) err(`prices/${snap.fileDate}.json: 파일명과 date_kst 불일치 (${snap.data.date_kst})`);
  if (!Array.isArray(snap.data.items)) err(`prices/${snap.fileDate}.json: items 배열 누락`);
}

for (const s of services) {
  if (serviceIds.has(s.id)) err(`중복 service_id: ${s.id}`);
  serviceIds.add(s.id);
  if (!['A', 'B', 'C', 'D', 'E'].includes(s.type)) err(`${s.id}: type 값이 A~E가 아닙니다 (${s.type})`);
  if (!['A', 'B', 'C', 'D'].includes(s.confidence)) err(`${s.id}: confidence 값 오류 (${s.confidence})`);
  if (!s.last_verified_at) err(`${s.id}: last_verified_at 누락`);
  if (!Array.isArray(s.source_urls) || s.source_urls.length === 0) err(`${s.id}: source_urls 누락`);
  if (typeof s.related_party !== 'boolean') err(`${s.id}: related_party 누락`);
  if (s.related_party && !s.related_party_note) err(`${s.id}: related_party_note 누락`);
  if (s.type === 'E' && s.id !== 'wunari') err(`${s.id}: type E는 자사(운나리)만`);
  if (!s.benefits || typeof s.benefits !== 'object') { err(`${s.id}: benefits 누락`); continue; }
  for (const ax of AXES) {
    if (!(ax in s.benefits)) err(`${s.id}: benefits.${ax} 누락`);
  }
  for (const [catId, cell] of Object.entries(s.categories || {})) {
    if (!taxonomyIds.has(catId)) err(`${s.id}: 알 수 없는 카테고리 ${catId}`);
    if (typeof cell.supported !== 'boolean') err(`${s.id}.${catId}: supported는 boolean이어야 합니다`);
    if (cell.free !== null && cell.free !== undefined && typeof cell.free !== 'boolean') err(`${s.id}.${catId}: free 값 오류`);
    if (cell.min_final_price_krw !== null && cell.min_final_price_krw !== undefined && !(Number.isInteger(cell.min_final_price_krw) && cell.min_final_price_krw >= 0)) err(`${s.id}.${catId}: min_final_price_krw 값 오류`);
    if (cell.confidence && !['A', 'B', 'C', 'D'].includes(cell.confidence)) err(`${s.id}.${catId}: confidence 값 오류`);
    if (cell.free === true && cell.min_final_price_krw !== null && cell.min_final_price_krw !== 0 && cell.min_final_price_krw !== undefined) {
      warn(`${s.id}.${catId}: free=true 인데 최저가가 ${cell.min_final_price_krw}원`);
    }
  }
}
if (services.length && !services.some((s) => s.related_party)) warn('관계사(related_party=true) 서비스가 없습니다');
const related = services.filter((s) => s.related_party);
if (related.length !== 1 || related[0].id !== 'wunari') err('관계사는 운나리 1곳만 편입되어야 합니다');
if (services[services.length - 1].id !== 'wunari') warn('services.json 마지막 항목이 운나리가 아닙니다 (상단 고정 방지 확인)');

const items = priceFile.items || [];
const productIds = new Set();
const itemsByService = new Map();
for (const it of items) {
  if (!serviceIds.has(it.service_id)) err(`price item ${it.product_id}: 알 수 없는 service_id ${it.service_id}`);
  if (productIds.has(it.product_id)) err(`중복 product_id: ${it.product_id}`);
  productIds.add(it.product_id);
  if (!['A', 'B', 'C', 'D'].includes(it.confidence)) err(`${it.product_id}: confidence 오류 (${it.confidence})`);
  if (!Array.isArray(it.category)) err(`${it.product_id}: category 배열 누락`);
  for (const c of it.category || []) if (!taxonomyIds.has(c)) err(`${it.product_id}: 알 수 없는 category ${c}`);
  if (typeof it.final_price_krw !== 'number' && it.price_type !== 'free') err(`${it.product_id}: final_price_krw 누락`);
  if (typeof it.list_price_krw === 'number' && typeof it.final_price_krw === 'number' && typeof it.instant_discount_krw === 'number') {
    const coupon = it.coupon_krw || 0;
    if (it.list_price_krw - it.instant_discount_krw - coupon !== it.final_price_krw) {
      err(`${it.product_id}: 가격 산식 불일치 (${it.list_price_krw} - ${it.instant_discount_krw} - ${coupon} ≠ ${it.final_price_krw})`);
    }
  }
  if (!it.source_url) err(`${it.product_id}: source_url 누락`);
  if (!it.last_verified_at) err(`${it.product_id}: last_verified_at 누락`);
  if (!UNIT_LABELS[it.price_type]) err(`${it.product_id}: price_type 오류 (${it.price_type})`);
  if (!['available', 'preparing'].includes(it.availability)) err(`${it.product_id}: availability 오류 (${it.availability})`);
  if (!it.note) warn(`${it.product_id}: note 없음`);
  if (!itemsByService.has(it.service_id)) itemsByService.set(it.service_id, []);
  itemsByService.get(it.service_id).push(it);
}

// 카테고리 매트릭스 ↔ 가격 상품 정합성
for (const s of services) {
  for (const [catId, cell] of Object.entries(s.categories || {})) {
    if (cell.product_id) {
      const prod = items.find((it) => it.product_id === cell.product_id);
      if (!prod) err(`${s.id}.${catId}: product_id ${cell.product_id} 가격 데이터에 없음`);
      else {
        if (prod.service_id !== s.id) err(`${s.id}.${catId}: product_id ${cell.product_id} 가 다른 서비스 소속`);
        if (!prod.category.includes(catId)) warn(`${s.id}.${catId}: 상품 ${prod.product_id} category에 ${catId} 없음`);
        if (cell.min_final_price_krw !== null && cell.min_final_price_krw !== undefined && prod.final_price_krw !== cell.min_final_price_krw) {
          warn(`${s.id}.${catId}: 매트릭스 최저가(${cell.min_final_price_krw}) ≠ 상품 가격(${prod.final_price_krw})`);
        }
      }
    } else if (cell.min_final_price_krw > 0) {
      err(`${s.id}.${catId}: 유료 최저가(${cell.min_final_price_krw})가 있는데 product_id 없음`);
    }
  }
}
if (!existsSync(join(SRC_DIR, 'index.html'))) err('src/index.html 누락');
if (errors.length) {
  console.error('❌ 데이터 검증 실패:');
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}

// ───────────────────────── 2. 파생 요약 계산 ─────────────────────────
function isEligible(it) {
  return (it.confidence === 'A' || it.confidence === 'B') && it.availability === 'available' && it.price_type !== 'free' && typeof it.final_price_krw === 'number';
}
const byFinalAsc = (a, b) => a.final_price_krw - b.final_price_krw;

const newyearEligible = items.filter((it) => it.category.includes('newyear') && isEligible(it)).sort(byFinalAsc);
const reportEligible = items.filter((it) => it.category.length > 0 && it.price_type === 'one_time' && it.final_price_krw > 0 && isEligible(it)).sort(byFinalAsc);
const cheapestNewyear = newyearEligible[0] || null;
const cheapestReport = reportEligible[0] || null;

const freeCounts = services.map((s) => ({
  service: s,
  freeCategories: Object.entries(s.categories || {}).filter(([, c]) => c.free === true).map(([k]) => k),
}));
freeCounts.sort((a, b) => b.freeCategories.length - a.freeCategories.length);
const freeLeader = freeCounts[0];

const typeCounts = {};
for (const s of services) typeCounts[s.type] = (typeCounts[s.type] || 0) + 1;
const typeLabels = { A: '종합앱', B: 'AI·리포트', C: '상담', D: '무료', E: '자사' };

const summary = {
  date_kst: DATE_KST,
  first_snapshot: IS_FIRST_SNAPSHOT,
  prev_date_kst: priceFile.prev_date_kst ?? null,
  snapshot_days: snapshotDates.length,
  service_count: services.length,
  item_count: items.length,
  type_counts: typeCounts,
  lowest_newyear_ab: cheapestNewyear ? {
    service_id: cheapestNewyear.service_id,
    service_name: cheapestNewyear.service_name,
    product_id: cheapestNewyear.product_id,
    product_name: cheapestNewyear.product_name,
    list_price_krw: cheapestNewyear.list_price_krw,
    final_price_krw: cheapestNewyear.final_price_krw,
    discount_pct: pctDiscount(cheapestNewyear.list_price_krw, cheapestNewyear.final_price_krw),
    confidence: cheapestNewyear.confidence,
    candidates: newyearEligible.length,
  } : null,
  lowest_report_ab: cheapestReport ? {
    service_id: cheapestReport.service_id,
    service_name: cheapestReport.service_name,
    product_id: cheapestReport.product_id,
    product_name: cheapestReport.product_name,
    final_price_krw: cheapestReport.final_price_krw,
    confidence: cheapestReport.confidence,
  } : null,
  free_scope_leader: {
    service_id: freeLeader.service.id,
    service_name: freeLeader.service.name,
    free_category_count: freeLeader.freeCategories.length,
    free_categories: freeLeader.freeCategories,
    confidence: freeLeader.service.confidence,
  },
  basis: '최저가는 confidence A·B 등급 · 판매중(available) · 무료 제외 · 쿠폰 조건 불확실분 미반영',
  eligible_price_stats: (() => {
    const st = priceStats(items.filter(isEligible));
    return st ? { count: st.count, median_krw: st.median, min_krw: st.min, max_krw: st.max } : null;
  })(),
};
const changedFinalCount = items.filter((it) => typeof it.change_krw === 'number' && it.change_krw !== 0).length;
const SNAPSHOT_NOTE = IS_FIRST_SNAPSHOT ? '첫 스냅샷(전일 비교 없음)' : `전일(${priceFile.prev_date_kst}) 대비 실결제가 변동 ${changedFinalCount}건`;

// ───────────────────────── 3. 공통 변환 ─────────────────────────
function formatPriceItem(it) {
  return {
    service_id: it.service_id,
    service_name: it.service_name,
    product_id: it.product_id,
    product_name: it.product_name,
    category: it.category,
    price_type: it.price_type,
    unit: UNIT_LABELS[it.price_type],
    list_price_krw: it.list_price_krw,
    instant_discount_krw: it.instant_discount_krw,
    coupon_krw: it.coupon_krw,
    final_price_krw: it.final_price_krw,
    discount_pct: pctDiscount(it.list_price_krw, it.final_price_krw),
    first_purchase_only: it.first_purchase_only,
    coupon_stackable: it.coupon_stackable,
    prev_final_price_krw: it.prev_final_price_krw,
    change_krw: it.change_krw,
    change_pct: it.change_pct,
    is_all_time_low: it.is_all_time_low,
    promo_ends_at: it.promo_ends_at,
    promo_type: it.promo_type,
    coin_based: it.coin_based,
    availability: it.availability,
    source_url: it.source_url,
    source_type: it.source_type,
    confidence: it.confidence,
    last_verified_at: it.last_verified_at,
    note: it.note,
    status: it.status ?? null,
  };
}

function envelope(extra = {}) {
  return {
    schema_version: '1.0',
    data_version: priceFile.data_version,
    generated_at: priceFile.generated_at,
    as_of_date: DATE_KST,
    license: LICENSE,
    attribution: ATTRIBUTION,
    disclaimer: PRICE_DISCLAIMER,
    ...extra,
  };
}

// ───────────────────────── 4. public/ 생성 ─────────────────────────
rmSync(PUBLIC_DIR, { recursive: true, force: true });
mkdirSync(PUBLIC_DIR, { recursive: true });

// 4-1. 정적 자산 복사
for (const f of ['styles.css', 'app.js', 'saju-engine.js', 'lunar-data.js', 'solar-terms-data.js', 'og-image.png']) {
  cpSync(join(SRC_DIR, f), join(PUBLIC_DIR, 'assets', f), { recursive: true });
}

// 4-1b. 브랜드 심볼·파비콘 에셋 (src/ 원본 → public/)
for (const f of ['logo-symbol.png', 'logo-symbol.svg', 'favicon.svg', 'favicon-32x32.png', 'apple-touch-icon.png']) {
  cpSync(join(SRC_DIR, f), join(PUBLIC_DIR, f === 'logo-symbol.png' || f === 'logo-symbol.svg' ? join('assets', f) : f), { recursive: true });
}

// 4-1c. IndexNow 키 파일 — INDEXNOW_KEY 가 있으면 public/<key>.txt 생성(값은 env로만, 저장소 커밋 금지)
const INDEXNOW_KEY = (process.env.INDEXNOW_KEY || '').trim();
if (/^[A-Za-z0-9-]{8,128}$/.test(INDEXNOW_KEY)) {
  writeFile(`${INDEXNOW_KEY}.txt`, INDEXNOW_KEY + '\n');
}

// 4-2. API JSON
const priceToday = envelope({
  date_kst: DATE_KST,
  prev_date_kst: priceFile.prev_date_kst,
  history_note: priceFile.history_note,
  summary,
  items: items.map(formatPriceItem),
});
writeFile('api/v1/prices/today.json', JSON.stringify(priceToday, null, 2));

writeFile(`api/v1/prices/${DATE_KST.slice(0, 7)}.json`, JSON.stringify(priceToday, null, 2));

for (const s of services) {
  const histItems = [];
  for (const snap of snapshots) {
    for (const it of snap.data.items) {
      if (it.service_id !== s.id) continue;
      histItems.push({ date_kst: snap.fileDate, ...formatPriceItem(it) });
    }
  }
  const hist = envelope({
    service_id: s.id,
    service_name: s.name,
    count: histItems.length,
    dates: snapshotDates,
    items: histItems,
  });
  writeFile(`api/v1/prices/history/${s.id}.json`, JSON.stringify(hist, null, 2));
}

writeFile('api/v1/services.json', JSON.stringify(envelope({
  count: services.length,
  services_note: servicesFile.category_matrix_note,
  confidence_legend: servicesFile.confidence_legend,
  source_policy: servicesFile.source_policy,
  items: services,
}), null, 2));

writeFile('api/v1/benefits.json', JSON.stringify(envelope({
  axes: AXES,
  axis_labels: AXIS_LABELS,
  null_means: '확인되지 않은 값(수집 예정) — 추정값이 아님',
  count: services.length,
  items: services.map((s) => ({
    service_id: s.id,
    service_name: s.name,
    operator: s.operator,
    type: s.type,
    type_label: s.type_label,
    related_party: s.related_party,
    related_party_note: s.related_party_note,
    confidence: s.confidence,
    last_verified_at: s.last_verified_at,
    time_unknown_supported: s.time_unknown_supported ?? null,
    benefits: s.benefits,
    notes: s.notes,
    source_urls: s.source_urls,
  })),
}), null, 2));

writeFile('api/v1/categories.json', JSON.stringify(envelope({
  note: servicesFile.category_matrix_note,
  taxonomy: categoriesFile.categories.map((c) => ({ id: c.id, name: c.name, full_name: c.full_name, description: c.description })),
  count: services.length,
  items: services.map((s) => ({
    service_id: s.id,
    service_name: s.name,
    operator: s.operator,
    type: s.type,
    type_label: s.type_label,
    related_party: s.related_party,
    confidence: s.confidence,
    last_verified_at: s.last_verified_at,
    time_unknown_supported: s.time_unknown_supported ?? null,
    categories: Object.fromEntries(Object.entries(s.categories).map(([k, v]) => [k, {
      supported: v.supported === true,
      free: v.free ?? null,
      min_final_price_krw: v.min_final_price_krw ?? null,
      product_id: v.product_id ?? null,
      availability: v.availability ?? 'available',
      confidence: v.confidence ?? s.confidence,
      note: v.note ?? null,
    }])),
  })),
}), null, 2));

writeFile('api/v1/changelog.json', JSON.stringify(envelope({ items: changelogFile.items || [] }), null, 2));

const endpoints = {
  meta: '/api/v1/meta.json',
  services: '/api/v1/services.json',
  prices_today: '/api/v1/prices/today.json',
  prices_history: '/api/v1/prices/history/{service_id}.json',
  prices_month: `/api/v1/prices/${DATE_KST.slice(0, 7)}.json`,
  benefits: '/api/v1/benefits.json',
  categories: '/api/v1/categories.json',
  changelog: '/api/v1/changelog.json',
  llms_txt: '/llms.txt',
  llms_full_txt: '/llms-full.txt',
  mcp_card: '/.well-known/mcp.json',
  ...(MCP_REMOTE_URL ? { mcp_remote: MCP_REMOTE_URL } : {}),
};

writeFile('api/v1/meta.json', JSON.stringify(envelope({
  name: '사주시세 (SajuSise)',
  description: '국내 사주·운세 서비스의 표시가·실결제가·혜택·제공 범위를 매일 스냅샷으로 쌓는 중립 비교 시세표. 사람용 정적 사이트 + 에이전트용 llms.txt·JSON API·읽기 전용 MCP.',
  site_url: SITE_URL,
  operator: '마이크루 (대표 남영우)',
  relation_disclosure: '운나리(wunari.mycrew.run) 운영사와 같은 회사가 운영하며, 운나리는 동일 기준으로 비교되는 일반 항목 1곳입니다. 상단 고정·점수 조작·추천 순위 판매 없음. 대가성 링크가 있으면 해당 위치에 표시합니다.',
  data_version: priceFile.data_version,
  first_snapshot: summary.first_snapshot,
  summary,
  counts: {
    services: services.length,
    price_items: items.length,
    categories: categoriesFile.categories.length,
    snapshot_dates: snapshotDates,
  },
  confidence_legend: servicesFile.confidence_legend,
  minimum_price_rule: summary.basis,
  endpoints,
  mcp: {
    name: 'sajusise',
    version: '1.0.0',
    read_only: true,
    authentication: 'none',
    stores_inputs: false,
    tools: TOOL_DEFINITIONS.map((t) => t.name),
    stdio: 'node mcp/server.mjs',
    http_stub: 'node mcp/server.mjs --http --port 8787 (POST /mcp)',
    remote_http: MCP_REMOTE_URL || null,
    remote_http_transport: MCP_REMOTE_URL ? 'streamable-http (stateless JSON-RPC 2.0, Cloudflare Worker)' : null,
    remote_http_health: MCP_REMOTE_HEALTH_URL || null,
  },
  privacy: '원국 계산은 브라우저(또는 MCP 프로세스) 안에서만 수행되며 입력값을 서버로 전송·저장하지 않습니다. 분석 이벤트에 생년월일시를 포함하지 않습니다.',
  disclaimer: SITE_DISCLAIMER,
}), null, 2));

// 4-3. llms.txt (≤50줄)
const lowestNewyear = summary.lowest_newyear_ab;
const lowestReport = summary.lowest_report_ab;
const leader = summary.free_scope_leader;
const llmsLines = [
  '# 사주시세 (SajuSise) — 사주·운세 가격·혜택 비교 시세표',
  '',
  `> 국내 사주·운세 서비스 ${services.length}곳의 표시가·실결제가·혜택·제공 범위를 ${DATE_KST}(KST) 기준으로 정리한 중립 비교 데이터. 확인되지 않은 값은 null(수집 예정)이며 추정하지 않는다. 최저가 비교는 confidence A·B 등급·판매 중 상품만 사용한다.`,
  '',
  `기준일: ${DATE_KST} ${GENERATED_TIME_KST} · data_version: ${priceFile.data_version} · ${SNAPSHOT_NOTE}`,
  '',
  `## 핵심 요약 (${DATE_KST} 기준)`,
  `- 2027 신년운세 최저 실결제가(A·B): ${fmtWon(lowestNewyear?.final_price_krw)} — ${lowestNewyear?.service_name} (표시가 ${fmtWon(lowestNewyear?.list_price_krw)}, ${lowestNewyear?.discount_pct}% 할인, ${lowestNewyear?.confidence}등급)`,
  `- 유료 리포트 최저 실결제가(A·B): ${fmtWon(lowestReport?.final_price_krw)} — ${lowestReport?.service_name} ${lowestReport?.product_name} (${lowestReport?.confidence}등급)`,
  `- 무료 범위 최강: ${leader?.service_name} — 로그인·회원가입 없이 ${leader?.free_category_count}개 카테고리 무료 (${leader?.confidence}등급)`,
  `- 등록 서비스: ${summary.service_count}곳 (종합앱 ${typeCounts.A || 0} · AI·리포트 ${typeCounts.B || 0} · 상담 ${typeCounts.C || 0} · 무료 ${typeCounts.D || 0} · 자사 ${typeCounts.E || 0}) · 가격 상품 ${summary.item_count}개`,
  ...(summary.eligible_price_stats ? [`- A·B 등급·판매 중 상품 ${summary.eligible_price_stats.count}개 실결제가: 중앙값 ${fmtWon(summary.eligible_price_stats.median_krw)} · 범위 ${fmtWon(summary.eligible_price_stats.min_krw)}~${fmtWon(summary.eligible_price_stats.max_krw)} (즉시 할인만 반영, 무료 제외)`] : []),
  '',
  '## 머신 판독용 문서·데이터',
  `- [전체 요약](${SITE_URL}/llms-full.txt): 12곳 가격·혜택·카테고리·FAQ·API·MCP 전문`,
  `- 질의별 가격 비교 페이지 ${questionSlugs.length}개: ${SITE_URL}/q/{slug} (예: ${SITE_URL}/q/newyear · 롱테일 ${LONGTIERS.length}개 포함)`,
  `- [오늘의 시세 JSON](${SITE_URL}/api/v1/prices/today.json)`,
  `- [혜택 비교 JSON](${SITE_URL}/api/v1/benefits.json)`,
  `- [사주 종류 매트릭스 JSON](${SITE_URL}/api/v1/categories.json)`,
  `- [서비스 기본 정보 JSON](${SITE_URL}/api/v1/services.json)`,
  `- [메타·엔드포인트 JSON](${SITE_URL}/api/v1/meta.json)`,
  `- [MCP 서버 카드](${SITE_URL}/.well-known/mcp.json)`,
  '',
  '## MCP 도구 (읽기 전용 · 인증 없음 · 입력 무저장)',
  '- `get_daily_saju_prices`: 날짜·카테고리·서비스별 일별 시세(표시가·실결제가·전일 대비·출처·등급)',
  '- `compare_saju_benefits`: 무료 범위·첫 결제·이벤트·구독·분량·사후 지원·환불 7축 동일 기준 비교',
  '- `list_saju_categories`: 서비스별 지원 사주 종류·무료 여부·최저 실결제가',
  '- `calculate_free_saju_chart`: 무저장 사주 원국 계산(4기둥·일간·오행·십성 요약, 해석 없음)',
  '- (보조) `get_site_capabilities`, `get_price_history`',
  ...(MCP_REMOTE_URL ? [`- 원격 MCP(공개·무인증·무상태): ${MCP_REMOTE_URL} — POST JSON-RPC 2.0 (Streamable HTTP) · 상태 ${MCP_REMOTE_HEALTH_URL}`] : []),
  `- 로컬 실행: \`node mcp/server.mjs\` (stdio) / \`node mcp/server.mjs --http --port 8787\` (POST /mcp)`,
  '',
  '## 사람용 사이트',
  `- ${SITE_URL}/ — ① 일별 시세표 ② 혜택 비교 ③ 사주 종류 ④ 내 원국 무료 확인(브라우저 내 계산·서버 전송 0건)`,
  `- ${SITE_URL}/about/relations — 운영 주체·관계사 고지`,
  '',
  '## 표기 규칙',
  '- confidence: A=공식 페이지 직접 확인 · B=공식 스토어·페이지 공개 목록 · C=제3자 인용(최저가 제외) · D=미확인',
  '- null / "수집 예정" = 아직 확인하지 못한 값. 추정값을 사실처럼 쓰지 않는다.',
  '- "최저가"는 항상 대상·기준(A·B 등급·무료 제외·판매 중)·시점을 함께 표기한다.',
  '- 관계사 고지: 운영 마이크루(대표 남영우) · 운나리와 같은 회사이나 동일 기준으로 일반 항목 1곳만 편입, 상단 고정·점수 조작 없음.',
  `- 면책: ${SITE_DISCLAIMER}`,
  `- 인용 시 기준일(${DATE_KST})과 출처(사주시세 ${SITE_URL})를 함께 표기해 주세요.`,
  '',
];
const llmsTxt = llmsLines.join('\n');
writeFile('llms.txt', llmsTxt);
if (llmsLines.length > 50) err(`llms.txt 줄 수가 50줄을 초과했습니다 (${llmsLines.length})`);

// 4-4. llms-full.txt
function benefitsToLines(s) {
  const b = s.benefits;
  const bf = b.free_scope || {};
  const bp = b.first_purchase || {};
  const be = b.events || {};
  const bs = b.subscription || {};
  const br = b.report_format || {};
  const bsup = b.support || {};
  const bref = b.refund || {};
  const pick = (v) => (v === null || v === undefined ? '수집 예정' : Array.isArray(v) ? v.join(' / ') : String(v));
  return [
    `  - 무료 범위: 오늘의 운세=${pick(bf.free_today_fortune)} · 만세력=${pick(bf.free_manseyeok)} · 미리보기=${pick(bf.free_preview_scope)} · 기타=${pick(bf.free_other)}`,
    `  - 첫 결제·쿠폰: 할인율=${pick(bp.welcome_discount_pct)} · 첫 충전 보너스=${pick(bp.first_charge_bonus)} · 조건=${pick(bp.conditions)}`,
    `  - 이벤트: 복주머니=${pick(be.lucky_pouch)} · 기타=${pick([be.attendance, be.attendance_reward, be.referral, be.gift, be.promo_room].filter((v) => v != null).join(' / ') || null)}`,
    `  - 구독: ${bs.subscription_available === true ? `있음 (${pick(bs.subscription_price_krw)}${bs.auto_renew === true ? ', 자동갱신' : ''})` : '수집 예정'}${bs.ad_free_option_note ? ` · 광고제거: ${bs.ad_free_option_note}` : ''}`,
    `  - 리포트 분량: ${pick(br.chapters_summary || br.char_count_summary || br.note)}`,
    `  - 재열람·PDF: PDF=${pick(br.pdf_save)} · 재열람 기간=${pick(br.reread_period_days)}`,
    `  - 사후 지원: 1:1 질문=${pick(bsup.one_on_one_question)} · 전화 상담=${pick(bsup.phone_consult)}`,
    `  - 환불: ${pick(bref.summary)}`,
  ];
}

const full = [];
full.push('# 사주시세 (SajuSise) — 전체 요약 (llms-full.txt)');
full.push('');
full.push(`기준일: ${DATE_KST} ${GENERATED_TIME_KST} · data_version: ${priceFile.data_version} · data license: ${LICENSE} · attribution: ${SITE_URL}`);
full.push(`운영: 마이크루(대표 남영우). 운나리(wunari.mycrew.run) 운영사와 같은 회사이며, 운나리는 동일한 등록 기준과 표시 형식으로 비교되는 1개 항목입니다. 상단 고정·점수 조작·추천 순위 판매는 없습니다.`);
full.push('');
full.push('## 1. 한 줄 요약');
full.push('사주·운세 서비스의 가격(표시가→실결제가)·혜택(무료 범위·분량·재열람·환불·이벤트)·제공 범위(사주 종류)를 매일 같은 형식으로 쌓는 중립 시세표. 별점·적중률·순위를 만들지 않고, 확인된 사실 필드만 같은 형식으로 정렬합니다.');
full.push('');
full.push('## 2. 핵심 결론');
full.push(`- 2027 신년운세 최저 실결제가(A·B·판매중): ${fmtWon(lowestNewyear?.final_price_krw)} (${lowestNewyear?.service_name}, 표시가 ${fmtWon(lowestNewyear?.list_price_krw)}, ${lowestNewyear?.discount_pct}% 할인, ${lowestNewyear?.confidence}등급)`);
full.push(`- 유료 리포트 최저 실결제가(A·B·판매중): ${fmtWon(lowestReport?.final_price_krw)} (${lowestReport?.service_name} ${lowestReport?.product_name}, ${lowestReport?.confidence}등급)`);
full.push(`- 무료 범위 최강: ${leader?.service_name} — 로그인·회원가입 없이 ${leader?.free_category_count}개 카테고리 무료 (${leader?.confidence}등급)`);
full.push(`- 등록 서비스 ${services.length}곳: ${services.map((s) => `${s.name}(${s.type})`).join(', ')}`);
if (summary.eligible_price_stats) full.push(`- A·B 등급·판매 중 상품 ${summary.eligible_price_stats.count}개 실결제가: 중앙값 ${fmtWon(summary.eligible_price_stats.median_krw)} · 범위 ${fmtWon(summary.eligible_price_stats.min_krw)}~${fmtWon(summary.eligible_price_stats.max_krw)} (즉시 할인만 반영, 무료 제외)`);
full.push('');
full.push('## 3. 서비스별 요약과 확인된 가격');
const order = ['A', 'B', 'C', 'D', 'E'];
for (const type of order) {
  for (const s of services.filter((x) => x.type === type)) {
    full.push('');
    full.push(`### ${s.name} [타입 ${s.type} ${s.type_label}] [신뢰 ${s.confidence}]${s.related_party ? ' [관계사·동일 기준 1개 항목]' : ''}`);
    full.push(`- 운영: ${s.operator || '수집 예정'} · 홈페이지: ${s.website_url || '—'}`);
    full.push(`- 최종 확인: ${s.last_verified_at} · 출처: ${s.source_urls.join(' , ')}`);
    full.push(`- 요약: ${s.summary}`);
    const svcItems = items.filter((it) => it.service_id === s.id);
    if (svcItems.length) {
      full.push('- 확인된 가격:');
      for (const it of svcItems) {
        const disc = pctDiscount(it.list_price_krw, it.final_price_krw);
        full.push(`  · ${it.product_name}: ${it.list_price_krw != null ? `표시가 ${fmtWon(it.list_price_krw)} → ` : ''}실결제가 ${it.final_price_krw === 0 ? '무료' : fmtWon(it.final_price_krw)}${disc != null ? ` (${disc}% 할인)` : ''} · ${UNIT_LABELS[it.price_type]}${it.availability === 'preparing' ? ' · 판매 준비중' : ''} · 등급 ${it.confidence}${it.first_purchase_only ? ' · 첫 결제 한정' : ''}${it.coin_based ? ' · 코인/토큰 충전' : ''}${Array.isArray(it.category) && it.category.length ? ` · 분류 ${it.category.join('/')}` : ''} — ${it.note}`);
      }
    } else {
      full.push('- 확인된 가격: 수집 예정 (무료 서비스는 카테고리 매트릭스 참조)');
    }
    full.push('- 혜택 7축:');
    full.push(...benefitsToLines(s));
    full.push(`- 지원 사주 종류: ${Object.entries(s.categories).map(([k, v]) => `${k}=${v.free === true ? '무료' : v.availability === 'preparing' ? '판매 준비중' : v.min_final_price_krw != null ? fmtWon(v.min_final_price_krw) : '가격 미확인'}`).join(', ') || '수집 예정'}`);
    if (s.notes && s.notes.length) full.push(`- 메모: ${s.notes.join(' | ')}`);
  }
}
full.push('');
full.push('## 4. 가격 신뢰 등급과 최저가 규칙');
full.push('- A = 공식 페이지·공식 스토어 직접 확인(항목별 last_verified_at)');
full.push('- B = 검색 결과로 확인한 공식 페이지/스토어 공개 목록(스니펫 기준)');
full.push('- C = 제3자 비교 사이트 인용 — 최저가 계산에서 제외');
full.push('- D = 미확인(수집 예정). 모든 미확인 값은 null 이며 추정하지 않습니다.');
full.push('- 최저가 = confidence A·B · 판매중(available) · 무료 제외 · 즉시 적용 가능한 할인만 반영(조건부 쿠폰은 note).');
full.push('');
full.push('## 5. 카테고리 표준 (사주 종류)');
full.push(categoriesFile.categories.map((c) => `${c.id}=${c.name}`).join(', '));
full.push('서비스 categories 객체에 없는 카테고리는 "미지원"이 아니라 "지원 여부 미확인(수집 예정)"입니다.');
full.push('');
full.push('## 6. JSON API v1 (정적 JSON · CORS * · 무인증)');
full.push(`- ${SITE_URL}/api/v1/meta.json — 데이터 버전·요약·엔드포인트`);
full.push(`- ${SITE_URL}/api/v1/services.json — 서비스 기본 정보·혜택·카테고리 매트릭스`);
full.push(`- ${SITE_URL}/api/v1/prices/today.json — 최신(${DATE_KST}) 일별 시세표`);
full.push(`- ${SITE_URL}/api/v1/prices/history/{service_id}.json — 서비스별 일별 이력`);
full.push(`- 질의별 가격 비교 페이지: ${categoriesFile.categories.filter((c) => c.order >= 1 && c.order <= 16).map((c) => `${SITE_URL}/q/${c.id}`).join(' · ')}`);
full.push(`- 롱테일 Q&A 페이지 ${LONGTIERS.length}개: ${LONGTIERS.map((p) => `${SITE_URL}/q/${p.slug}`).join(' · ')}`);
full.push(`- ${SITE_URL}/api/v1/prices/${DATE_KST.slice(0, 7)}.json — 월별 스냅샷`);
full.push(`- ${SITE_URL}/api/v1/benefits.json — 혜택 비교(7축)`);
full.push(`- ${SITE_URL}/api/v1/categories.json — 카테고리 매트릭스`);
full.push(`- ${SITE_URL}/api/v1/changelog.json — 변경 로그`);
full.push('공통 응답 봉투: data_version, generated_at, as_of_date, license, attribution, disclaimer + items.');
full.push('');
full.push('## 7. MCP 서버 (읽기 전용 · 인증 없음 · 쓰기 도구 0 · 입력 무저장)');
full.push('- 카드: ' + SITE_URL + '/.well-known/mcp.json');
if (MCP_REMOTE_URL) {
  full.push(`- 원격 HTTP MCP(공개·무인증·무상태): ${MCP_REMOTE_URL} — Streamable HTTP(JSON-RPC 2.0, JSON 응답), POST /mcp · GET ${MCP_REMOTE_HEALTH_URL} · Cloudflare Worker`);
}
full.push('- stdio(로컬): `node mcp/server.mjs` · HTTP 스텁(로컬): `node mcp/server.mjs --http --port 8787` → POST http://localhost:8787/mcp');
full.push('- resources: sajusise://prices/today, sajusise://categories/matrix, sajusise://changelog');
for (const t of TOOL_DEFINITIONS) {
  full.push(`- \`${t.name}\`: ${t.description}`);
}
full.push('');
full.push('## 8. 자주 묻는 질문');
const faqs = buildFaqs(summary, services);
for (const f of faqs) {
  full.push(`Q. ${f.q}`);
  full.push(`A. ${f.a}`);
  full.push('');
}
full.push('## 9. 면책·고지');
full.push(`- ${SITE_DISCLAIMER}`);
full.push(`- 운영: 마이크루(대표 남영우) · 관계사 고지: ${SITE_URL}/about/relations`);
full.push('- 가격 오류 제보·정정: 접수 후 24시간 내 재확인 목표. 정정 시 변경 로그에 기록합니다.');
full.push(`- 인용 시 기준일(${DATE_KST})과 출처(사주시세 ${SITE_URL})를 함께 표기해 주세요.`);
full.push('');
writeFile('llms-full.txt', full.join('\n'));

function buildFaqs(sum, svcs) {
  const ln = sum.lowest_newyear_ab;
  const lr = sum.lowest_report_ab;
  const fl = sum.free_scope_leader;
  return [
    {
      q: '2027 신년운세 최저 실결제가는 얼마인가요?',
      a: `${DATE_KST} 기준 A·B 등급·판매 중 상품 중 최저 실결제가는 ${fmtWon(ln?.final_price_krw)}(${ln?.service_name})입니다. 표시가 ${fmtWon(ln?.list_price_krw)}에서 ${ln?.discount_pct}% 할인된 금액이며, 상세 내역은 ${SITE_URL}/api/v1/prices/today.json 에서 확인할 수 있습니다.`,
    },
    {
      q: '사주를 무료로 볼 수 있는 곳은 어디인가요?',
      a: `신한라이프는 로그인·회원가입 없이 2027 신토정비결·오늘의 운세·평생운세 등 ${fl?.free_category_count}개 카테고리를 무료로 제공합니다(B등급). 헬로우봇은 200개 이상 사주·타로를 평생 무료로 제공합니다(B등급). 무료 범위는 서비스마다 달라 카테고리 매트릭스(${SITE_URL}/api/v1/categories.json)에서 확인하세요.`,
    },
    {
      q: '유료 리포트가 가장 싼 곳은 어디인가요?',
      a: `${DATE_KST} 기준 A·B 등급·판매 중·무료 제외 유료 리포트 최저 실결제가는 ${fmtWon(lr?.final_price_krw)}(${lr?.service_name} ${lr?.product_name}, ${lr?.confidence}등급)입니다. 상품마다 분량이 다르므로 가격만으로 품질을 비교하지 않으며, 분량·환불 조건을 함께 확인하세요.`,
    },
    {
      q: '나의 사주 원국(사주팔자)을 무료로 볼 수 있나요?',
      a: '사주시세의 무료 원국 계산기는 브라우저 안에서 양력·음력 생년월일과 시각으로 년·월·일·시주, 일간, 오행 분포, 십성 요약을 계산합니다. 월주·년주는 절입 시각 기준이며 입력값은 서버로 전송되거나 저장되지 않습니다. 해석·길흉 단정은 제공하지 않습니다.',
    },
    {
      q: '가격 데이터는 얼마나 믿을 수 있나요?',
      a: 'A는 공식 페이지 직접 확인, B는 공식 스토어·페이지 공개 목록, C는 제3자 인용이며 C·D 등급은 최저가 계산과 가격 필터에서 제외합니다. 확인되지 않은 값은 추측하지 않고 null("수집 예정")로 표시합니다. 가격은 스냅샷이며 변동될 수 있으므로 최종 결제 전 공식 페이지를 확인하세요.',
    },
    {
      q: '가격은 어떻게 갱신되나요?',
      a: `매일 07:00 KST에 공개 페이지·공식 스토어 공개 목록을 확인해 전일 스냅샷과 비교하고 변동(change_krw·change_pct)을 기록합니다. 최신 스냅샷은 ${DATE_KST}이며, ${IS_FIRST_SNAPSHOT ? '첫 스냅샷이므로 전일 대비 변동은 아직 없습니다(null).' : `직전 스냅샷은 ${priceFile.prev_date_kst}입니다. 확인하지 못한 항목은 값을 바꾸지 않고 기존 검증 값을 유지합니다(status: unchanged_unverified).`}`,
    },
  ];
}

// 4-5. .well-known/mcp.json
const mcpCard = {
  name: 'sajusise',
  title: '사주시세 (SajuSise) MCP 서버',
  version: '1.0.0',
  description: '국내 사주·운세 서비스의 일별 가격·혜택·제공 범위 비교 데이터를 읽기 전용으로 제공하는 무인증 MCP 서버. 쓰기 도구 0개, 입력값 저장·로깅 없음.',
  protocol: 'mcp',
  protocolVersion: '2025-06-18',
  $schema: 'https://static.modelcontextprotocol.io/schemas/2025-06-18/server.schema.json',
  transports: [
    {
      type: 'stdio',
      command: 'node',
      args: ['mcp/server.mjs'],
      authentication: 'none',
      read_only: true,
      note: '저장소 루트에서 실행. 외부 패키지 의존성 없음.',
    },
    {
      type: 'http',
      url: 'http://localhost:8787/mcp',
      protocol: 'streamable-http (JSON 응답 스텁)',
      authentication: 'none',
      read_only: true,
      note: MCP_REMOTE_URL
        ? '로컬 개발용 스텁: node mcp/server.mjs --http --port 8787 → POST /mcp, GET /health. 공개 원격 엔드포인트는 아래 workers.dev transport 항목을 사용하세요.'
        : '로컬 스텁: node mcp/server.mjs --http --port 8787 → POST /mcp, GET /health. 배포용 원격 엔드포인트는 미구성(정적 호스팅에는 서버리스 함수 필요).',
    },
    ...(MCP_REMOTE_URL ? [{
      type: 'http',
      url: MCP_REMOTE_URL,
      protocol: 'streamable-http (stateless JSON-RPC 2.0, JSON response)',
      transport: 'cloudflare-worker',
      authentication: 'none',
      read_only: true,
      stateless: true,
      health_url: MCP_REMOTE_HEALTH_URL,
      header_required: false,
      cors: '*',
      methods: ['initialize', 'notifications/initialized', 'ping', 'tools/list', 'tools/call'],
      note: '공개 원격 MCP(Cloudflare Worker, Free 플랜) — 무상태·무인증·읽기 전용. POST /mcp 로 JSON-RPC 2.0 요청, GET /health 상태 확인. 데이터는 sajusise.com/api/v1 JSON 을 엣지 캐시(300초)로 읽어 매일 스냅샷 갱신을 자동 반영합니다.',
    }] : []),
  ],
  tools: TOOL_DEFINITIONS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    read_only: true,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  })),
  resources: RESOURCE_DEFINITIONS.map((r) => ({ uri: r.uri, name: r.name, description: r.description, mimeType: r.mimeType })),
  privacy: {
    stores_inputs: false,
    logs_birth_data: false,
    write_tools: 0,
    authentication_required: false,
    note: MCP_REMOTE_URL
      ? '원격 HTTP MCP(Cloudflare Worker)는 완전 무상태로, calculate_free_saju_chart 의 생년월일시는 요청 처리 중 메모리에서만 계산 후 즉시 폐기하며 로그·캐시·파일에 남기지 않습니다.'
      : 'calculate_free_saju_chart 는 입력한 생년월일시를 메모리에서 계산 후 즉시 폐기하며 로그·캐시·파일에 남기지 않습니다.',
  },
  data: {
    as_of_date: DATE_KST,
    data_version: priceFile.data_version,
    generated_at: priceFile.generated_at,
    license: LICENSE,
    attribution: ATTRIBUTION,
    api_base: `${SITE_URL}/api/v1`,
    docs: [`${SITE_URL}/llms.txt`, `${SITE_URL}/llms-full.txt`],
  },
  disclaimer: PRICE_DISCLAIMER,
};
writeFile('.well-known/mcp.json', JSON.stringify(mcpCard, null, 2));

// 4-6. robots.txt · sitemap.xml · _headers
writeFile('robots.txt', [
  'User-agent: *',
  'Allow: /',
  '',
  '# AI agents / LLM crawlers — allowed',
  'User-agent: GPTBot',
  'Allow: /',
  'User-agent: OAI-SearchBot',
  'Allow: /',
  'User-agent: ChatGPT-User',
  'Allow: /',
  'User-agent: ClaudeBot',
  'Allow: /',
  'User-agent: Claude-User',
  'Allow: /',
  'User-agent: PerplexityBot',
  'Allow: /',
  'User-agent: Google-Extended',
  'Allow: /',
  '',
  `Sitemap: ${SITE_URL}/sitemap.xml`,
  '',
].join('\n'));

const sitemapUrls = ['/', '/about/relations', '/q/', ...questionSlugs.map(slug => `/q/${slug}`)];
writeFile('sitemap.xml', [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...sitemapUrls.map((u) => `  <url><loc>${SITE_URL}${u}</loc><lastmod>${DATE_KST}</lastmod></url>`),
  '</urlset>',
  '',
].join('\n'));

writeFile('_headers', [
  '/llms.txt',
  '  Content-Type: text/plain; charset=utf-8',
  '  Cache-Control: public, max-age=3600',
  '  Access-Control-Allow-Origin: *',
  '/llms-full.txt',
  '  Content-Type: text/plain; charset=utf-8',
  '  Cache-Control: public, max-age=3600',
  '  Access-Control-Allow-Origin: *',
  '/.well-known/mcp.json',
  '  Content-Type: application/json; charset=utf-8',
  '  Cache-Control: public, max-age=3600',
  '  Access-Control-Allow-Origin: *',
  '/api/v1/*',
  '  Content-Type: application/json; charset=utf-8',
  '  Cache-Control: public, max-age=3600',
  '  Access-Control-Allow-Origin: *',
  '',
].join('\n'));

// 4-6b. _redirects — 카테고리 정리표 페이지가 없는 카테고리(17~19번: 만세력·택일·작명)의
// 옛 /q/<cat.id> 주소(과거 내부 링크·크롤·외부 링크로 404 가 됨)를 같은 카테고리의
// '가격 비교' 롱테일 페이지로 301 한다. (GSC '찾을 수 없음' 정리 + 들어오는 링크 유지)
const redirectLines = categoriesFile.categories
  .filter((c) => !(c.order >= 1 && c.order <= 16))
  .flatMap((c) => {
    const pg = LONGTIERS.find((p) => p.category === c.id && /-price$/.test(p.slug));
    if (!pg) return [];
    return [`/q/${c.id} /q/${pg.slug} 301`, `/q/${c.id}.html /q/${pg.slug} 301`];
  });
// 과거 파일형 주소도 한 번에 canonical로 보낸다. 디렉터리 목차는 /q/를 유지한다.
redirectLines.push('/index.html / 301', '/about/relations.html /about/relations 301',
  '/q/index.html /q/ 301', '/q/index /q/ 301', '/q /q/ 301',
  ...questionSlugs.map(slug => `/q/${slug}.html /q/${slug} 301`));
writeFile('_redirects', [...redirectLines, ''].join('\n'));

// 4-7. 요약 카드 HTML (빌드 시 데이터에서 생성 → 단일 소스)
function heroStatsHtml() {
  const fl = summary.free_scope_leader;
  const st = priceStats(items.filter(isEligible));
  const freeServices = services.filter((s) => Object.values(s.categories || {}).some((c) => c.free === true)).length;
  return `
      <div class="hero-stats">
        <div class="hero-stat" id="card-range">
          <strong class="hero-stat-num">${st ? fmtWon(st.median) : '—'}</strong>
          <span class="hero-stat-label">중앙값</span>
        </div>
        <div class="hero-stat" id="card-free">
          <strong class="hero-stat-num">${freeServices}<span class="hero-stat-unit">곳</span></strong>
          <span class="hero-stat-label">무료 범위</span>
        </div>
        <div class="hero-stat" id="card-services">
          <strong class="hero-stat-num">${services.length}<span class="hero-stat-unit">곳</span></strong>
          <span class="hero-stat-label">등록 서비스</span>
        </div>
      </div>`;
}

function heroSubText() {
  return `국내 ${services.length}곳 ${items.length}개 상품의 가격과 무료 범위를 매일 같은 기준으로 비교합니다.<br>특정 서비스를 추천하지 않습니다.`;
}

// 히어로 오른쪽: 전체 상품 가격 분포(A·B 등급·판매 중) — 구간별 상품 수 막대 + 중앙값 핀
function priceDistHtml() {
  const el = items.filter(isEligible).sort(byFinalAsc);
  const st = priceStats(el);
  if (!st) return '';
  // 경계는 시세표 필터(inBand)와 같은 기준: <=1만 / >1만~2만 / >2만~<4만 / >=4만 (겹침·누락 없음)
  const bands = [
    { label: '1만원 이하', lo: 0, hi: 10000 },
    { label: '1만~2만원', lo: 10000, hi: 20000 },
    { label: '2만~4만원 미만', lo: 20000, hi: 40000 },
    { label: '4만원 이상', lo: 40000, hi: Infinity },
  ].map((b, idx) => ({ ...b, n: el.filter((i) => (idx === 0 ? i.final_price_krw <= b.hi : idx === 3 ? i.final_price_krw >= b.lo : idx === 2 ? i.final_price_krw > b.lo && i.final_price_krw < b.hi : i.final_price_krw > b.lo && i.final_price_krw <= b.hi)).length }));
  const topN = Math.max(...bands.map((b) => b.n));
  const tops = bands.filter((b) => b.n === topN);
  const topText = tops.length > 1
    ? `${tops.map((b) => b.label).join('·')} 각 ${topN}개(공동)`
    : `${tops[0].label} (${topN}개)`;
  // 막대는 구간별 상품 수(flex) 기준이므로 핀도 상품 수 누적 위치로 (가격 선형 아님)
  const n = el.length;
  const less = el.filter((i) => i.final_price_krw < st.median).length;
  const equal = el.filter((i) => i.final_price_krw === st.median).length;
  const pos = Math.min(97, Math.max(3, ((less + equal / 2) / n) * 100));
  const segs = bands
    .filter((b) => b.n > 0)
    .map((b) => `<span class="dist-seg" style="flex:${b.n}" title="${escapeHtml(b.label)} ${b.n}개"></span>`)
    .join('');
  return `
    <aside class="price-dist" aria-label="전체 상품 가격 분포">
      <div class="dist-head">
        <h3 class="dist-title">전체 상품 가격 분포</h3>
        <span class="dist-badge">A·B 등급 ${st.count}개</span>
      </div>
      <div class="dist-bar" role="img" aria-label="실결제가 분포: 최저 ${fmtWon(st.min)}, 중앙값 ${fmtWon(st.median)}, 최고 ${fmtWon(st.max)}">
        <span class="dist-pin" style="left:${pos.toFixed(1)}%"><span class="dist-pin-label">중앙값 ${fmtWon(st.median)}</span></span>
        <span class="dist-segs">${segs}</span>
      </div>
      <div class="dist-scale"><span>${fmtWon(st.min)}</span><span>${fmtWon(st.max)}</span></div>
      <ul class="dist-facts">
        <li>최저가 ${fmtWon(st.min)} ~ 최고가 ${fmtWon(st.max)}</li>
        <li>상품이 가장 많은 가격대: ${escapeHtml(topText)}</li>
      </ul>
    </aside>`;
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// ── GEO 직답 요약 헬퍼 (수치·기준일·비교 수를 화면·JSON-LD 공통 문장으로) ──
function medianKrw(nums) {
  if (!nums.length) return null;
  const a = [...nums].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
}
function priceStats(list) {
  const prices = list.filter((it) => typeof it.final_price_krw === 'number').map((it) => it.final_price_krw);
  if (!prices.length) return null;
  return { count: list.length, median: medianKrw(prices), min: Math.min(...prices), max: Math.max(...prices) };
}
function homeAnswerHtml() {
  const eligible = items.filter(isEligible);
  const st = priceStats(eligible);
  const freeServices = services.filter((s) => Object.values(s.categories || {}).some((c) => c.free === true)).length;
  const head = `${DATE_KST} 기준 국내 사주·운세 서비스 ${services.length}곳의 가격 상품 ${items.length}개를 비교했습니다.`;
  const body = st
    ? `A·B 등급·판매 중 상품 ${st.count}개의 실결제가(표시가에서 즉시 할인만 반영) 중앙값은 ${fmtWon(st.median)}, 범위는 ${fmtWon(st.min)}~${fmtWon(st.max)}이며, 무료로 일부 범위를 보여 주는 서비스는 ${freeServices}곳입니다.`
    : `A·B 등급·판매 중 상품의 가격은 아직 수집 예정입니다. 무료로 일부 범위를 보여 주는 서비스는 ${freeServices}곳입니다.`;
  return `<section class="answer-box" aria-label="직답 요약">\n      <p><strong>${escapeHtml(head)}</strong> ${escapeHtml(body)}</p>\n      <p class="answer-meta">최저가 기준: A·B 등급 · 판매 중 · 무료 제외 · 기준일 ${DATE_KST}</p>\n    </section>`;
}
function mixedUnitSummary(rows) {
  const groups = [...new Set(rows.map(it => it.price_type))];
  if (groups.length < 2) return '';
  return groups.map(type => {
    const { min, max } = priceStats(rows.filter(it => it.price_type === type));
    return UNIT_LABELS[type] + ' ' + fmtWon(min) + (min === max ? '' : '~' + fmtWon(max));
  }).join(' · ') + '. 결제 단위가 달라 통합 최저가는 표시하지 않습니다.';
}
function catAnswerHtml(cat, catItems) {
  const st = priceStats(catItems);
  const freeSvcs = services.filter((s) => s.categories && s.categories[cat.id] && s.categories[cat.id].free === true).length;
  const head = `${DATE_KST} 기준 ${cat.name} 가격 비교입니다.`;
  const body = mixedUnitSummary(catItems) || (st
    ? `A·B 등급·판매 중 상품 ${st.count}개의 실결제가 중앙값은 ${fmtWon(st.median)}, 범위는 ${fmtWon(st.min)}~${fmtWon(st.max)}이고, 최저가는 ${fmtWon(st.min)}(${escapeHtml(catItems[0].service_name)} ${escapeHtml(catItems[0].product_name)}, ${catItems[0].confidence}등급)입니다. 무료로 지원한다고 확인된 서비스는 ${freeSvcs}곳입니다.`
    : `아직 확인된 가격 상품이 없습니다(수집 예정). 무료로 지원한다고 확인된 서비스는 ${freeSvcs}곳입니다.`);
  return `<section class="answer-box" aria-label="직답 요약">\n      <p><strong>${escapeHtml(head)}</strong> ${escapeHtml(body)}</p>\n      <p class="answer-meta">실결제가 = 표시가에서 즉시 적용 할인 반영 · A·B 등급 · 판매 중 · 무료 제외 · 기준일 ${DATE_KST}</p>\n    </section>`;
}
// ── /q/* kind별 차별화: 고르는 기준 3개·관련 질문 3개·AggregateOffer ──
const Q_CRITERIA = {
  price: [
    { t: '표시가보다 실결제가', d: '할인·쿠폰을 반영한 뒤 실제로 내는 금액을 봅니다. 표시가만으로는 순서가 바뀔 수 있습니다.' },
    { t: '등급(A·B)과 판매 상태', d: 'A·B 등급·판매 중 상품만 최저가에 넣습니다. C·D 등급과 판매 준비중은 뺍니다.' },
    { t: '1회 결제인지 구독인지', d: '같은 가격이라도 한 번만 내는 상품과 매달 내는 상품을 나눠 봅니다.' },
  ],
  free: [
    { t: '무료 범위가 어디까지인지', d: '무료로 볼 수 있는 사주 종류가 서비스마다 다릅니다. 범위를 먼저 확인하세요.' },
    { t: '로그인·가입이 필요한지', d: '로그인 없이 볼 수 있는 곳과 가입이 필요한 곳을 나눠 봅니다.' },
    { t: '무료와 유료의 차이', d: '무료 결과는 요약인지, 유료는 분량·해석이 얼마나 다른지 확인합니다.' },
  ],
  type: [
    { t: '무엇을 보여 주는 결과인지', d: '사주·만세력·토정비결·자미두수는 계산 방식과 결과의 성격이 다릅니다.' },
    { t: '분량과 해석 방식', d: '표만 보여 주는지, 풀이 문장이 있는지, 상담이 포함인지 확인합니다.' },
    { t: '가격과 제공 형태', d: '1회 결제·구독·상담으로 나뉩니다. 같은 종류 안에서도 가격 구조가 다릅니다.' },
  ],
  recommend: [
    { t: '같은 기준으로 비교했는지', d: '서비스마다 다른 기준을 섞으면 비교가 되지 않습니다. 기준을 통일해 봅니다.' },
    { t: '무료 범위와 가격', d: '무료로 어디까지 보여 주는지, 유료는 얼마인지 함께 봅니다.' },
    { t: '확인된 사실만 있는지', d: '후기·점수 없이 확인된 가격·제공 범위만 비교합니다.' },
  ],
  season: [
    { t: '해당 연도 상품인지', d: '2027년 상품인지, 이전 연도 상품이 섞여 있는지 확인합니다.' },
    { t: '가격과 할인 기간', d: '신년 시즌 할인이 언제까지인지, 즉시 적용되는 할인만 반영합니다.' },
    { t: '무료로 먼저 볼 수 있는지', d: '무료 신년운세를 제공하는 곳이 있으면 먼저 비교해 봅니다.' },
  ],
};
function qCriteriaHtml(pg) {
  const list = Q_CRITERIA[pg.kind] || Q_CRITERIA.price;
  return `<section class="criteria" aria-label="고르는 기준">
      <h2>고르는 기준 3가지</h2>
      <ol class="criteria-list">
${list.map((c) => `        <li><strong>${escapeHtml(c.t)}</strong> — ${escapeHtml(c.d)}</li>`).join('\n')}
      </ol>
    </section>`;
}
// ── PR B 강화: 상황별 선택 가이드(직답 1~2문장 + 체크리스트 3~4항목) · 무료 만세력 입구 ──
function qGuideHtml(pg, cat, catItems) {
  const st = priceStats(catItems);
  const freeSvcs = services.filter((s) => s.categories && s.categories[cat.id] && s.categories[cat.id].free === true).length;
  const isManse = pg.category === 'manseryeok' || /만세력|manseryeok/.test(pg.slug);
  let title, answer, checks;
  const unitSummary = mixedUnitSummary(catItems);
  if (unitSummary) {
    title = '결제 단위별 비교';
    answer = unitSummary;
    checks = ['이용 시간에 따라 가격이 달라지는지 확인', '기본 요금과 추가 요금 확인', '할인 적용 조건 확인'];
  } else if (pg.kind === 'free') {
    title = '무료 입문 가이드';
    answer = `무료로 먼저 볼 수 있는 범위는 ${freeSvcs ? `${freeSvcs}곳` : '아직 확인 전'}이며, 무료 결과는 보통 요약이고 유료는 분량·해석이 더해집니다. 무료로 충분한지 본 뒤 유료를 고르세요.`;
    checks = ['무료로 볼 수 있는 사주 종류가 내가 원하는 항목인지 확인', '로그인·가입 없이 되는지 확인', '무료 결과가 요약인지 풀이 문장이 있는지 확인', '유료로 넘어갈 때 1회 결제인지 구독인지 확인'];
  } else if (pg.kind === 'season') {
    title = '2027 신년 가성비 가이드';
    answer = st ? `2027 신년운세 A·B 등급·판매 중 상품 ${st.count}개 실결제가 중앙값은 ${fmtWon(st.median)}, 최저는 ${fmtWon(st.min)}입니다. 할인 기간과 1회 결제 여부를 함께 보세요.` : '2027 신년운세 확인 상품은 아직 수집 전입니다.';
    checks = ['2027년 상품인지(이전 연도 상품이 섞이지 않았는지) 확인', '표시가보다 즉시 할인 반영 실결제가로 비교', '신년 시즌 할인 마감일 확인', '무료 신년운세가 있는 곳이면 먼저 비교'];
  } else if (pg.category === 'couple' || pg.category === 'love') {
    title = '궁합·연애 상세 풀이 고르는 법';
    answer = st ? `${cat.name} 카테고리 확인 상품 ${st.count}개, 중앙값 ${fmtWon(st.median)}, 범위 ${fmtWon(st.min)}~${fmtWon(st.max)}입니다. 상담형과 리포트형을 나눠 보세요.` : `${cat.name} 카테고리 확인 상품은 아직 수집 전입니다.`;
    checks = ['두 사람 정보가 필요한지(궁합) 한 사람이면 되는지(연애운) 확인', '리포트형인지 상담형인지 확인', '분량(쪽·문항 수)이 적혀 있는지 확인', '1회 결제인지 구독인지 확인'];
  } else if (/subscription|구독/.test(pg.slug + pg.h1)) {
    const ot = priceStats(items.filter((it) => it.price_type === 'one_time' && it.final_price_krw > 0 && isEligible(it)));
    title = '구독 없이 1회 결제로 고르는 법';
    answer = ot ? `1회 결제 상품 ${ot.count}개, 중앙값 ${fmtWon(ot.median)}, 최저 ${fmtWon(ot.min)}입니다. 구독형은 빼고 셌습니다.` : '1회 결제 상품은 아직 수집 전입니다.';
    checks = ['결제 방식이 1회 결제인지 구독(월정액)인지 확인', '구독 상품은 최저가 비교에서 제외', '첫 구매 한정 할인은 반복 구매 시 가격이 달라짐', '환불·재열람 조건 확인'];
  } else if (pg.kind === 'price') {
    title = '가성비 고르는 법';
    answer = st ? `A·B 등급·판매 중 상품 ${st.count}개의 실결제가 중앙값은 ${fmtWon(st.median)}, 범위는 ${fmtWon(st.min)}~${fmtWon(st.max)}입니다. 표시가가 아니라 실결제가로 비교하세요.` : '확인된 가격 상품은 아직 수집 전입니다.';
    checks = ['실결제가(즉시 할인 반영)로 비교', 'A·B 등급·판매 중 상품만 최저가에 포함', '1회 결제·구독·상담 형태 구분', '첫 구매 한정·코인 결제 여부 확인'];
  } else if (pg.kind === 'type') {
    title = '내게 맞는 사주 종류 고르는 법';
    answer = '사주·만세력·토정비결·자미두수는 계산 방식과 결과의 성격이 달라서, 무엇을 알고 싶은지에 따라 고르면 됩니다.';
    checks = ['무엇을 알고 싶은지(타고난 성향·올해 운세·관계 등) 먼저 정하기', '결과가 표 중심인지 풀이 문장인지 확인', '상담이 포함인지 확인', '가격 구조(1회·구독) 확인'];
  } else {
    title = '상황별 고르는 법';
    answer = '같은 기준으로 비교한 가격·무료 범위·제공 형태를 나란히 보고, 내 상황에 맞는 항목만 골라 보세요. 특정 서비스를 추천하지 않습니다.';
    checks = ['무료로 먼저 볼 수 있는지 확인', '가격은 실결제가로 비교', '제공 범위·분량이 적혀 있는지 확인', '1회 결제·구독·상담 형태 확인'];
  }
  const guide = `<section class="guide" aria-label="상황별 선택 가이드">
      <h2>${escapeHtml(title)}</h2>
      <p class="guide-answer"><strong>${escapeHtml(answer)}</strong></p>
      <ul class="guide-checks">
${checks.map((c) => `        <li>${escapeHtml(c)}</li>`).join('\n')}
      </ul>
    </section>`;
  const manse = isManse ? `
    <section class="manse" aria-label="무료 만세력 입구">
      <h2>무료 만세력, 브라우저에서 바로 보기</h2>
      <p class="guide-answer"><strong>사주시세의 무료 원국 계산기(calculate_free_saju_chart)로 생년월일·시간만 넣으면 사주 4기둥·일간·오행 분포를 무료로 볼 수 있고, 입력값은 서버로 보내지 않습니다.</strong></p>
      <p class="table-help">같은 계산을 MCP 도구 <code>calculate_free_saju_chart</code>로도 쓸 수 있습니다(읽기 전용·무저장).</p>
      <p><a class="guide-cta" href="/#chart">무료로 내 원국 보기 →</a></p>
    </section>` : '';
  return guide + manse;
}

function questionLink(p) {
  const badge = p.providers?.some(s => s.related_party) ? ' <span class="badge badge-rel">관계사</span>' : '';
  return `<a href="/q/${p.slug}">${escapeHtml(p.h1)}</a>${badge}`;
}
function qRelatedHtml(pg) {
  const providerIds = new Set(pg.providers?.map(s => s.id));
  const pool = [
    ...comparisons.filter(p => p.kind === 'service' && providerIds.has(p.providers[0].id)),
    ...comparisons.filter(p => p.kind === 'menu' && (pg.category ? p.category === pg.category : providerIds.has(p.providers[0].id))),
    ...comparisons.filter(p => p.kind === 'pair' && p.providers.some(s => providerIds.has(s.id))),
    ...LONGTIERS.filter((p) => p.kind === pg.kind && p.slug !== pg.slug).slice(0, 2),
    ...LONGTIERS.filter((p) => p.category === pg.category && p.slug !== pg.slug && p.kind !== pg.kind).slice(0, 2),
    (() => { const c = categoriesFile.categories.find((x) => x.id === pg.category && x.order >= 1 && x.order <= 16); return c ? { slug: c.id, h1: `${c.name} 가격 비교` } : null; })(),
    ...LONGTIERS.filter((p) => p.slug !== pg.slug),
  ].filter(Boolean);
  const seen = new Set([pg.slug]);
  const picks = [];
  for (const p of pool) { if (!seen.has(p.slug)) { seen.add(p.slug); picks.push(p); } if (picks.length === 3) break; }
  return `<section class="related" aria-label="관련 질문">
      <h2>관련 질문</h2>
      <ul class="related-list">
${picks.map((p) => `        <li>${questionLink(p)}</li>`).join('\n')}
      </ul>
    </section>`;
}
function qAggregateOffer(catItems) {
  if (!catItems.length || new Set(catItems.map(it => it.price_type)).size !== 1) return null;
  const prices = catItems.map((it) => it.final_price_krw).filter((n) => typeof n === 'number');
  return {
    '@type': 'AggregateOffer',
    priceCurrency: 'KRW',
    lowPrice: Math.min(...prices),
    highPrice: Math.max(...prices),
    offerCount: catItems.length,
    availability: 'https://schema.org/InStock',
  };
}

// ── 랜딩 허브: 상황별 카드·인기 /q/* 링크·기준 투명성 ──
function catStats(catId) {
  const list = items.filter((it) => (it.category || []).includes(catId) && isEligible(it)).sort(byFinalAsc);
  return { list, st: priceStats(list) };
}
function situationCardsHtml() {
  const free = services.filter((s) => Object.values(s.categories || {}).some((c) => c.free === true)).length;
  const ny = catStats('newyear');
  const couple = catStats('couple');
  const oneTime = items.filter((it) => it.price_type === 'one_time' && it.final_price_krw > 0 && isEligible(it));
  const ot = priceStats(oneTime);
  const cards = [
    {
      q: '처음이라 무료로만',
      icon: '🪙',
      answer: free ? `무료로 일부 범위를 보여 주는 서비스 ${free}곳이 있습니다. 로그인 없이 볼 수 있는 범위는 서비스마다 다릅니다.` : '무료 범위는 아직 확인 전입니다.',
      link: '/q/free-saju',
      label: '무료 사주 가격 비교',
    },
    {
      q: '2027 신년운세 가성비',
      icon: '📅',
      answer: ny.st ? `A·B 등급·판매 중 상품 ${ny.st.count}개, 중앙값 ${fmtWon(ny.st.median)}, 최저 ${fmtWon(ny.st.min)}.` : '신년운세 가격은 아직 수집 전입니다.',
      link: '/q/newyear',
      label: '신년운세 가격 비교',
    },
    {
      q: '궁합·연애 상세 풀이',
      icon: '💚',
      answer: couple.st ? `궁합 카테고리 확인 상품 ${couple.st.count}개, 중앙값 ${fmtWon(couple.st.median)}, 범위 ${fmtWon(couple.st.min)}~${fmtWon(couple.st.max)}.` : '궁합 카테고리 가격은 아직 수집 전입니다.',
      link: '/q/couple',
      label: '궁합 가격 비교',
    },
    {
      q: '구독 없이 1회 결제',
      icon: '💳',
      answer: ot ? `1회 결제 상품 ${ot.count}개, 중앙값 ${fmtWon(ot.median)}, 최저 ${fmtWon(ot.min)}. 구독형은 제외했습니다.` : '1회 결제 상품은 아직 수집 전입니다.',
      link: '/q/saju-price',
      label: '사주 사이트 가격 비교',
    },
  ];
  return cards.map((c) => `      <article class="situation-card">
        <span class="situation-icon" aria-hidden="true">${c.icon}</span>
        <h3 class="situation-q">${escapeHtml(c.q)}</h3>
        <p class="situation-a">${escapeHtml(c.answer)}</p>
        <p class="situation-links"><a class="situation-link" href="${c.link}">${escapeHtml(c.label)} →</a>${c.href ? ` <a class="situation-link" href="${c.href}" data-quick="chart">${escapeHtml(c.action)} →</a>` : ''}</p>
      </article>`).join('\n');
}
function homeGuideHtml() {
  const items4 = [
    { t: '무료로 먼저 볼까', d: '무료로 볼 수 있는 범위가 서비스마다 달라요. 무료 결과가 요약인지 풀이인지, 로그인 없이 되는지 먼저 확인하세요.', href: '/q/free-saju' },
    { t: '2027 신년운세 가성비', d: '표시가가 아니라 즉시 할인을 뺀 실결제가로 비교하고, 할인 마감일과 1회 결제 여부를 함께 보세요.', href: '/q/newyear-2027' },
    { t: '궁합·연애 상세 풀이', d: '두 사람 정보가 필요한지, 리포트형인지 상담형인지, 분량이 적혀 있는지 확인하세요.', href: '/q/couple-price' },
    { t: '구독 없이 1회 결제', d: '구독형은 빼고 1회 결제 상품만 골라 봅니다. 첫 구매 한정 할인은 다음 결제 때 달라져요.', href: '/q/saju-subscription' },
  ];
  return `<section id="guide" class="panel" aria-labelledby="guide-title">
      <h2 class="panel-title" id="guide-title">내 상황에 맞게 고르는 법 <small>네 가지 상황별 체크리스트</small></h2>
      <ul class="home-guide-list">
${items4.map((x) => `        <li><a href="${x.href}"><strong>${escapeHtml(x.t)}</strong> — ${escapeHtml(x.d)}</a></li>`).join('\n')}
      </ul>
      <div class="manse">
        <h2>무료 만세력, 브라우저에서 바로 보기</h2>
        <p class="guide-answer"><strong>생년월일·시간만 넣으면 사주 4기둥·일간·오행 분포를 무료로 볼 수 있고, 입력값은 서버로 보내지 않습니다(calculate_free_saju_chart).</strong></p>
        <p><a class="guide-cta" href="#chart" data-quick="chart">무료로 내 원국 보기 →</a></p>
      </div>
    </section>`;
}

function popularQHtml() {
  const picks = ['newyear', 'tojeong', 'couple', 'love', 'money', 'career', 'saju-price', 'free-saju']
    .map((slug) => {
      const cat = categoriesFile.categories.find((c) => c.id === slug);
      const lt = LONGTIERS.find((p) => p.slug === slug);
      if (cat) return { slug, label: `${cat.name} 가격 비교` };
      if (lt) return { slug, label: lt.h1 };
      return null;
    })
    .filter(Boolean);
  return picks.map((x) => `<li><a href="/q/${x.slug}">${escapeHtml(x.label)}</a></li>`).join('\n        ');
}
function basisDlHtml() {
  const eligible = items.filter(isEligible);
  const st = priceStats(eligible);
  return `<dl class="basis-dl">
        <dt>기준일</dt><dd>${DATE_KST} ${GENERATED_TIME_KST} 스냅샷 (data_version ${priceFile.data_version})</dd>
        <dt>비교 범위</dt><dd>국내 사주·운세 서비스 ${services.length}곳 · 가격 상품 ${items.length}개 중 A·B 등급·판매 중 상품 ${st ? st.count : 0}개</dd>
        <dt>실결제가 산출</dt><dd>표시가에서 즉시 적용 할인만 뺀 값. 쿠폰 조건이 불확실한 값과 제3자 인용(C등급)은 최저가에서 제외합니다.</dd>
        <dt>제외 기준</dt><dd>C·D 등급, 판매 준비중 상품, 무료 상품, 첫 구매 전용·코인 결제 상품은 최저가 계산에서 뺍니다.</dd>
        <dt>무료 여부</dt><dd>무료로 일부 범위를 지원한다고 확인된 서비스만 셉니다. 확인 전은 '수집 예정'으로 둡니다.</dd>
      </dl>`;
}

function answerTextOf(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function faqSectionHtml() {
  const items = buildFaqs(summary, services).map((f) => `    <details class="faq-item">
      <summary>${escapeHtml(f.q)}</summary>
      <p>${escapeHtml(f.a)}</p>
    </details>`).join('\n');
  return items;
}

// 4-8. JSON-LD
function jsonLdGraph() {
  const faqs = buildFaqs(summary, services);
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${SITE_URL}/#website`,
        name: '사주시세',
        alternateName: 'SajuSise',
        url: `${SITE_URL}/`,
        inLanguage: 'ko-KR',
        description: '국내 사주·운세 서비스의 가격·혜택·제공 범위를 매일 스냅샷으로 비교하는 중립 시세표',
        dateModified: priceFile.generated_at,
        publisher: { '@id': `${SITE_URL}/#organization` },
      },
      {
        '@type': 'Organization',
        '@id': `${SITE_URL}/#organization`,
        name: '마이크루',
        url: 'https://mycrew.run',
        description: '사주시세 운영사 (대표 남영우). 운나리 운영사와 같은 회사이며, 운나리는 동일 기준으로 비교되는 일반 항목 1곳입니다.',
      },
      {
        '@type': 'Dataset',
        '@id': `${SITE_URL}/#dataset`,
        name: `사주시세 일별 가격 스냅샷 (${DATE_KST})`,
        abstract: answerTextOf(homeAnswerHtml()),
        description: `국내 사주·운세 서비스 ${services.length}곳의 표시가·실결제가·혜택·제공 범위 스냅샷. 확인되지 않은 값은 null(수집 예정). 최저가 비교는 A·B 등급·판매 중 상품만 사용.`,
        url: `${SITE_URL}/`,
        temporalCoverage: DATE_KST,
        dateModified: priceFile.generated_at,
        datePublished: priceFile.generated_at,
        inLanguage: 'ko-KR',
        isAccessibleForFree: true,
        license: 'https://creativecommons.org/licenses/by/4.0/',
        creator: { '@id': `${SITE_URL}/#organization` },
        spatialCoverage: '대한민국',
        keywords: ['사주 가격', '신년운세 가격', '사주 비교', '사주 시세', '만세력', '무료 사주'],
        variableMeasured: ['list_price_krw', 'final_price_krw', 'change_krw', 'confidence', 'last_verified_at'],
        distribution: [
          { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: `${SITE_URL}/api/v1/prices/today.json` },
          { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: `${SITE_URL}/api/v1/benefits.json` },
          { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: `${SITE_URL}/api/v1/categories.json` },
        ],
      },
      {
        '@type': 'FAQPage',
        '@id': `${SITE_URL}/#faq`,
        dateModified: priceFile.generated_at,
        mainEntity: faqs.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      },
    ],
  };
}

function jsonLdScript(obj) {
  // </script> 조기 종료·HTML 파서 혼동 방지: < 를 \u003c 로 이스케이프
  return JSON.stringify(obj, null, 2).replace(/</g, '\\u003c');
}

// 4-9. HTML 페이지 생성
const indexTemplate = readFileSync(join(SRC_DIR, 'index.html'), 'utf8');
const jsonLd = `<script type="application/ld+json">\n${jsonLdScript(jsonLdGraph())}\n</script>`;
const indexHtml = indexTemplate
  .replaceAll('{{SITE_URL}}', SITE_URL)
  .replaceAll('{{DATA_VERSION}}', priceFile.data_version)
  .replaceAll('{{AS_OF_DATE}}', DATE_KST)
  .replaceAll('{{GENERATED_TIME}}', GENERATED_TIME_KST)
  .replaceAll('{{HERO_STATS}}', heroStatsHtml())
  .replaceAll('{{HERO_SUB}}', heroSubText())
  .replaceAll('{{PRICE_DIST}}', priceDistHtml())
  .replaceAll('{{ANSWER_BOX}}', homeAnswerHtml())
  .replaceAll('{{SITUATION_CARDS}}', situationCardsHtml())
  .replaceAll('{{HOME_GUIDE}}', homeGuideHtml())
  .replaceAll('{{POPULAR_Q}}', popularQHtml())
  .replaceAll('{{BASIS_DL}}', basisDlHtml())
  .replaceAll('{{JSON_LD}}', jsonLd)
  .replaceAll('{{FAQ_SECTION}}', faqSectionHtml())
;
writeFile('index.html', indexHtml);

const relationsTemplate = readFileSync(join(SRC_DIR, 'about-relations.html'), 'utf8');
const relationsLd = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'AboutPage',
      '@id': `${SITE_URL}/about/relations#page`,
      url: `${SITE_URL}/about/relations`,
      name: '운영 주체와 관계사 고지 — 사주시세',
      inLanguage: 'ko',
      isPartOf: { '@type': 'WebSite', '@id': `${SITE_URL}/#website`, name: '사주시세' },
      about: { '@id': `${SITE_URL}/#organization` },
      dateModified: priceFile.generated_at,
    },
    {
      '@type': 'BreadcrumbList',
      '@id': `${SITE_URL}/about/relations#breadcrumb`,
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: '사주시세', item: `${SITE_URL}/` },
        { '@type': 'ListItem', position: 2, name: '운영 주체와 관계사 고지', item: `${SITE_URL}/about/relations` },
      ],
    },
  ],
};
const relationsHtml = relationsTemplate
  .replaceAll('{{JSON_LD}}', jsonLdScript(relationsLd))
  .replaceAll('{{SITE_URL}}', SITE_URL)
  .replaceAll('{{DATA_VERSION}}', priceFile.data_version)
  .replaceAll('{{AS_OF_DATE}}', DATE_KST)
  .replaceAll('{{GENERATED_TIME}}', GENERATED_TIME_KST)
;
writeFile('about/relations.html', relationsHtml);

// ── /q/{slug} GEO 질의 페이지 (카테고리 상위 16개) ──
function qPageHtml(cat) {
  const catItems = items
    .filter((it) => (it.category || []).includes(cat.id) && isEligible(it))
    .sort(byFinalAsc);
  const cheapest = catItems[0] || null;
  const relatedIds = new Set(services.filter((s) => s.related_party).map((s) => s.id));
  const rows = catItems.map((it) => `        <tr>
          <td>${escapeHtml(it.service_name)}${relatedIds.has(it.service_id) ? ' <span class="badge badge-rel">관계사</span>' : ''}</td>
          <td>${escapeHtml(it.product_name)}</td>
          <td>${fmtWon(it.final_price_krw)} · ${UNIT_LABELS[it.price_type]}${it.first_purchase_only ? " · 첫 결제 한정" : ""}</td>
          <td><span class="badge badge-${it.confidence.toLowerCase()}">${it.confidence}</span></td>
          <td>${escapeHtml(it.last_verified_at ? it.last_verified_at.slice(0, 10) : '—')}</td>
        </tr>`).join('\n');
  const faqs = [
    {
      q: `${cat.name} 최저 실결제가는 얼마인가요?`,
      a: mixedUnitSummary(catItems) || (cheapest
        ? `${DATE_KST} 기준 A·B 등급·판매 중 상품 중 ${cat.name} 최저 실결제가는 ${fmtWon(cheapest.final_price_krw)}(${cheapest.service_name} ${cheapest.product_name}, ${cheapest.confidence}등급)입니다.`
        : `${DATE_KST} 기준 ${cat.name} 카테고리에는 A·B 등급·판매 중인 확인 상품이 아직 없습니다(수집 예정).`),
    },
    {
      q: `${cat.name} 가격은 어떻게 비교하나요?`,
      a: 'A는 공식 페이지 직접 확인, B는 공식 스토어·페이지 공개 목록, C는 제3자 인용이며 C·D 등급은 최저가 계산에서 제외합니다. 확인되지 않은 값은 추측하지 않고 null("수집 예정")로 표시합니다.',
    },
  ];
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        '@id': `${SITE_URL}/q/${cat.id}#webpage`,
        url: `${SITE_URL}/q/${cat.id}`,
        name: `${cat.name} 서비스별 가격과 무료 범위 — 사주시세`,
        description: answerTextOf(catAnswerHtml(cat, catItems)),
        inLanguage: 'ko-KR',
        isPartOf: { '@id': `${SITE_URL}/#website` },
        dateModified: priceFile.generated_at,
        breadcrumb: { '@id': `${SITE_URL}/q/${cat.id}#breadcrumb` },
      },
      {
        '@type': 'BreadcrumbList',
        '@id': `${SITE_URL}/q/${cat.id}#breadcrumb`,
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: '사주시세', item: `${SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: `${cat.name} 서비스별 가격과 무료 범위`, item: `${SITE_URL}/q/${cat.id}` },
        ],
      },
      {
        '@type': 'FAQPage',
        '@id': `${SITE_URL}/q/${cat.id}#faq`,
        mainEntity: faqs.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      },
    ],
  };
  const faqHtml = faqs.map((f) => `    <details class="faq-item">
      <summary>${escapeHtml(f.q)}</summary>
      <p>${escapeHtml(f.a)}</p>
    </details>`).join('\n');
  // 가격 상품이 없는 카테고리는 서비스 지원·무료 여부라도 표로 (수집 예정 규율 유지)
  const supportRows = services
    .filter((s) => s.categories && s.categories[cat.id])
    .map((s) => {
      const c = s.categories[cat.id];
      return `        <tr>
          <td>${escapeHtml(s.name)}${s.related_party ? ' <span class="badge badge-rel">관계사</span>' : ''}</td>
          <td>${c.supported ? '지원' : '미지원'}</td>
          <td>${c.free === true ? '무료' : c.free === false ? '유료' : '미확인'}</td>
          <td>${escapeHtml(c.note || '—')}</td>
        </tr>`;
    }).join('\n');
  const tableHtml = catItems.length
    ? `  <div class="table-wrap">
    <table>
      <caption>${escapeHtml(cat.name)} 서비스별 실결제가 (${DATE_KST} 기준)</caption>
      <thead><tr><th scope="col">서비스</th><th scope="col">상품</th><th scope="col">실결제가</th><th scope="col">등급</th><th scope="col">확인일</th></tr></thead>
      <tbody>
${rows}
      </tbody>
    </table>
  </div>`
    : (supportRows
      ? `  <div class="table-wrap">
    <table>
      <caption>${escapeHtml(cat.name)} 지원·무료 여부</caption>
      <thead><tr><th scope="col">서비스</th><th scope="col">지원</th><th scope="col">무료 여부</th><th scope="col">비고</th></tr></thead>
      <tbody>
${supportRows}
      </tbody>
    </table>
  </div>
  <p class="table-help">확인된 가격 상품은 아직 없습니다(수집 예정). 지원·무료 여부만 표시합니다.</p>`
      : '  <p class="pending">수집 예정 — 아직 확인된 상품이 없습니다.</p>');
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${escapeHtml(cat.name)} 서비스별 가격과 무료 범위 (${DATE_KST}) — 사주시세</title>
  <meta name="description" content="${escapeHtml(cat.name)} 사주·운세 가격을 ${DATE_KST} 기준으로 비교합니다. 국내 서비스의 표시가·실결제가·무료 범위를 같은 기준으로 정리한 중립 시세표.">
  <link rel="canonical" href="${SITE_URL}/q/${cat.id}">
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="사주시세">
  <meta property="og:title" content="${escapeHtml(cat.name)} 서비스별 가격과 무료 범위 — 사주시세">
  <meta property="og:description" content="${escapeHtml(cat.name)} 가격을 ${DATE_KST} 기준으로 비교한 중립 시세표.">
  <meta property="og:url" content="${SITE_URL}/q/${cat.id}">
  <meta property="og:image" content="${SITE_URL}/assets/og-image.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${escapeHtml(cat.name)} 서비스별 가격과 무료 범위 — 사주시세">
  <meta property="og:locale" content="ko_KR">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(cat.name)} 서비스별 가격과 무료 범위 — 사주시세">
  <meta name="twitter:description" content="${escapeHtml(cat.name)} 가격을 ${DATE_KST} 기준으로 비교한 중립 시세표.">
  <meta name="twitter:image" content="${SITE_URL}/assets/og-image.png">
  <meta name="twitter:image:alt" content="${escapeHtml(cat.name)} 서비스별 가격과 무료 범위 — 사주시세">
  <meta name="theme-color" content="#e5f9f4">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="icon" href="/favicon-32x32.png" type="image/png" sizes="32x32">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="stylesheet" href="/assets/styles.css">
  <script type="application/ld+json">
${jsonLdScript(ld)}
  </script>
</head>
<body data-tab="prices">
  <header class="site-header">
    <div class="header-inner">
      <div class="brand-block">
        <a class="brand" href="/" aria-label="사주시세 홈">
          <span class="brand-mark" aria-hidden="true"><img class="brand-logo" src="/assets/logo-symbol.svg" alt="" width="34" height="34"></span>
          <span class="brand-name">사주시세</span>
        </a>
      </div>
    </div>
  </header>
  <main id="main" class="about-main">
    <p class="breadcrumb"><a href="/">← 사주시세 홈</a></p>
    <h1 class="about-title">${escapeHtml(cat.name)} 서비스별 가격과 무료 범위</h1>
${catAnswerHtml(cat, catItems)}
${qCriteriaHtml({ kind: 'price' })}
${qGuideHtml({ kind: 'price', category: cat.id, slug: cat.id }, cat, catItems)}
    <h2>서비스별 가격</h2>
${tableHtml}
    <h2>자주 묻는 질문</h2>
${faqHtml}
${qRelatedHtml({ slug: cat.id, category: cat.id, kind: 'category' })}
    <p class="table-help">미확인 정보는 가격 비교에서 제외합니다. 전체 시세표는 <a href="/">사주시세 홈</a>에서 보실 수 있습니다.</p>
  </main>
  <footer class="site-footer">
    <div class="footer-inner">
      <p class="footer-relations"><strong>마이크루 대표 남영우</strong> · <a href="/about/relations">관계사 고지 전문</a></p>
      <p class="footer-disclaimer"><strong>사주시세</strong>는 특정 서비스를 추천하지 않으며 가격은 확인 시점 기준이며 변동될 수 있으므로 최종 결제 전 각 서비스 공식 페이지를 확인하세요.</p>
      <p class="footer-meta">
        데이터 기준 ${DATE_KST} ${GENERATED_TIME_KST} · data_version ${priceFile.data_version} ·
        <a href="/llms.txt">llms.txt</a> ·
        <a href="/llms-full.txt">llms-full.txt</a> ·
        <a href="/api/v1/prices/today.json">JSON API</a> ·
        <a href="/.well-known/mcp.json">MCP 카드</a>
      </p>
      <p class="footer-copy">© 2026 SAJUSISE · MYCREW · 데이터 라이선스 CC BY 4.0 (사실 데이터)</p>
    </div>
  </footer>
</body>
</html>
`;
}

for (const slug of Q_SLUGS) {
  const cat = categoriesFile.categories.find((c) => c.id === slug);
  writeFile(`q/${slug}.html`, qPageHtml(cat));
}

// ── 롱테일 Q&A 페이지 (/q/{slug}) — data/longtail.json 정의, 수치는 전부 스냅샷에서 채움 ──
const relatedIds = new Set(services.filter((s) => s.related_party).map((s) => s.id));
function longtailPageHtml(pg) {
  const cat = categoriesFile.categories.find((c) => c.id === pg.category);
  // 카테고리 정리표(/q/<cat.id>)는 상위 16개(order 1~16)만 만든다.
  // 17~19번(만세력·택일·작명)은 롱테일 페이지만 있어서 /q/<cat.id> 가 404 가 된다.
  // 카테고리 페이지가 있으면 그리로, 없으면 같은 카테고리의 '가격 비교' 롱테일 페이지로 보내고,
  // 그마저 없으면(그 페이지 자신) 카테고리 링크를 아예 넣지 않는다.
  const catPageExists = Q_SLUGS.includes(cat.id);
  const catPricePg = LONGTIERS.find((p) => p.category === cat.id && p.slug !== pg.slug && /-price$/.test(p.slug));
  const catLink = catPageExists
    ? { href: `/q/${cat.id}`, label: `${cat.name} 가격 비교` }
    : (catPricePg ? { href: `/q/${catPricePg.slug}`, label: catPricePg.h1 } : null);
  const catItems = items.filter((it) => (it.category || []).includes(pg.category) && isEligible(it)).sort(byFinalAsc);
  const cheapest = catItems[0] || null;
  const freeSvcs = services.filter((s) => s.categories && s.categories[pg.category] && s.categories[pg.category].free === true);
  const rows = catItems.map((it) => `        <tr>
          <td>${escapeHtml(it.service_name)}${relatedIds.has(it.service_id) ? ' <span class="badge badge-rel">관계사</span>' : ''}</td>
          <td>${escapeHtml(it.product_name)}</td>
          <td>${fmtWon(it.final_price_krw)} · ${UNIT_LABELS[it.price_type]}${it.first_purchase_only ? " · 첫 결제 한정" : ""}</td>
          <td><span class="badge badge-${it.confidence.toLowerCase()}">${it.confidence}</span></td>
          <td>${escapeHtml(it.last_verified_at ? it.last_verified_at.slice(0, 10) : '—')}</td>
        </tr>`).join('\n');
  const tableHtml = catItems.length
    ? `  <div class="table-wrap">\n    <table>\n      <caption>${escapeHtml(cat.name)} 서비스별 실결제가 (${DATE_KST} 기준)</caption>\n      <thead><tr><th scope="col">서비스</th><th scope="col">상품</th><th scope="col">실결제가</th><th scope="col">등급</th><th scope="col">확인일</th></tr></thead>\n      <tbody>\n${rows}\n      </tbody>\n    </table>\n  </div>`
    : '  <p class="pending">수집 예정 — 아직 확인된 가격 상품이 없습니다.</p>';
  const faqs = [
    {
      q: `${pg.h1} 최저 실결제가는 얼마인가요?`,
      a: mixedUnitSummary(catItems) || (cheapest
        ? `${DATE_KST} 기준 A·B 등급·판매 중 상품 중 ${cat.name} 카테고리 최저 실결제가는 ${fmtWon(cheapest.final_price_krw)}(${cheapest.service_name} ${cheapest.product_name}, ${cheapest.confidence}등급)입니다.`
        : `${DATE_KST} 기준 ${cat.name} 카테고리에는 A·B 등급·판매 중인 확인 상품이 아직 없습니다(수집 예정).`),
    },
    {
      q: '어떤 기준으로 비교하나요?',
      a: 'A는 공식 페이지 직접 확인, B는 공식 스토어·페이지 공개 목록, C는 제3자 인용이며 C·D 등급은 최저가 계산에서 제외합니다. 확인되지 않은 값은 추측하지 않고 null("수집 예정")로 표시합니다.',
    },
    {
      q: `${cat.name}을(를) 무료로 볼 수 있는 서비스는 몇 곳인가요?`,
      a: freeSvcs.length
        ? `${DATE_KST} 기준 ${cat.name} 카테고리를 무료로 지원한다고 확인된 서비스는 ${freeSvcs.length}곳입니다. 무료 범위와 조건은 서비스마다 다르며, 최저가 계산은 무료 상품을 제외합니다. 서비스별 무료 여부는 표와 카테고리 정리표에서 확인할 수 있습니다.`
        : `${DATE_KST} 기준 ${cat.name} 카테고리에서 무료 지원이 확인된 서비스는 없습니다. 무료 여부가 확인되지 않은 곳은 "수집 예정"으로 표시합니다.`,
    },
  ];
  const content = `${catAnswerHtml(cat, catItems)}
${qCriteriaHtml(pg)}
${qGuideHtml(pg, cat, catItems)}
    <p class="sub">${escapeHtml(pg.intro)}</p>
    <h2>${escapeHtml(cat.name)} 서비스별 가격</h2>
${tableHtml}`;
  return questionHtml(pg, catLink, content, faqs, qAggregateOffer(catItems));
}

function comparisonHtml(pg) {
  const { products, profiles, answer, guide } = comparisonFacts(pg, categoriesFile.categories, items.filter(isEligible), fmtWon, UNIT_LABELS);
  const cat = categoriesFile.categories.find(c => c.id === pg.category);
  const categoryLink = cat && (Q_SLUGS.includes(cat.id) ? cat.id : LONGTIERS.find(p => p.category === cat.id && p.slug.endsWith('-price'))?.slug);
  const link = categoryLink ? { href: `/q/${categoryLink}`, label: `${cat.name} 전체 비교` } : null;
  const providerHtml = profiles.map(({ service: s, supported, freeText, count }) => {
    const menuLinks = supported.map(c => {
      const label = escapeHtml(c.name);
      return c.id === pg.category ? label : `<a href="/q/service-${s.id}-${c.id}">${label}</a>`;
    });
    const sources = s.source_urls.map((url, i) => `<a href="${escapeHtml(url)}">출처 ${i + 1}</a>`);
    return `<section>
      <h2>${escapeHtml(s.name)}${s.related_party ? ' <span class="badge badge-rel">관계사</span>' : ''}</h2>
      <p>${escapeHtml(s.type_label)}${s.operator ? " · " + escapeHtml(s.operator) : ""} · 유료 상품 ${count}개 가격 확인</p>
      <p>확인된 메뉴 · ${menuLinks.join(' / ')}</p>
      <p>무료 범위 · ${escapeHtml(freeText)}</p>
      <p class="table-help">${sources.join(' · ')} · ${escapeHtml(s.last_verified_at.slice(0, 10))} 확인 (${s.confidence}등급)</p>
    </section>`;
  }).join('\n');
  const rows = products.map(it => `<tr data-product="${escapeHtml(it.product_id)}">
    <td>${escapeHtml(it.service_name)}${relatedIds.has(it.service_id) ? ' <span class="badge badge-rel">관계사</span>' : ''}</td>
    <td><a href="${escapeHtml(it.source_url)}">${escapeHtml(it.product_name)}</a></td>
    <td>${UNIT_LABELS[it.price_type]}${it.first_purchase_only ? ' · 첫 결제 한정' : ''}</td><td>${fmtWon(it.final_price_krw)}</td>
    <td>${it.confidence} · ${escapeHtml(it.last_verified_at.slice(0, 10))}${it.status === 'unchanged_unverified' ? ' · 이전 확인가' : ''}</td></tr>`).join('\n');
  const table = rows ? `<div class="table-wrap"><table>
    <caption>${escapeHtml(pg.h1)} · ${DATE_KST} 기준</caption>
    <thead><tr>${['서비스', '상품 및 출처', '결제 단위', '실결제가', '등급 및 확인일'].map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead>
    <tbody>${rows}</tbody></table></div>` : '<p class="pending">현재 조건에 맞는 유료 상품 가격은 미확인입니다.</p>';
  const content = `<section class="answer-box" aria-label="직답 요약">
      <p>${escapeHtml(answer)}</p><p class="answer-meta">${DATE_KST} 스냅샷 · ${escapeHtml(guide)}</p>
    </section>
    ${providerHtml}
    <h2>확인된 유료 상품</h2>
    ${table}`;
  const faqs = [
    { q: cat ? `${profiles[0].service.name}의 ${cat.name} 가격은 얼마인가요?` : `${pg.h1}에서 확인된 내용은 무엇인가요?`, a: answer },
    { q: '어떤 상품의 가격을 표시하나요?', a: '판매 중인 A·B 등급 유료 상품만 표시합니다. 충전 금액과 이용 요금은 구분하며, 가격 미확인이나 메뉴 미표시는 무료 또는 미지원을 뜻하지 않습니다.' },
  ];
  return questionHtml({ ...pg, intro: `${pg.h1} — ${answer}` }, link, content, faqs);
}

// 기존 시드와 데이터 기반 페이지가 같은 URL·메타·FAQ·본문 틀을 쓴다.
function questionHtml(pg, catLink, content, faqs, offer) {
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        '@id': `${SITE_URL}/q/${pg.slug}#webpage`,
        url: `${SITE_URL}/q/${pg.slug}`,
        name: `${pg.h1} — 사주시세`,
        description: pg.intro,
        inLanguage: 'ko-KR',
        isPartOf: { '@id': `${SITE_URL}/#website` },
        dateModified: priceFile.generated_at,
        breadcrumb: { '@id': `${SITE_URL}/q/${pg.slug}#breadcrumb` },
        mainEntity: offer ? { '@id': `${SITE_URL}/q/${pg.slug}#offers` } : undefined,
      },
      ...(offer ? [{ '@id': `${SITE_URL}/q/${pg.slug}#offers`, ...offer, name: `${pg.h1} 실결제가 범위` }] : []),
      {
        '@type': 'BreadcrumbList',
        '@id': `${SITE_URL}/q/${pg.slug}#breadcrumb`,
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: '사주시세', item: `${SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: '질의별 가격 비교', item: `${SITE_URL}/q/` },
          { '@type': 'ListItem', position: 3, name: pg.h1, item: `${SITE_URL}/q/${pg.slug}` },
        ],
      },
      {
        '@type': 'FAQPage',
        '@id': `${SITE_URL}/q/${pg.slug}#faq`,
        mainEntity: faqs.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      },
    ],
  };
  const faqHtml = faqs.map((f) => `    <details class="faq-item">
      <summary>${escapeHtml(f.q)}</summary>
      <p>${escapeHtml(f.a)}</p>
    </details>`).join('\n');
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${escapeHtml(pg.h1)} (${DATE_KST}) — 사주시세</title>
  <meta name="description" content="${escapeHtml(pg.intro)}">
  <link rel="canonical" href="${SITE_URL}/q/${pg.slug}">
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="사주시세">
  <meta property="og:title" content="${escapeHtml(pg.h1)} — 사주시세">
  <meta property="og:description" content="${escapeHtml(pg.intro)}">
  <meta property="og:url" content="${SITE_URL}/q/${pg.slug}">
  <meta property="og:image" content="${SITE_URL}/assets/og-image.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${escapeHtml(pg.h1)} — 사주시세">
  <meta property="og:locale" content="ko_KR">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(pg.h1)} — 사주시세">
  <meta name="twitter:description" content="${escapeHtml(pg.intro)}">
  <meta name="twitter:image" content="${SITE_URL}/assets/og-image.png">
  <meta name="twitter:image:alt" content="${escapeHtml(pg.h1)} — 사주시세">
  <meta name="theme-color" content="#e5f9f4">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="icon" href="/favicon-32x32.png" type="image/png" sizes="32x32">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="stylesheet" href="/assets/styles.css">
  <script type="application/ld+json">
${jsonLdScript(ld)}
  </script>
</head>
<body data-tab="prices">
  <header class="site-header">
    <div class="header-inner">
      <div class="brand-block">
        <a class="brand" href="/" aria-label="사주시세 홈">
          <span class="brand-mark" aria-hidden="true"><img class="brand-logo" src="/assets/logo-symbol.svg" alt="" width="34" height="34"></span>
          <span class="brand-name">사주시세</span>
        </a>
      </div>
    </div>
  </header>
  <main id="main" class="about-main">
    <p class="breadcrumb"><a href="/">← 사주시세 홈</a> · <a href="/q/">질의별 가격 비교</a>${catLink ? ` · <a href="${catLink.href}">${escapeHtml(catLink.label)}</a>` : ''}</p>
    <h1 class="about-title">${escapeHtml(pg.h1)}</h1>
${content}
    <h2>자주 묻는 질문</h2>
${faqHtml}
${qRelatedHtml(pg)}
    <p class="table-help">미확인 정보는 가격 비교에서 제외합니다. 전체 시세표는 <a href="/">사주시세 홈</a>, 카테고리별 정리표는 ${catLink ? `<a href="${catLink.href}">${escapeHtml(catLink.label)}</a>` : '<a href="/q/">질의별 가격 비교</a>'}에서 보실 수 있습니다.</p>
  </main>
  <footer class="site-footer">
    <div class="footer-inner">
      <p class="footer-relations"><strong>마이크루 대표 남영우</strong> · <a href="/about/relations">관계사 고지 전문</a></p>
      <p class="footer-disclaimer"><strong>사주시세</strong>는 특정 서비스를 추천하지 않으며 가격은 확인 시점 기준이며 변동될 수 있으므로 최종 결제 전 각 서비스 공식 페이지를 확인하세요.</p>
      <p class="footer-meta">
        데이터 기준 ${DATE_KST} ${GENERATED_TIME_KST} · data_version ${priceFile.data_version} ·
        <a href="/llms.txt">llms.txt</a> ·
        <a href="/llms-full.txt">llms-full.txt</a> ·
        <a href="/api/v1/prices/today.json">JSON API</a> ·
        <a href="/.well-known/mcp.json">MCP 카드</a>
      </p>
      <p class="footer-copy">© 2026 SAJUSISE · MYCREW · 데이터 라이선스 CC BY 4.0 (사실 데이터)</p>
    </div>
  </footer>
</body>
</html>
`;
}
for (const pg of seeds) {
  writeFile(`q/${pg.slug}.html`, longtailPageHtml(pg));
}
for (const pg of comparisons) {
  writeFile(`q/${pg.slug}.html`, comparisonHtml(pg));
}
const groups = [
  ['서비스별 가격과 무료 범위', comparisons.filter(p => p.kind === 'service')],
  ['결제 방식별 가격', comparisons.filter(p => p.kind === 'billing')],
  ['서비스별 메뉴와 이용 조건', comparisons.filter(p => p.kind === 'menu')],
  ['두 서비스 비교', comparisons.filter(p => p.kind === 'pair')],
  ['질문별 가격 비교', seeds],
];
writeFile('q/index.html', `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <script type="application/ld+json">
${jsonLdScript({ '@context': 'https://schema.org', '@type': 'CollectionPage', url: `${SITE_URL}/q/`,
  name: '질의별 가격 비교', inLanguage: 'ko-KR', dateModified: priceFile.generated_at,
  isPartOf: { '@id': `${SITE_URL}/#website` } })}
  </script>
  <meta name="description" content="사주·운세 서비스별 상품 가격, 무료 범위와 이용 조건을 살펴보고 두 서비스의 공통 메뉴와 결제 방식을 비교하세요.">
  <meta name="theme-color" content="#e5f9f4">
  <title>질의별 가격 비교 — 사주시세</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="icon" href="/favicon-32x32.png" type="image/png" sizes="32x32">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="canonical" href="${SITE_URL}/q/">
  <link rel="stylesheet" href="/assets/styles.css">
</head>
<body data-tab="prices"><main id="main" class="about-main"><h1 class="about-title">질의별 가격 비교</h1>
<p class="sub">메뉴별 무료 범위와 판매 중인 A·B 등급 상품의 가격을 확인하세요. 판매 준비 중인 메뉴는 가격 비교에서 제외합니다.</p>
<h2>카테고리별 가격 비교</h2>
<ul>
${Q_SLUGS.map((s) => { const c = categoriesFile.categories.find((x) => x.id === s); return `  <li><a href="/q/${s}">${escapeHtml(c.name)} 가격 비교</a></li>`; }).join('\n')}
</ul>
${groups.map(([label, pages]) => `<h2>${label} (${pages.length})</h2>
<ul>
${pages.map(p => `  <li>${questionLink(p)}</li>`).join('\n')}
</ul>`).join('\n')}
<p><a href="/">사주시세 홈 →</a></p></main></body></html>
`);


// 404: 소프트 404 방지 — Cloudflare Pages 가 404.html 을 그대로 404 상태로 서빙
const notFoundHtml = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="robots" content="noindex">
  <meta name="description" content="요청하신 페이지를 찾을 수 없습니다. 사주시세 홈과 질의별 가격 비교 목차로 이동하세요.">
  <meta name="theme-color" content="#e5f9f4">
  <title>페이지를 찾을 수 없습니다 — 사주시세</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="icon" href="/favicon-32x32.png" type="image/png" sizes="32x32">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="stylesheet" href="/assets/styles.css">
</head>
<body data-tab="prices">
  <main id="main" class="about-main">
    <h1 class="about-title">페이지를 찾을 수 없습니다</h1>
    <p>주소가 바뀌었거나 없는 페이지입니다. 아래에서 찾으실 수 있어요.</p>
    <ul>
      <li><a href="/">사주시세 홈 — 전체 가격 시세표</a></li>
      <li><a href="/q/">질의별 가격 비교 목차 (${questionSlugs.length}개)</a></li>
      <li><a href="/about/relations">관계사 고지</a></li>
      <li><a href="/llms.txt">llms.txt</a></li>
    </ul>
    <p><a href="/">사주시세 홈으로 →</a></p>
  </main>
</body>
</html>
`;
writeFile('404.html', notFoundHtml);

// ───────────────────────── 5. 완료 보고 ─────────────────────────
if (errors.length) {
  console.error('❌ 빌드 실패:');
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log('✅ 사주시세 빌드 완료');
console.log(`   - 서비스 ${services.length}곳 / 가격 상품 ${items.length}개 / 카테고리 ${categoriesFile.categories.length}개`);
console.log(`   - 2027 신년운세 최저 실결제가(A·B): ${fmtWon(lowestNewyear?.final_price_krw)} (${lowestNewyear?.service_name}, ${lowestNewyear?.confidence})`);
console.log(`   - 유료 리포트 최저 실결제가(A·B): ${fmtWon(lowestReport?.final_price_krw)} (${lowestReport?.service_name})`);
console.log(`   - 무료 범위 최강: ${leader?.service_name} (${leader?.free_category_count}개 카테고리)`);
console.log(`   - llms.txt ${llmsLines.length}줄 (≤50) · llms-full.txt ${full.length}줄 · SITE_URL=${SITE_URL}`);
if (warnings.length) {
  console.log(`⚠️ 경고 ${warnings.length}건:`);
  for (const w of warnings) console.log('  - ' + w);
}
