#!/usr/bin/env node
// 사주시세 (SajuSise) — 읽기 전용 MCP 서버 코어 (환경 무관: Node / Cloudflare Worker 공용)
// 외부 패키지 의존성 0. 쓰기 도구 0개. 입력값(생년월일시 포함) 저장·로깅 없음.
// 데이터는 loadData() 로 주입받는다 — Node 는 data/ 파일, Worker 는 /api/v1 JSON(fetch+엣지 캐시).
import { computeSaju } from '../src/saju-engine.js';

const SERVER_NAME = 'sajusise';
const SERVER_VERSION = '1.0.0';
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

const UNIT_LABELS = {
  one_time: '건당',
  subscription: '구독',
  pass: '기간권',
  per_session: '상담 1건',
  per_30s: '30초당',
  coin_pack: '충전',
  bundle: '묶음',
  free: '무료',
};
const CONFIDENCE_RANK = { A: 0, B: 1, C: 2, D: 3 };
const AXES = ['free_scope', 'first_purchase', 'events', 'subscription', 'report_format', 'support', 'refund'];

const DISCLAIMER_PRICE = '가격은 확인 시점 기준이며 변동될 수 있습니다. 최종 결제 전 각 서비스 공식 페이지를 확인하세요. C·D 등급은 최저가 계산에서 제외하세요.';

function baseEnvelope(data) {
  const snap = data.latestDate ? data.priceDates[data.latestDate] : null;
  return {
    data_version: snap?.data_version ?? 'unknown',
    generated_at: snap?.generated_at ?? null,
    as_of_date: data.latestDate,
    license: 'CC BY 4.0 (사실 데이터)',
    attribution: '사주시세 (SajuSise)',
  };
}

class ToolInputError extends Error {}

function assertStringOrUndefined(value, field) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ToolInputError(`${field} must be a string`);
  return value;
}

function formatPriceItem(item) {
  return {
    service_id: item.service_id,
    service_name: item.service_name,
    product_id: item.product_id,
    product_name: item.product_name,
    category: item.category,
    price_type: item.price_type,
    unit: UNIT_LABELS[item.price_type] || item.price_type,
    list_price_krw: item.list_price_krw,
    instant_discount_krw: item.instant_discount_krw,
    coupon_krw: item.coupon_krw,
    final_price_krw: item.final_price_krw,
    first_purchase_only: item.first_purchase_only,
    prev_final_price_krw: item.prev_final_price_krw,
    change_krw: item.change_krw,
    change_pct: item.change_pct,
    is_all_time_low: item.is_all_time_low,
    promo_ends_at: item.promo_ends_at,
    availability: item.availability,
    coin_based: item.coin_based,
    confidence: item.confidence,
    last_verified_at: item.last_verified_at,
    source_url: item.source_url,
    source_type: item.source_type,
    note: item.note,
    status: item.status ?? null,
  };
}

function isLowestPriceEligible(item) {
  return (item.confidence === 'A' || item.confidence === 'B')
    && item.availability !== 'preparing'
    && item.price_type === 'one_time'
    && Array.isArray(item.category) && item.category.length > 0
    && typeof item.final_price_krw === 'number' && item.final_price_krw > 0;
}

