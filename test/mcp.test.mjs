// 사주시세 MCP 서버 단위 테스트 (stdio + HTTP 스텁) — 외부 의존성 없음
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startHttpServer } from '../mcp/server.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(ROOT, 'data');
const PRICES_DIR = join(DATA_DIR, 'prices');
// 기준일·스냅샷은 data/prices/ 최신 파일에서 동적으로 읽는다(일일 스냅샷 자동화 대응).
const SNAPSHOT_FILES = readdirSync(PRICES_DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
const SNAPSHOT_DATES = SNAPSHOT_FILES.map((f) => f.slice(0, 10));
const LATEST_DATE = SNAPSHOT_DATES[SNAPSHOT_DATES.length - 1];
const LATEST_SNAP = JSON.parse(readFileSync(join(PRICES_DIR, `${LATEST_DATE}.json`), 'utf8'));
const PREV_DATE = LATEST_SNAP.prev_date_kst ?? null;
const ALL_SNAPS = SNAPSHOT_FILES.map((f) => JSON.parse(readFileSync(join(PRICES_DIR, f), 'utf8')));

function snapshotTree(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const full = join(d, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else out.push(`${full}:${st.size}:${st.mtimeMs}`);
    }
  };
  walk(dir);
  return out.join('\n');
}

class StdioClient {
  constructor() {
    this.proc = spawn(process.execPath, [join(ROOT, 'mcp/server.mjs')], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    this.pending = new Map();
    this.nextId = 1;
    this.stderr = '';
    this.proc.stderr.on('data', (chunk) => { this.stderr += chunk.toString(); });
    this.rl = createInterface({ input: this.proc.stdout });
    this.rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve: res } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        res(msg);
      }
    });
  }
  request(method, params, timeoutMs = 8000) {
    const id = this.nextId++;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => rejectReq(new Error(`timeout: ${method}`)), timeoutMs);
      this.pending.set(id, { resolve: (m) => { clearTimeout(timer); resolveReq(m); } });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  notify(method, params) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }
  async callTool(name, args = {}) {
    const res = await this.request('tools/call', { name, arguments: args });
    return res;
  }
  close() {
    try { this.proc.stdin.end(); } catch { /* noop */ }
    try { this.proc.kill(); } catch { /* noop */ }
  }
}

const client = new StdioClient();
const treeBefore = snapshotTree(DATA_DIR);

test.after(() => {
  client.close();
});

test('initialize 핸드셰이크', async () => {
  const res = await client.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'sajusise-test', version: '1.0.0' },
  });
  assert.equal(res.jsonrpc, '2.0');
  assert.equal(res.result.serverInfo.name, 'sajusise');
  assert.equal(res.result.protocolVersion, '2025-06-18');
  assert.ok(res.result.capabilities.tools);
  assert.ok(res.result.instructions.includes('읽기 전용'));
  client.notify('notifications/initialized', {});
  const ping = await client.request('ping', {});
  assert.deepEqual(ping.result, {});
});

test('tools/list: 필수 4도구 + 보조 2도구, 모두 읽기 전용 스키마', async () => {
  const res = await client.request('tools/list', {});
  const tools = res.result.tools;
  const names = tools.map((t) => t.name);
  for (const req of ['get_daily_saju_prices', 'compare_saju_benefits', 'list_saju_categories', 'calculate_free_saju_chart']) {
    assert.ok(names.includes(req), `missing tool: ${req}`);
  }
  assert.ok(names.includes('get_site_capabilities'));
  assert.ok(names.includes('get_price_history'));
  assert.equal(tools.length, 6);
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object');
    assert.ok(t.description.length > 20);
  }
  const priceTool = tools.find((t) => t.name === 'get_daily_saju_prices');
  assert.equal(priceTool.inputSchema.properties.limit.maximum, 50);
  const chartTool = tools.find((t) => t.name === 'calculate_free_saju_chart');
  assert.deepEqual(chartTool.inputSchema.required, ['birth_date', 'calendar']);
  // 쓰기 도구 없음
  for (const n of names) assert.ok(!/write|update|delete|create|set_/i.test(n), `write-like tool: ${n}`);
});

