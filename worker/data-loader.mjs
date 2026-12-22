// 사주시세 원격 MCP Worker — 데이터 로더
// https://sajusise.pages.dev/api/v1/*.json 을 fetch(엣지 캐시 TTL 300s + isolate 메모리 60s)로 읽어
// mcp/core.mjs 의 loadData() 모델 { services, categories, changelog, priceDates, dates, latestDate } 로 변환한다.
// 일일 스냅샷이 Pages에 배포되면(meta.json counts.snapshot_dates) 별도 재배포 없이 자동 반영된다.

const API_PATH = '/api/v1';
const DEFAULT_TTL_SECONDS = 300;
const DEFAULT_MEMORY_TTL_MS = 60 * 1000;
const DEFAULT_STALE_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;

async function fetchJson(url, { fetchImpl, edgeCache, waitUntil, ttlSeconds }) {
  const cacheKey = new Request(url, { method: 'GET' });
  if (edgeCache) {
    try {
      const hit = await edgeCache.match(cacheKey);
      if (hit) return await hit.json();
    } catch { /* 캐시 읽기 실패는 무시하고 업스트림에서 읽는다 */ }
  }
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: { accept: 'application/json', 'user-agent': 'sajusise-mcp-worker/1.0' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res || !res.ok) throw new Error(`upstream ${url} -> ${res ? res.status : 'no response'}`);
  const text = await res.text();
  const parsed = JSON.parse(text);
  if (edgeCache) {
    try {
      const cacheable = new Response(text, {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${ttlSeconds}` },
      });
      const put = edgeCache.put(cacheKey, cacheable);
      if (typeof waitUntil === 'function') waitUntil(put);
      else await put;
    } catch { /* 캐시 쓰기는 최선 노력 */ }
  }
  return parsed;
}

// API v1 JSON(공개 산출물) → mcp/core.mjs 가 기대하는 data/ 모델로 변환
export function modelFromApi({ meta, services, categories, changelog, today, histories = [] }) {
  if (!services || !Array.isArray(services.items)) throw new Error('services.json: items missing');
  if (!categories || !Array.isArray(categories.taxonomy)) throw new Error('categories.json: taxonomy missing');
  if (!today || !Array.isArray(today.items)) throw new Error('today.json: items missing');

  const latestFromToday = today.date_kst || today.as_of_date || meta?.as_of_date || null;
  const declared = Array.isArray(meta?.counts?.snapshot_dates) ? meta.counts.snapshot_dates : [];
  const dateSet = new Set(declared.filter((d) => typeof d === 'string'));
  if (latestFromToday) dateSet.add(latestFromToday);

  const priceDates = {};
  priceDates[latestFromToday] = {
    schema_version: today.schema_version ?? '1.0',
    date_kst: latestFromToday,
    generated_at: today.generated_at ?? meta?.generated_at ?? null,
    data_version: today.data_version ?? meta?.data_version ?? 'unknown',
    prev_date_kst: today.prev_date_kst ?? null,
    history_note: today.history_note ?? null,
    items: today.items,
  };

  // 최신 외의 날짜(향후 누적분)는 서비스별 history JSON 에서 date_kst 로 모아 복원한다.
  const otherDates = [...dateSet].filter((d) => d && d !== latestFromToday).sort();
  if (otherDates.length > 0) {
    const wanted = new Set(otherDates);
    const byDate = {};
    for (const hf of histories) {
      for (const it of (hf && Array.isArray(hf.items) ? hf.items : [])) {
        if (!it || !wanted.has(it.date_kst)) continue;
        if (!byDate[it.date_kst]) byDate[it.date_kst] = [];
        byDate[it.date_kst].push(it);
      }
    }
    for (const d of otherDates) {
      if (!byDate[d] || byDate[d].length === 0) continue;
      priceDates[d] = {
        schema_version: '1.0',
        date_kst: d,
        generated_at: meta?.generated_at ?? null,
        data_version: meta?.data_version ?? 'unknown',
        prev_date_kst: null,
        history_note: null,
        items: byDate[d],
      };
    }
  }

  const dates = Object.keys(priceDates).sort();
  const latestDate = dates[dates.length - 1] ?? null;

  return {
    services: {
      schema_version: services.schema_version ?? '1.0',
      date_kst: services.as_of_date ?? latestDate,
      generated_at: services.generated_at ?? meta?.generated_at ?? null,
      data_version: services.data_version ?? meta?.data_version ?? 'unknown',
      source_policy: services.source_policy ?? null,
      confidence_legend: services.confidence_legend ?? meta?.confidence_legend ?? null,
      category_matrix_note: services.services_note ?? categories.note ?? null,
      services: services.items,
    },
    categories: {
      schema_version: categories.schema_version ?? '1.0',
      date_kst: categories.as_of_date ?? latestDate,
      generated_at: categories.generated_at ?? meta?.generated_at ?? null,
      data_version: categories.data_version ?? meta?.data_version ?? 'unknown',
      note: categories.note ?? null,
      categories: categories.taxonomy,
    },
    changelog: {
      schema_version: changelog?.schema_version ?? '1.0',
      date_kst: changelog?.as_of_date ?? latestDate,
      generated_at: changelog?.generated_at ?? null,
      data_version: changelog?.data_version ?? meta?.data_version ?? 'unknown',
      items: (changelog && Array.isArray(changelog.items)) ? changelog.items : [],
    },
    priceDates,
    dates,
    latestDate,
  };
}

export async function fetchDataModel({ siteUrl = 'https://sajusise.pages.dev', fetchImpl = (...a) => fetch(...a), edgeCache = null, waitUntil = null, ttlSeconds = DEFAULT_TTL_SECONDS } = {}) {
  const base = String(siteUrl).replace(/\/+$/, '') + API_PATH;
  const opts = { fetchImpl, edgeCache, waitUntil, ttlSeconds };
  const [meta, services, categories, changelog, today] = await Promise.all([
    fetchJson(`${base}/meta.json`, opts),
    fetchJson(`${base}/services.json`, opts),
    fetchJson(`${base}/categories.json`, opts),
    fetchJson(`${base}/changelog.json`, opts),
    fetchJson(`${base}/prices/today.json`, opts),
  ]);

  const latest = today.date_kst || meta?.as_of_date || null;
  const declared = Array.isArray(meta?.counts?.snapshot_dates) ? meta.counts.snapshot_dates : [];
  const otherDates = [...new Set(declared.filter((d) => typeof d === 'string'))].filter((d) => d !== latest).sort();

  let histories = [];
  if (otherDates.length > 0) {
    const ids = (services.items || []).map((s) => s.id).filter(Boolean);
    histories = (await Promise.all(ids.map((id) => fetchJson(`${base}/prices/history/${encodeURIComponent(id)}.json`, opts).catch(() => null)))).filter(Boolean);
  }
  return modelFromApi({ meta, services, categories, changelog, today, histories });
}

// isolate 메모리 캐시(TTL 60s) + 업스트림 장애 시 최근 성공 데이터 재사용(최대 6시간).
// memory 객체({ at, data, inflight })를 넘기면 여러 요청/로더 인스턴스가 같은 메모리 캐시를 공유한다.
export function createDataLoader({
  siteUrl = 'https://sajusise.pages.dev',
  fetchImpl = (...a) => fetch(...a),
  edgeCache = null,
  waitUntil = null,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  memoryTtlMs = DEFAULT_MEMORY_TTL_MS,
  staleTtlMs = DEFAULT_STALE_TTL_MS,
  now = () => Date.now(),
  memory = { at: 0, data: null, inflight: null },
} = {}) {
  return async function loadData() {
    if (memory.data && now() - memory.at <= memoryTtlMs) return memory.data;
    if (memory.inflight) return memory.inflight;
    memory.inflight = (async () => {
      try {
        const data = await fetchDataModel({ siteUrl, fetchImpl, edgeCache, waitUntil, ttlSeconds });
        memory.at = now();
        memory.data = data;
        return data;
      } catch (err) {
        if (memory.data && now() - memory.at <= staleTtlMs) return memory.data;
        throw err;
      } finally {
        memory.inflight = null;
      }
    })();
    return memory.inflight;
  };
}