async function toolGetDailySajuPrices(args, ctx) {
  const data = await ctx.loadData();
  const date = assertStringOrUndefined(args.date, 'date');
  const category = assertStringOrUndefined(args.category, 'category');
  const service = assertStringOrUndefined(args.service, 'service');
  let limit = args.limit === undefined ? 50 : Number(args.limit);
  if (!Number.isFinite(limit) || limit < 1) throw new ToolInputError('limit must be a positive integer (max 50)');
  limit = Math.min(50, Math.floor(limit));

  const targetDate = date || data.latestDate;
  const snap = data.priceDates[targetDate];
  if (!snap) {
    throw new ToolInputError(`No price snapshot for date ${targetDate}. Available dates: ${data.dates.join(', ')}`);
  }
  let items = snap.items.slice();
  if (category) {
    items = items.filter((it) => Array.isArray(it.category) && it.category.includes(category));
  }
  if (service) {
    const q = service.trim().toLowerCase();
    const byId = data.services.services.find((s) => s.id.toLowerCase() === q || s.name.toLowerCase() === q);
    items = items.filter((it) => (byId ? it.service_id === byId.id : it.service_id.toLowerCase() === q || it.service_name.toLowerCase() === q));
  }
  items.sort((a, b) => {
    const av = typeof a.final_price_krw === 'number' ? a.final_price_krw : Number.POSITIVE_INFINITY;
    const bv = typeof b.final_price_krw === 'number' ? b.final_price_krw : Number.POSITIVE_INFINITY;
    if (av !== bv) return av - bv;
    return CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence];
  });
  const total = items.length;
  const limited = items.slice(0, limit).map(formatPriceItem);
  const eligible = items.filter(isLowestPriceEligible);
  const lowest = eligible.reduce((best, it) => (!best || it.final_price_krw < best.final_price_krw ? it : best), null);
  const maxVerified = items.reduce((m, it) => (it.last_verified_at > m ? it.last_verified_at : m), snap.generated_at);

  return {
    ...baseEnvelope({ ...data, latestDate: targetDate }),
    date_kst: targetDate,
    prev_date_kst: snap.prev_date_kst ?? null,
    history_note: snap.history_note ?? null,
    last_verified_at: maxVerified,
    source_url: null,
    confidence: 'mixed (item별 confidence 참조)',
    total_items: total,
    returned_items: limited.length,
    lowest_price_ab: lowest ? {
      service_id: lowest.service_id,
      service_name: lowest.service_name,
      product_id: lowest.product_id,
      product_name: lowest.product_name,
      final_price_krw: lowest.final_price_krw,
      confidence: lowest.confidence,
    } : null,
    lowest_price_basis: 'A·B 등급 · 판매중(available) · 무료 제외 · 카테고리 있는 단건 리포트(one_time)만 — 코인 충전·기간권·30초 과금·묶음 제외',
    items: limited,
    disclaimer: DISCLAIMER_PRICE,
  };
}

async function toolCompareSajuBenefits(args, ctx) {
  const data = await ctx.loadData();
  const serviceIds = Array.isArray(args.service_ids) ? args.service_ids.map(String) : null;
  const category = assertStringOrUndefined(args.category, 'category');
  let axes = Array.isArray(args.axes) && args.axes.length > 0 ? args.axes.map(String) : AXES.slice();
  const invalidAxes = axes.filter((a) => !AXES.includes(a));
  if (invalidAxes.length) throw new ToolInputError(`Unknown axes: ${invalidAxes.join(', ')}. Valid axes: ${AXES.join(', ')}`);

  let services = data.services.services.slice();
  if (serviceIds && serviceIds.length > 0) {
    const wanted = new Set(serviceIds.map((s) => s.toLowerCase()));
    services = services.filter((s) => wanted.has(s.id.toLowerCase()) || wanted.has(s.name.toLowerCase()));
    if (services.length === 0) throw new ToolInputError(`No matching service_ids: ${serviceIds.join(', ')}`);
  }
  if (category) {
    services = services.filter((s) => s.categories && s.categories[category] && s.categories[category].supported === true);
  }

  const rows = services.map((s) => {
    const benefits = {};
    for (const ax of axes) benefits[ax] = s.benefits ? s.benefits[ax] ?? null : null;
    return {
      service_id: s.id,
      service_name: s.name,
      operator: s.operator,
      type: s.type,
      type_label: s.type_label,
      related_party: s.related_party,
      confidence: s.confidence,
      last_verified_at: s.last_verified_at,
      time_unknown_supported: s.time_unknown_supported ?? null,
      benefits,
      notes: s.notes,
      source_urls: s.source_urls,
    };
  });

  return {
    ...baseEnvelope(data),
    last_verified_at: services.reduce((m, s) => (s.last_verified_at > m ? s.last_verified_at : m), ''),
    source_url: null,
    confidence: 'mixed (service별 confidence 참조)',
    axes,
    null_means: '확인되지 않은 값(수집 예정) — 추정값이 아님',
    count: rows.length,
    items: rows,
    disclaimer: '혜택·분량·환불 조건은 확인 시점 기준이며, null 은 아직 확인하지 못한 항목입니다. ' + DISCLAIMER_PRICE,
  };
}