test('get_daily_saju_prices: 오늘 시세표와 최저가', async () => {
  const res = await client.callTool('get_daily_saju_prices', { limit: 50 });
  assert.equal(res.error, undefined);
  assert.equal(res.result.isError, false);
  const payload = JSON.parse(res.result.content[0].text);
  assert.deepEqual(payload, res.result.structuredContent);
  assert.equal(payload.as_of_date, LATEST_DATE);
  assert.equal(payload.date_kst, LATEST_DATE);
  assert.equal(payload.total_items, LATEST_SNAP.items.length);
  assert.equal(payload.returned_items, Math.min(50, LATEST_SNAP.items.length));
  // 최저가는 카테고리 있는 단건 리포트(one_time) · A·B · 판매중만 — 990원(명문사주 오늘 하루 정밀)
  assert.equal(payload.lowest_price_ab.final_price_krw, 990);
  assert.equal(payload.lowest_price_ab.service_name, '명문사주');
  assert.equal(payload.lowest_price_ab.product_id, 'myeongmun_today_990');
  assert.ok(payload.lowest_price_basis.includes('one_time'));
  assert.equal(payload.disclaimer.includes('변동'), true);
  for (const it of payload.items) {
    assert.ok(it.source_url.startsWith('https://'));
    assert.ok(['A', 'B', 'C'].includes(it.confidence));
    assert.ok(it.last_verified_at);
    assert.ok('final_price_krw' in it);
  }
  // 전일 대비: 첫 스냅샷이면 null, 이후 스냅샷이면 숫자(변동 0 포함)
  assert.equal(payload.prev_date_kst, PREV_DATE);
  if (PREV_DATE === null) assert.ok(payload.items.every((it) => it.change_krw === null));
  else assert.ok(payload.items.every((it) => typeof it.change_krw === 'number'));
});

test('get_daily_saju_prices: 필터(카테고리·서비스·limit) 동작', async () => {
  const nl = JSON.parse((await client.callTool('get_daily_saju_prices', { category: 'newyear' })).result.content[0].text);
  assert.ok(nl.items.length >= 4);
  assert.ok(nl.items.every((it) => it.category.includes('newyear')));
  assert.equal(nl.items[0].final_price_krw, 12900);
  assert.equal(nl.items[0].service_id, 'wunari');
  // 카테고리 필터에서도 최저가는 A·B·판매중만
  assert.equal(nl.lowest_price_ab.final_price_krw, 12900);

  const w = JSON.parse((await client.callTool('get_daily_saju_prices', { service: '운나리' })).result.content[0].text);
  assert.equal(w.total_items, 7);
  assert.ok(w.items.every((it) => it.service_id === 'wunari'));
  assert.ok(w.items.some((it) => it.availability === 'preparing'), '판매 준비중 상품이 그대로 노출되어야 함');

  const lim = JSON.parse((await client.callTool('get_daily_saju_prices', { limit: 3 })).result.content[0].text);
  assert.equal(lim.items.length, 3);
  const bad = await client.callTool('get_daily_saju_prices', { limit: 999 });
  assert.equal(JSON.parse(bad.result.content[0].text).returned_items, 50);

  const missing = await client.callTool('get_daily_saju_prices', { date: '2020-01-01' });
  assert.equal(missing.result.isError, true);
  assert.ok(JSON.parse(missing.result.content[0].text).error.includes('No price snapshot'));
});

test('compare_saju_benefits: 7축 동일 기준 + null(수집 예정) 유지', async () => {
  const res = await client.callTool('compare_saju_benefits', { service_ids: ['wunari', 'myeongmun', 'shinhanlife'] });
  const payload = JSON.parse(res.result.content[0].text);
  assert.equal(payload.count, 3);
  assert.deepEqual(payload.axes, ['free_scope', 'first_purchase', 'events', 'subscription', 'report_format', 'support', 'refund']);
  const w = payload.items.find((x) => x.service_id === 'wunari');
  assert.equal(w.related_party, true);
  assert.equal(w.confidence, 'A');
  assert.ok(w.benefits.events.lucky_pouch.includes('2027-01-31'));
  assert.equal(w.benefits.refund.summary, null);
  const m = payload.items.find((x) => x.service_id === 'myeongmun');
  assert.equal(m.benefits.report_format.chapters_summary, '3~30장(상품별)');
  const s = payload.items.find((x) => x.service_id === 'shinhanlife');
  assert.equal(s.time_unknown_supported, false);
  assert.equal(s.benefits.free_scope.free_today_fortune, true);

  // 축 선택
  const axesOnly = JSON.parse((await client.callTool('compare_saju_benefits', { service_ids: ['wunari'], axes: ['free_scope', 'refund'] })).result.content[0].text);
  assert.deepEqual(Object.keys(axesOnly.items[0].benefits).sort(), ['free_scope', 'refund']);
  const badAxis = await client.callTool('compare_saju_benefits', { axes: ['nope'] });
  assert.equal(badAxis.result.isError, true);
});

