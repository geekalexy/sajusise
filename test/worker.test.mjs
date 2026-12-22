// 사주시세 원격 HTTP MCP Worker 테스트 — 외부 의존성 없음
// 로컬 정적 서버가 public/ 를 sajusise.pages.dev 대신 서빙하고, worker.fetch() 를 직접 호출한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve, extname, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import worker from '../worker/index.mjs';
import { createMcpHandler as createCoreHandler, TOOL_DEFINITIONS } from '../mcp/core.mjs';
import { loadData } from '../mcp/server.mjs';
import { modelFromApi, createDataLoader } from '../worker/data-loader.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = join(ROOT, 'public');
const BUNDLE_PATH = join(ROOT, 'worker', 'dist', 'sajusise-mcp-worker.mjs');
const PRICES_DIR = join(ROOT, 'data', 'prices');
// 기준일·스냅샷은 data/prices/ 최신 파일에서 동적으로 읽는다(일일 스냅샷 자동화 대응).
const SNAPSHOT_FILES = readdirSync(PRICES_DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
const SNAPSHOT_DATES = SNAPSHOT_FILES.map((f) => f.slice(0, 10));
const LATEST_DATE = SNAPSHOT_DATES[SNAPSHOT_DATES.length - 1];
const LATEST_SNAP = JSON.parse(readFileSync(join(PRICES_DIR, `${LATEST_DATE}.json`), 'utf8'));
const ALL_SNAPS = SNAPSHOT_FILES.map((f) => JSON.parse(readFileSync(join(PRICES_DIR, f), 'utf8')));

const MIME = { '.json': 'application/json; charset=utf-8', '.html': 'text/html; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };

async function startStaticSite(publicDir = PUBLIC_DIR, stats = { requests: 0 }) {
  const server = createServer(async (req, res) => {
    stats.requests += 1;
    const url = new URL(req.url || '/', 'http://localhost');
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    if (rel.includes('..')) {
      res.writeHead(403);
      res.end();
      return;
    }
    const file = join(publicDir, rel);
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Access-Control-Allow-Origin': '*' });
      res.end(body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not found' }));
    }
  });
  await new Promise((resolveReady) => server.listen(0, '127.0.0.1', resolveReady));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}`, stats };
}

let site;
let env;
let reqId = 1;

test.before(async () => {
  site = await startStaticSite();
  env = { SAJUSISE_SITE_URL: site.base };
});

test.after(async () => {
  await new Promise((r) => site.server.close(r));
});

async function callWorker(method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json';
  }
  const req = new Request(`https://sajusise-mcp.example.workers.dev${path}`, init);
  const res = await (worker.fetch ? worker : worker.default).fetch(req, env, { waitUntil() {} });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { res, text, json };
}

function rpc(method, params) {
  return { jsonrpc: '2.0', id: reqId++, method, params };
}

test('Worker: GET /health · GET / · OPTIONS CORS preflight', async () => {
  const health = await callWorker('GET', '/health');
  assert.equal(health.res.status, 200);
  assert.equal(health.res.headers.get('access-control-allow-origin'), '*');
  assert.equal(health.json.ok, true);
  assert.equal(health.json.name, 'sajusise');
  assert.equal(health.json.read_only, true);
  assert.equal(health.json.tools, 6);
  assert.equal(health.json.transport.includes('cloudflare-worker'), true);
  assert.equal(health.json.endpoint, 'https://sajusise-mcp.example.workers.dev/mcp');

  const root = await callWorker('GET', '/');
  assert.equal(root.res.status, 200);
  assert.equal(root.json.ok, true);
  assert.equal(root.json.endpoint, 'https://sajusise-mcp.example.workers.dev/mcp');
  assert.deepEqual(root.json.tools, TOOL_DEFINITIONS.map((t) => t.name));

  const pre = await callWorker('OPTIONS', '/mcp');
  assert.equal(pre.res.status, 204);
  assert.equal(pre.res.headers.get('access-control-allow-origin'), '*');
  assert.ok(pre.res.headers.get('access-control-allow-methods').includes('POST'));
  assert.ok(pre.res.headers.get('access-control-allow-headers').includes('Content-Type'));
});

test('Worker: initialize → notifications/initialized(202) → ping → tools/list', async () => {
  const init = await callWorker('POST', '/mcp', rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'worker-test', version: '1' } }));
  assert.equal(init.res.status, 200);
  assert.equal(init.res.headers.get('access-control-allow-origin'), '*');
  assert.equal(init.json.result.serverInfo.name, 'sajusise');
  assert.equal(init.json.result.protocolVersion, '2025-06-18');
  assert.ok(init.json.result.capabilities.tools);

  const note = await callWorker('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
  assert.equal(note.res.status, 202);
  assert.equal(note.text, '');

  const ping = await callWorker('POST', '/mcp', rpc('ping', {}));
  assert.deepEqual(ping.json.result, {});

  const list = await callWorker('POST', '/mcp', rpc('tools/list', {}));
  const tools = list.json.result.tools;
  assert.deepEqual(tools.map((t) => t.name), TOOL_DEFINITIONS.map((t) => t.name));
  assert.equal(tools.length, 6);
  const chart = tools.find((t) => t.name === 'calculate_free_saju_chart');
  assert.deepEqual(chart.inputSchema.required, ['birth_date', 'calendar']);
});