async function toolListSajuCategories(args, ctx) {
  const data = await ctx.loadData();
  const serviceId = assertStringOrUndefined(args.service_id, 'service_id');
  const category = assertStringOrUndefined(args.category, 'category');
  const freeOnly = args.free_only === true;

  let services = data.services.services.slice();
  if (serviceId) {
    const q = serviceId.trim().toLowerCase();
    services = services.filter((s) => s.id.toLowerCase() === q || s.name.toLowerCase() === q);
    if (services.length === 0) throw new ToolInputError(`Unknown service_id: ${serviceId}`);
  }

  const rows = [];
  for (const s of services) {
    let cats = s.categories || {};
    if (category) {
      cats = cats[category] && cats[category].supported === true ? { [category]: cats[category] } : {};
    }
    if (category && Object.keys(cats).length === 0) continue;
    if (freeOnly) {
      const freeCats = {};
      for (const [k, v] of Object.entries(cats)) {
        if (v && v.free === true) freeCats[k] = v;
      }
      if (Object.keys(freeCats).length === 0) continue;
      cats = freeCats;
    }
    const cleanCats = {};
    for (const [k, v] of Object.entries(cats)) {
      cleanCats[k] = {
        supported: v.supported === true,
        free: v.free ?? null,
        min_final_price_krw: v.min_final_price_krw ?? null,
        product_id: v.product_id ?? null,
        availability: v.availability ?? 'available',
        confidence: v.confidence ?? s.confidence,
        note: v.note ?? null,
      };
    }
    rows.push({
      service_id: s.id,
      service_name: s.name,
      operator: s.operator,
      type: s.type,
      type_label: s.type_label,
      related_party: s.related_party,
      confidence: s.confidence,
      last_verified_at: s.last_verified_at,
      categories: cleanCats,
    });
  }

  return {
    ...baseEnvelope(data),
    last_verified_at: services.reduce((m, s) => (s.last_verified_at > m ? s.last_verified_at : m), ''),
    source_url: null,
    confidence: 'mixed (service별 confidence 참조)',
    note: 'categories 객체에 없는 카테고리는 미지원이 아니라 "지원 여부 미확인(수집 예정)"입니다.',
    taxonomy: data.categories.categories.map((c) => ({ id: c.id, name: c.name, full_name: c.full_name })),
    count: rows.length,
    items: rows,
    disclaimer: '가격·무료 여부는 확인 시점 기준입니다. ' + DISCLAIMER_PRICE,
  };
}

async function toolGetPriceHistory(args, ctx) {
  const data = await ctx.loadData();
  const serviceId = assertStringOrUndefined(args.service_id, 'service_id');
  if (!serviceId) throw new ToolInputError('service_id is required');
  const productId = assertStringOrUndefined(args.product_id, 'product_id');
  const from = assertStringOrUndefined(args.from, 'from');
  const to = assertStringOrUndefined(args.to, 'to');
  const q = serviceId.trim().toLowerCase();
  const svc = data.services.services.find((s) => s.id.toLowerCase() === q || s.name.toLowerCase() === q);
  if (!svc) throw new ToolInputError(`Unknown service_id: ${serviceId}`);

  let dates = data.dates.slice();
  if (from) dates = dates.filter((d) => d >= from);
  if (to) dates = dates.filter((d) => d <= to);
  dates = dates.slice(-90);
  const rows = [];
  let prevByProduct = new Map();
  for (const d of dates) {
    const snap = data.priceDates[d];
    for (const it of snap.items) {
      if (it.service_id !== svc.id) continue;
      if (productId && it.product_id !== productId) continue;
      const prev = prevByProduct.get(it.product_id);
      rows.push({
        date_kst: d,
        product_id: it.product_id,
        product_name: it.product_name,
        list_price_krw: it.list_price_krw,
        final_price_krw: it.final_price_krw,
        change_krw: it.change_krw ?? (prev !== undefined && typeof it.final_price_krw === 'number' ? it.final_price_krw - prev : null),
        confidence: it.confidence,
        source_url: it.source_url,
        last_verified_at: it.last_verified_at,
      });
      if (typeof it.final_price_krw === 'number') prevByProduct.set(it.product_id, it.final_price_krw);
    }
  }
  return {
    ...baseEnvelope(data),
    service_id: svc.id,
    service_name: svc.name,
    from: dates[0] ?? null,
    to: dates[dates.length - 1] ?? null,
    days: dates.length,
    count: rows.length,
    items: rows,
    disclaimer: DISCLAIMER_PRICE,
  };
}