test('list_saju_categories: 매트릭스와 free_only/category 필터', async () => {
  const all = JSON.parse((await client.callTool('list_saju_categories', {})).result.content[0].text);
  assert.equal(all.count, 12);
  assert.ok(all.note.includes('미확인'));
  const sh = all.items.find((x) => x.service_id === 'shinhanlife');
  assert.equal(sh.categories.tojeong.free, true);
  assert.equal(sh.categories.tojeong.min_final_price_krw, 0);

  const freeOnly = JSON.parse((await client.callTool('list_saju_categories', { free_only: true })).result.content[0].text);
  const freeIds = freeOnly.items.map((x) => x.service_id).sort();
  assert.deepEqual(freeIds, ['hellobot', 'mitjul', 'sajucheongung', 'shinhanlife', 'wunari']);
  for (const row of freeOnly.items) {
    for (const cell of Object.values(row.categories)) assert.equal(cell.free, true);
  }

  const todayFree = JSON.parse((await client.callTool('list_saju_categories', { category: 'today', free_only: true })).result.content[0].text);
  assert.deepEqual(todayFree.items.map((x) => x.service_id).sort(), ['sajucheongung', 'shinhanlife', 'wunari']);

  const single = JSON.parse((await client.callTool('list_saju_categories', { service_id: 'wunari' })).result.content[0].text);
  assert.equal(single.count, 1);
  assert.equal(single.items[0].categories.love.availability, 'preparing');

  const bad = await client.callTool('list_saju_categories', { service_id: 'unknown' });
  assert.equal(bad.result.isError, true);
});

test('calculate_free_saju_chart: 원국 계산 + 무저장 + 해석 없음', async () => {
  const res = await client.callTool('calculate_free_saju_chart', { calendar: 'solar', birth_date: '2024-02-10', birth_time: '12:00' });
  assert.equal(res.result.isError, false);
  const p = JSON.parse(res.result.content[0].text);
  assert.equal(p.ok, true);
  assert.equal(p.stored, false);
  assert.equal(p.sent_to_server, false);
  assert.equal(p.privacy.stored, false);
  assert.equal(p.chart.year_pillar, '甲辰');
  assert.equal(p.chart.month_pillar, '丙寅');
  assert.equal(p.chart.day_pillar, '甲辰');
  assert.equal(p.chart.hour_pillar, '庚午');
  assert.equal(p.chart.day_master, '甲');
  assert.equal(p.fact_lines.length, 3);
  assert.equal(p.disclaimer.includes('전통 해석'), true);

  const unk = JSON.parse((await client.callTool('calculate_free_saju_chart', { calendar: 'solar', birth_date: '2024-02-10', time_unknown: true })).result.content[0].text);
  assert.equal(unk.chart.hour_pillar, null);
  assert.equal(unk.chart.total_chars, 6);

  const lunar = JSON.parse((await client.callTool('calculate_free_saju_chart', { calendar: 'lunar', birth_date: '2024-01-01', birth_time: '12:00' })).result.content[0].text);
  assert.equal(lunar.input.solar_date, '2024-02-10');
  assert.equal(lunar.chart.day_pillar, '甲辰');

  const tst = JSON.parse((await client.callTool('calculate_free_saju_chart', {
    calendar: 'solar', birth_date: '1990-05-15', birth_time: '10:00',
    options: { true_solar_time: true, longitude: 127.0, late_jasi_rule: 'same_day' },
  })).result.content[0].text);
  assert.equal(tst.chart.calculation_basis.true_solar_time, true);
  assert.ok(tst.chart.calculation_basis.true_solar_correction_min < 0);

  const invalid = await client.callTool('calculate_free_saju_chart', { calendar: 'solar', birth_date: '2024-02-30', birth_time: '12:00' });
  assert.equal(invalid.result.isError, true);
});