test('Worker: 모든 tools/call 6개 — 실제 데이터 반환', async () => {
  const call = async (name, args = {}) => {
    const r = await callWorker('POST', '/mcp', rpc('tools/call', { name, arguments: args }));
    assert.equal(r.res.status, 200);
    assert.equal(r.json.error, undefined, `${name}: ${JSON.stringify(r.json.error)}`);
    assert.equal(r.json.result.isError, false, `${name}: ${r.json.result?.content?.[0]?.text}`);
    const payload = JSON.parse(r.json.result.content[0].text);
    assert.deepEqual(payload, r.json.result.structuredContent);
    return payload;
  };

  const prices = await call('get_daily_saju_prices', { limit: 50 });
  assert.equal(prices.as_of_date, LATEST_DATE);
  assert.equal(prices.total_items, LATEST_SNAP.items.length);
  assert.equal(prices.returned_items, Math.min(50, LATEST_SNAP.items.length));
  assert.equal(prices.lowest_price_ab.final_price_krw, 990);
  assert.equal(prices.lowest_price_ab.service_name, '명문사주');

  const ny = await call('get_daily_saju_prices', { category: 'newyear' });
  assert.ok(ny.items.length >= 4);
  assert.equal(ny.lowest_price_ab.final_price_krw, 12900);

  const benefits = await call('compare_saju_benefits', { service_ids: ['wunari', 'myeongmun', 'shinhanlife'] });
  assert.equal(benefits.count, 3);
  assert.equal(benefits.items.find((x) => x.service_id === 'wunari').related_party, true);

  const cats = await call('list_saju_categories', {});
  assert.equal(cats.count, 12);

  const chart = await call('calculate_free_saju_chart', { calendar: 'solar', birth_date: '2024-02-10', birth_time: '12:00' });
  assert.equal(chart.stored, false);
  assert.equal(chart.sent_to_server, false);
  assert.equal(chart.chart.year_pillar, '甲辰');
  assert.equal(chart.chart.month_pillar, '丙寅');
  assert.equal(chart.chart.day_pillar, '甲辰');
  assert.equal(chart.chart.hour_pillar, '庚午');

  const cap = await call('get_site_capabilities', {});
  assert.equal(cap.data_coverage.services_total, 12);
  assert.equal(cap.endpoints.mcp_remote, 'https://sajusise-mcp.example.workers.dev/mcp');

  const hist = await call('get_price_history', { service_id: 'wunari' });
  assert.equal(hist.days, SNAPSHOT_DATES.length);
  assert.equal(hist.count, ALL_SNAPS.reduce((n, s) => n + s.items.filter((it) => it.service_id === 'wunari').length, 0));

  const bad = await callWorker('POST', '/mcp', rpc('tools/call', { name: 'get_daily_saju_prices', arguments: { date: '2020-01-01' } }));
  assert.equal(bad.json.result.isError, true);
  const unknown = await callWorker('POST', '/mcp', rpc('tools/call', { name: 'drop_tables', arguments: {} }));
  assert.equal(unknown.json.error.code, -32602);
});