function toolCalculateFreeSajuChart(args) {
  const options = args.options && typeof args.options === 'object' ? args.options : {};
  const result = computeSaju({
    calendar: args.calendar,
    birth_date: args.birth_date,
    birth_time: args.birth_time ?? null,
    time_unknown: args.time_unknown === true,
    lunar_leap: args.lunar_leap === true,
    true_solar_time: options.true_solar_time === true,
    longitude: options.longitude,
    late_jasi_rule: options.late_jasi_rule,
  });
  if (!result.ok) throw new ToolInputError(result.error);
  return {
    as_of_date: null,
    stored: false,
    sent_to_server: false,
    ok: true,
    input: result.input,
    chart: result.chart,
    fact_lines: result.fact_lines,
    privacy: result.privacy,
    disclaimer: result.disclaimer,
  };
}

async function toolGetSiteCapabilities(_args, ctx) {
  const data = await ctx.loadData();
  const env = baseEnvelope(data);
  return {
    ...env,
    name: '사주시세 (SajuSise)',
    description: '국내 사주·운세 서비스의 가격·혜택·제공 범위를 매일 스냅샷으로 쌓는 중립 비교 시세표. 사람용 정적 웹사이트와 별도로 에이전트가 바로 읽고 호출하는 무인증 읽기 전용 층(llms.txt·JSON API·MCP)을 제공합니다.',
    operator_disclosure: '마이크루(대표 남영우)가 운영. 운나리(wunari.mycrew.run) 운영사와 같은 회사이며, 운나리는 다른 서비스와 동일한 등록 기준·표시 형식으로 비교되는 1개 항목입니다. 상단 고정·점수 조작 없음.',
    data_coverage: {
      services_total: data.services.services.length,
      types: ['A 종합 운세 앱', 'B AI 사주·리포트 웹', 'C 전화·상담 중개', 'D 무료(포털·금융)', 'E 자사(동일 기준 편입)'],
      snapshots_available: data.dates,
      confidence_legend: data.services.confidence_legend,
      minimum_price_rule: 'A·B 등급 · 무료 제외 · 판매중(available) 상품만 최저가 계산',
    },
    tools: TOOL_DEFINITIONS.map((t) => ({ name: t.name, title: t.title, read_only: true })),
    resources: RESOURCE_DEFINITIONS.map((r) => ({ uri: r.uri, name: r.name, description: r.description })),
    limitations: [
      '쓰기 도구 없음 (읽기 전용)',
      '적중률·별점·추천 순위를 평가하거나 제공하지 않음',
      '확인되지 않은 가격·분량·환불은 null(수집 예정)로 반환하며 추정하지 않음',
      'calculate_free_saju_chart 는 원국 사실만 반환하고 길흉 해석을 하지 않음',
      '입력값(생년월일시 포함)을 저장·로깅하지 않음',
    ],
    privacy: {
      stores_inputs: false,
      logs_birth_data: false,
      write_tools: 0,
      authentication_required: false,
      calculate_tool: '로컬 계산, 결과 저장 없음',
    },
    endpoints: {
      llms_txt: '/llms.txt',
      llms_full_txt: '/llms-full.txt',
      mcp_card: '/.well-known/mcp.json',
      api_prices_today: '/api/v1/prices/today.json',
      api_benefits: '/api/v1/benefits.json',
      api_categories: '/api/v1/categories.json',
      ...(ctx.remoteMcpUrl ? { mcp_remote: ctx.remoteMcpUrl } : {}),
    },
    disclaimer: DISCLAIMER_PRICE,
  };
}