test('보조 도구: get_site_capabilities / get_price_history', async () => {
  const cap = JSON.parse((await client.callTool('get_site_capabilities', {})).result.content[0].text);
  assert.equal(cap.name.includes('사주시세'), true);
  assert.equal(cap.data_coverage.services_total, 12);
  assert.equal(cap.privacy.stores_inputs, false);
  assert.equal(cap.privacy.write_tools, 0);
  assert.ok(cap.tools.some((t) => t.name === 'get_daily_saju_prices'));

  const hist = JSON.parse((await client.callTool('get_price_history', { service_id: 'wunari' })).result.content[0].text);
  assert.equal(hist.service_id, 'wunari');
  assert.equal(hist.days, SNAPSHOT_DATES.length);
  const expectedWunariCount = ALL_SNAPS.reduce((n, s) => n + s.items.filter((it) => it.service_id === 'wunari').length, 0);
  assert.equal(hist.count, expectedWunariCount);
  assert.ok(hist.items.every((it) => SNAPSHOT_DATES.includes(it.date_kst)));
  const bad = await client.callTool('get_price_history', { service_id: 'nope' });
  assert.equal(bad.result.isError, true);
});

test('resources/list & resources/read + 오류 처리', async () => {
  const list = await client.request('resources/list', {});
  const uris = list.result.resources.map((r) => r.uri);
  assert.deepEqual(uris, ['sajusise://prices/today', 'sajusise://categories/matrix', 'sajusise://changelog']);
  const read = await client.request('resources/read', { uri: 'sajusise://prices/today' });
  const payload = JSON.parse(read.result.contents[0].text);
  assert.equal(payload.date_kst, LATEST_DATE);
  assert.equal(payload.items.length, LATEST_SNAP.items.length);

  const unknownMethod = await client.request('no/such/method', {});
  assert.equal(unknownMethod.error.code, -32601);
  const unknownTool = await client.callTool('drop_tables', {});
  assert.equal(unknownTool.error.code, -32602);
  const unknownResource = await client.request('resources/read', { uri: 'sajusise://nope' });
  assert.ok(unknownResource.error || unknownResource.result?.isError);
});

test('무저장: 도구 호출 후 data/ 파일이 하나도 바뀌지 않았고 stderr에 생년월일이 없다', () => {
  const treeAfter = snapshotTree(DATA_DIR);
  assert.equal(treeAfter, treeBefore, 'data/ 디렉터리 파일이 변경됨');
  assert.equal(client.stderr.trim(), '', `stderr 출력이 있음: ${client.stderr}`);
  assert.ok(!client.stderr.includes('2024-02-10'));
});

test('HTTP 스텁: GET /health, POST /mcp (initialize · tools/call)', async () => {
  const { server, port } = await startHttpServer({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await fetch(`${base}/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.read_only, true);
    assert.equal(health.tools, 6);

    const initRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }),
    });
    assert.equal(initRes.status, 200);
    assert.equal(initRes.headers.get('access-control-allow-origin'), '*');
    const init = await initRes.json();
    assert.equal(init.result.serverInfo.name, 'sajusise');

    const toolRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'calculate_free_saju_chart', arguments: { calendar: 'solar', birth_date: '1990-05-15', birth_time: '10:00' } } }),
    });
    const tool = await toolRes.json();
    const payload = JSON.parse(tool.result.content[0].text);
    assert.equal(payload.stored, false);
    assert.equal(payload.chart.year_pillar, '庚午');

    // notification (id 없음) → 202 Accepted, 본문 없음
    const noteRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
    });
    assert.equal(noteRes.status, 202);

    const notFound = await fetch(`${base}/nope`);
    assert.equal(notFound.status, 404);
  } finally {
    await new Promise((res) => server.close(res));
  }
});