test('Worker: Node 코어 핸들러(data/ 파일)와 도구 출력 완전 동치', async () => {
  const nodeHandler = createCoreHandler({ loadData: async () => loadData() });
  const nodeCall = async (id, name, args) => nodeHandler({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  const workerCall = async (id, name, args) => {
    const r = await callWorker('POST', '/mcp', { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    return r.json;
  };
  const cases = [
    ['get_daily_saju_prices', { limit: 50 }],
    ['get_daily_saju_prices', { category: 'newyear' }],
    ['get_daily_saju_prices', { service: '운나리' }],
    ['compare_saju_benefits', {}],
    ['compare_saju_benefits', { service_ids: ['wunari', 'hellobot'], axes: ['free_scope', 'refund'] }],
    ['list_saju_categories', { free_only: true }],
    ['list_saju_categories', { service_id: 'wunari' }],
    ['calculate_free_saju_chart', { calendar: 'lunar', birth_date: '2024-01-01', birth_time: '12:00' }],
    ['calculate_free_saju_chart', { calendar: 'solar', birth_date: '1990-05-15', birth_time: '10:00', options: { true_solar_time: true, longitude: 127, late_jasi_rule: 'same_day' } }],
    ['get_price_history', { service_id: 'wunari' }],
    ['get_site_capabilities', {}],
  ];
  for (const [name, args] of cases) {
    const a = await nodeCall(7, name, args);
    const b = await workerCall(7, name, args);
    if (name === 'get_site_capabilities') {
      assert.equal(b.result.structuredContent.endpoints.mcp_remote, 'https://sajusise-mcp.example.workers.dev/mcp');
      delete b.result.structuredContent.endpoints.mcp_remote;
      assert.deepEqual(b.result.structuredContent, a.result.structuredContent);
      const bt = JSON.parse(b.result.content[0].text); delete bt.endpoints.mcp_remote;
      assert.deepEqual(bt, JSON.parse(a.result.content[0].text));
    } else {
      assert.deepEqual(b.result.structuredContent, a.result.structuredContent, `${name} ${JSON.stringify(args)}`);
      assert.deepEqual(b.result.content[0].text, a.result.content[0].text, `${name} text`);
    }
  }
  // resources 도 동치
  const resList = await callWorker('POST', '/mcp', rpc('resources/list', {}));
  assert.deepEqual(resList.json.result.resources.map((r) => r.uri), ['sajusise://prices/today', 'sajusise://categories/matrix', 'sajusise://changelog']);
  const resRead = await callWorker('POST', '/mcp', rpc('resources/read', { uri: 'sajusise://prices/today' }));
  const nodeRead = await nodeHandler({ jsonrpc: '2.0', id: 9, method: 'resources/read', params: { uri: 'sajusise://prices/today' } });
  assert.equal(JSON.parse(resRead.json.result.contents[0].text).items.length, LATEST_SNAP.items.length);
  assert.equal(resRead.json.result.contents[0].text.length, nodeRead.result.contents[0].text.length);
});

test('Worker: 메서드/경로 오류 처리 (GET /mcp 405, 404, 400, unknown method)', async () => {
  const getMcp = await callWorker('GET', '/mcp');
  assert.equal(getMcp.res.status, 405);
  assert.ok(getMcp.res.headers.get('allow').includes('POST'));

  const nope = await callWorker('GET', '/nope');
  assert.equal(nope.res.status, 404);

  const parseErr = await callWorker('POST', '/mcp', '{not json');
  assert.equal(parseErr.res.status, 400);
  assert.equal(parseErr.json.error.code, -32700);

  const unknownMethod = await callWorker('POST', '/mcp', rpc('no/such/method', {}));
  assert.equal(unknownMethod.json.error.code, -32601);
});

test('데이터 로더: 엣지 캐시(TTL) · 메모리 캐시 · 업스트림 장애 시 스테일 폴백', async () => {
  const stats = { requests: 0 };
  const s = await startStaticSite(PUBLIC_DIR, stats);
  try {
    // 가짜 엣지 캐시 (Cache API 최소 흉내)
    const store = new Map();
    const fakeCache = {
      async match(req) { const v = store.get(req.url); return v ? new Response(v, { headers: { 'Content-Type': 'application/json' } }) : undefined; },
      async put(req, res) { store.set(req.url, await res.text()); },
    };
    const pending = [];
    const loader = createDataLoader({ siteUrl: s.base, edgeCache: fakeCache, waitUntil: (p) => pending.push(p), memoryTtlMs: 0, now: () => Date.now() });
    const a = await loader();
    await Promise.all(pending);
    assert.equal(a.latestDate, LATEST_DATE);
    assert.equal(a.dates.length, SNAPSHOT_DATES.length);
    assert.equal(a.services.services.length, 12);
    assert.equal(a.categories.categories.length, 19);
    assert.equal(a.priceDates[LATEST_DATE].items.length, LATEST_SNAP.items.length);
    const afterFirst = stats.requests;
    assert.ok(afterFirst >= 5);

    // 두 번째 로드: 엣지 캐시 히트 → 업스트림 재요청 없음
    pending.length = 0;
    const b = await loader();
    assert.equal(stats.requests, afterFirst);
    assert.deepEqual(b, a);

    // 업스트림 장애 + 캐시 비었을 때 스테일 메모리 폴백
    let fail = false;
    const mem = { at: 0, data: null, inflight: null };
    const loader2 = createDataLoader({
      siteUrl: s.base,
      fetchImpl: (...args) => (fail ? Promise.reject(new Error('upstream down')) : fetch(...args)),
      memoryTtlMs: 0,
      staleTtlMs: 60000,
      memory: mem,
    });
    const first = await loader2();
    assert.equal(first.latestDate, LATEST_DATE);
    fail = true;
    const stale = await loader2();
    assert.equal(stale.latestDate, LATEST_DATE);
    assert.equal(stale.priceDates[LATEST_DATE].items.length, LATEST_SNAP.items.length);
  } finally {
    await new Promise((r) => s.server.close(r));
  }
});

test('데이터 로더: 여러 날짜 스냅샷(history) 복원 모델', () => {
  const pick = (o) => JSON.parse(JSON.stringify(o));
  const svc = { schema_version: '1.0', as_of_date: '2026-12-22', data_version: '2026-12-22.1', generated_at: '2026-12-22T07:00:00+09:00', services_note: 'n', confidence_legend: [], source_policy: {}, items: [{ id: 'wunari' }, { id: 'hellobot' }] };
  const cat = { as_of_date: '2026-12-22', note: 'note', taxonomy: [{ id: 'newyear', name: '신년', full_name: '신년운세' }] };
  const meta = { as_of_date: '2026-12-22', generated_at: '2026-12-22T07:00:00+09:00', data_version: '2026-12-22.1', counts: { snapshot_dates: ['2026-12-21', '2026-12-22'] } };
  const today = { date_kst: '2026-12-22', prev_date_kst: '2026-12-21', history_note: null, generated_at: '2026-12-22T07:00:00+09:00', data_version: '2026-12-22.1', items: [{ service_id: 'wunari', product_id: 'p1', date_kst: '2026-12-22' }] };
  const ch = { items: [] };
  const histories = [{ items: [{ service_id: 'wunari', product_id: 'p1', date_kst: '2026-12-21', final_price_krw: 1000 }] }];
  const m = modelFromApi({ meta, services: pick(svc), categories: pick(cat), changelog: ch, today: pick(today), histories });
  assert.deepEqual(m.dates, ['2026-12-21', '2026-12-22']);
  assert.equal(m.latestDate, '2026-12-22');
  assert.equal(m.priceDates['2026-12-21'].items.length, 1);
  assert.equal(m.priceDates['2026-12-22'].prev_date_kst, '2026-12-21');
  assert.equal(m.services.category_matrix_note, 'n');
});

test('빌드 번들(worker/dist)도 동일하게 동작', { skip: !existsSync(BUNDLE_PATH) }, async () => {
  const mod = await import(pathToFileURL(BUNDLE_PATH).href + `?t=${Date.now()}`);
  const w = mod.default;
  const call = async (method, path, body) => {
    const init = { method, headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await w.fetch(new Request(`https://sajusise-mcp.example.workers.dev${path}`, init), env, { waitUntil() {} });
    return { status: res.status, json: await res.json() };
  };
  const health = await call('GET', '/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.tools, 6);
  const list = await call('POST', '/mcp', rpc('tools/list', {}));
  assert.equal(list.json.result.tools.length, 6);
  const prices = await call('POST', '/mcp', rpc('tools/call', { name: 'get_daily_saju_prices', arguments: { category: 'newyear' } }));
  const payload = JSON.parse(prices.json.result.content[0].text);
  assert.equal(payload.lowest_price_ab.final_price_krw, 12900);
  const chart = await call('POST', '/mcp', rpc('tools/call', { name: 'calculate_free_saju_chart', arguments: { calendar: 'solar', birth_date: '2024-02-10', birth_time: '12:00' } }));
  assert.equal(JSON.parse(chart.json.result.content[0].text).chart.day_pillar, '甲辰');
});