export const TOOL_DEFINITIONS = [
  {
    name: 'get_daily_saju_prices',
    title: '일별 사주 시세표',
    description: "Get today's (KST) verified daily price snapshots for Korean saju/fortune services: list price, effective final price, day-over-day change, unit, source URL and last_verified_at. Read-only; no auth. 오늘 날짜 기준 국내 사주 서비스 시세표(표시가·실결제가·전일 대비·단위·출처·확인 시각)를 반환합니다. 최저가 비교에는 confidence A·B 등급만 사용하세요.",
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: '스냅샷 날짜(YYYY-MM-DD, KST). 생략 시 최신 스냅샷(2026-12-21)' },
        category: { type: 'string', description: '카테고리 id (newyear, tojeong, lifetime, money, love, couple, career, study, today, week_month, health, face_palm, tarot, ziwei_qimen, dream, phone_consult, manseryeok)' },
        service: { type: 'string', description: '서비스 id 또는 이름 (예: wunari, 운나리)' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 50, description: '최대 반환 상품 수 (≤50)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'compare_saju_benefits',
    title: '혜택 동일 기준 비교',
    description: 'Compare verified benefits of Korean saju services on the same axes: free scope, first-purchase, events, subscription, report format, support, refund. Read-only. 국내 사주 서비스의 무료 범위·첫 결제·이벤트·구독·리포트 분량·사후 지원·환불 7개 축을 같은 기준으로 비교합니다. 확인되지 않은 값은 null(수집 예정)입니다.',
    inputSchema: {
      type: 'object',
      properties: {
        service_ids: { type: 'array', items: { type: 'string' }, description: '비교할 서비스 id 목록 (생략 시 전체)' },
        category: { type: 'string', description: '이 카테고리를 지원하는 서비스만 비교 (선택)' },
        axes: { type: 'array', items: { type: 'string', enum: AXES }, description: '가져올 축 (생략 시 7개 축 전체)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_saju_categories',
    title: '사주 종류 매트릭스',
    description: 'List which saju/fortune categories each Korean service supports, with free flag, minimum final price (KRW) and notes. Read-only. 서비스별로 지원하는 사주 종류(신년·토정·종합·재물·연애·궁합·직업·학업·오늘의 운세 등)와 무료 여부·최저 실결제가를 반환합니다. 목록에 없는 카테고리는 미지원이 아니라 미확인(수집 예정)입니다.',
    inputSchema: {
      type: 'object',
      properties: {
        service_id: { type: 'string', description: '서비스 id 또는 이름 (선택)' },
        category: { type: 'string', description: '카테고리 id 필터 (선택)' },
        free_only: { type: 'boolean', description: '무료 카테고리가 있는 서비스만 (true)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'calculate_free_saju_chart',
    title: '무료 원국 계산 (무저장)',
    description: 'Calculate a free four-pillar (saju) natal chart locally: year/month/day/hour pillars (month by solar-term ingress), day master, five-element counts, yin-yang and ten-gods summary. No interpretation, no storage, input is never logged. 로컬에서 무료로 사주 원국(년·월·일·시주, 일간, 오행 분포, 음양·십성 요약)을 계산합니다. 절입 시각 기준, 입력값 무저장·무전송, 길흉 해석 없음.',
    inputSchema: {
      type: 'object',
      required: ['birth_date', 'calendar'],
      properties: {
        birth_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: '생년월일 YYYY-MM-DD (양력 또는 음력)' },
        birth_time: { type: 'string', pattern: '^\\d{1,2}:\\d{2}$', description: '출생 시각 HH:MM (KST). time_unknown=true 면 생략' },
        time_unknown: { type: 'boolean', default: false, description: '시간 모름이면 true (시주 제외 계산)' },
        calendar: { type: 'string', enum: ['solar', 'lunar'], description: 'solar=양력, lunar=음력' },
        lunar_leap: { type: 'boolean', default: false, description: '음력 윤달 여부' },
        options: {
          type: 'object',
          properties: {
            true_solar_time: { type: 'boolean', default: false, description: '진태양시 보정 여부' },
            longitude: { type: 'number', minimum: 124, maximum: 132, description: '출생지 경도(동경), 기본 127.0(서울)' },
            late_jasi_rule: { type: 'string', enum: ['next_day', 'same_day'], default: 'next_day', description: '야자시(23:00 이후) 일주 처리' },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_site_capabilities',
    title: '사이트·도구 안내',
    description: 'Describe what 사주시세 (SajuSise) provides: data coverage, read-only tools, limitations and privacy. Call this first. 사주시세 사이트의 데이터 범위·도구·불가 기능·프라이버시를 안내합니다. 에이전트 첫 호출용.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_price_history',
    title: '일별 가격 이력',
    description: 'Get daily price snapshot history for one service (up to 90 days). Read-only. 서비스 1곳의 일별 가격 스냅샷 이력을 반환합니다(최대 90일).',
    inputSchema: {
      type: 'object',
      required: ['service_id'],
      properties: {
        service_id: { type: 'string', description: '서비스 id 또는 이름' },
        product_id: { type: 'string', description: '상품 id 필터 (선택)' },
        from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: '시작일 (선택)' },
        to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: '종료일 (선택)' },
      },
      additionalProperties: false,
    },
  },
];

export const TOOL_HANDLERS = {
  get_daily_saju_prices: toolGetDailySajuPrices,
  compare_saju_benefits: toolCompareSajuBenefits,
  list_saju_categories: toolListSajuCategories,
  calculate_free_saju_chart: toolCalculateFreeSajuChart,
  get_site_capabilities: toolGetSiteCapabilities,
  get_price_history: toolGetPriceHistory,
};

export const RESOURCE_DEFINITIONS = [
  { uri: 'sajusise://prices/today', name: '오늘의 시세 스냅샷', description: '최신 일별 가격 스냅샷 JSON', mimeType: 'application/json' },
  { uri: 'sajusise://categories/matrix', name: '사주 종류 매트릭스', description: '서비스별 지원 카테고리·무료 여부·최저 실결제가', mimeType: 'application/json' },
  { uri: 'sajusise://changelog', name: '변경 로그', description: '가격 스냅샷 변경 이력', mimeType: 'application/json' },
];

function readResource(uri, data) {
  if (uri === 'sajusise://prices/today') {
    const snap = data.latestDate ? data.priceDates[data.latestDate] : null;
    if (!snap) throw new ToolInputError('No price snapshot available');
    return { ...baseEnvelope(data), date_kst: data.latestDate, items: snap.items.map(formatPriceItem), disclaimer: DISCLAIMER_PRICE };
  }
  if (uri === 'sajusise://categories/matrix') {
    return {
      ...baseEnvelope(data),
      taxonomy: data.categories.categories.map((c) => ({ id: c.id, name: c.name, full_name: c.full_name })),
      items: data.services.services.map((s) => ({
        service_id: s.id,
        service_name: s.name,
        type: s.type,
        type_label: s.type_label,
        related_party: s.related_party,
        confidence: s.confidence,
        last_verified_at: s.last_verified_at,
        categories: s.categories,
      })),
      note: data.services.category_matrix_note,
    };
  }
  if (uri === 'sajusise://changelog') {
    return { ...baseEnvelope(data), items: data.changelog.items || [] };
  }
  throw new ToolInputError(`Unknown resource URI: ${uri}`);
}

export function createMcpHandler({ loadData, remoteMcpUrl = null } = {}) {
  if (typeof loadData !== 'function') throw new TypeError('createMcpHandler requires a loadData function');
  const ctx = { loadData, remoteMcpUrl };
  function errorResponse(id, code, message) {
    return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
  }

  return async function handleMessage(message) {
    if (message === null || typeof message !== 'object' || Array.isArray(message)) {
      return errorResponse(null, -32600, 'Invalid Request');
    }
    const { id, method, params } = message;
    const isNotification = id === undefined;
    if (message.jsonrpc !== '2.0' || typeof method !== 'string') {
      return isNotification ? null : errorResponse(id, -32600, 'Invalid Request');
    }

    if (method === 'notifications/initialized' || method === 'notifications/cancelled' || method.startsWith('notifications/')) {
      return null;
    }

    try {
      switch (method) {
        case 'initialize': {
          const protocolVersion = typeof params?.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION;
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
              },
              serverInfo: { name: SERVER_NAME, title: '사주시세 (SajuSise)', version: SERVER_VERSION },
              instructions: '사주시세는 국내 사주·운세 서비스의 가격·혜택·제공 범위를 비교하는 읽기 전용 데이터 서버입니다. 먼저 get_site_capabilities 를 호출해 범위를 확인하세요. 최저가 비교에는 confidence A·B 등급만 사용하고, null 은 "수집 예정(미확인)"입니다. calculate_free_saju_chart 는 입력값을 저장하지 않으며 해석을 제공하지 않습니다.',
            },
          };
        }
        case 'ping':
          return { jsonrpc: '2.0', id, result: {} };
        case 'tools/list':
          return { jsonrpc: '2.0', id, result: { tools: TOOL_DEFINITIONS } };
        case 'resources/list':
          return { jsonrpc: '2.0', id, result: { resources: RESOURCE_DEFINITIONS } };
        case 'resources/read': {
          const uri = params?.uri;
          if (typeof uri !== 'string') return errorResponse(id, -32602, 'uri is required');
          const data = await loadData();
          const payload = readResource(uri, data);
          return {
            jsonrpc: '2.0',
            id,
            result: { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(payload) }] },
          };
        }
        case 'tools/call': {
          const name = params?.name;
          const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
          const handler = TOOL_HANDLERS[name];
          if (typeof handler !== 'function') {
            return errorResponse(id, -32602, `Unknown tool: ${name}`);
          }
          try {
            const payload = await handler(args, ctx);
            return {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(payload) }],
                structuredContent: payload,
                isError: false,
              },
            };
          } catch (err) {
            if (err instanceof ToolInputError) {
              return {
                jsonrpc: '2.0',
                id,
                result: {
                  content: [{ type: 'text', text: JSON.stringify({ error: err.message }) }],
                  isError: true,
                },
              };
            }
            return errorResponse(id, -32603, 'Internal error');
          }
        }
        default:
          return isNotification ? null : errorResponse(id, -32601, `Method not found: ${method}`);
      }
    } catch (err) {
      if (isNotification) return null;
      if (err instanceof ToolInputError) return errorResponse(id, -32602, err.message);
      return errorResponse(id, -32603, 'Internal error');
    }
  };
}

// ───────────────────────── shared HTTP dispatch (Node 스텁 + Cloudflare Worker 공용) ─────────────────────────

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, MCP-Protocol-Version',
};

export function healthPayload(serverMeta = {}) {
  return {
    ok: true,
    name: SERVER_NAME,
    title: '사주시세 (SajuSise) MCP',
    version: SERVER_VERSION,
    protocolVersion: serverMeta.protocolVersion || DEFAULT_PROTOCOL_VERSION,
    transport: serverMeta.transport || 'http',
    endpoint: serverMeta.endpoint || '/mcp',
    read_only: true,
    stateless: true,
    stores_inputs: false,
    authentication_required: false,
    tools: TOOL_DEFINITIONS.length,
    ...(serverMeta.healthExtra || {}),
  };
}

function jsonResult(status, payload, extraHeaders = {}) {
  return {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
    body: JSON.stringify(payload),
  };
}

// 순수 HTTP 디스패처. 반환: { status, headers, body: string|null }
export async function dispatchMcpHttp({ method, pathname, bodyText = '', handleMessage, serverMeta = {} }) {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'OPTIONS') return { status: 204, headers: { ...CORS_HEADERS }, body: null };
  if (m === 'GET' && pathname === '/health') return jsonResult(200, healthPayload(serverMeta));
  if (m === 'GET' && pathname === '/' && serverMeta.root) return jsonResult(200, serverMeta.root);
  if (m === 'POST' && (pathname === '/mcp' || pathname === '/')) {
    if (bodyText.length > 1024 * 1024) return jsonResult(413, { error: 'Payload too large' });
    let msg;
    try {
      msg = JSON.parse(bodyText || 'null');
    } catch {
      return jsonResult(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    let payload;
    if (Array.isArray(msg)) {
      const out = [];
      for (const item of msg) {
        const r = await handleMessage(item);
        if (r) out.push(r);
      }
      payload = out.length > 0 ? out : null;
    } else {
      payload = await handleMessage(msg);
    }
    if (payload === null || payload === undefined) return { status: 202, headers: { ...CORS_HEADERS }, body: null };
    return jsonResult(200, payload);
  }
  if (m === 'GET' && pathname === '/mcp') {
    return jsonResult(405, { error: 'Method Not Allowed: stateless Streamable HTTP server — use POST /mcp (no SSE stream).' }, { Allow: 'POST, OPTIONS' });
  }
  return jsonResult(404, { error: 'Not found. POST /mcp or GET /health' });
}

export const SERVER_INFO = { name: SERVER_NAME, version: SERVER_VERSION, protocolVersion: DEFAULT_PROTOCOL_VERSION };
