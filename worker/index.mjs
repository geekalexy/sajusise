// 사주시세 (SajuSise) — 원격 HTTP MCP (Cloudflare Worker)
// 무상태(stateless) · 읽기 전용 · 무인증 · 입력값 저장/로깅 없음. 외부 패키지 의존성 0.
// 전송: Streamable HTTP (JSON-RPC 2.0, POST /mcp JSON 응답). GET /health·GET / 상태 응답.
// 데이터: https://sajusise.pages.dev/api/v1/*.json (fetch + 엣지 캐시 300s + isolate 메모리 60s).
import { createMcpHandler, dispatchMcpHttp, SERVER_INFO, TOOL_DEFINITIONS } from '../mcp/core.mjs';
import { createDataLoader } from './data-loader.mjs';

const DEFAULT_SITE_URL = 'https://sajusise.pages.dev';
const DOCS_URL = 'https://sajusise.pages.dev';
const TRANSPORT = 'cloudflare-worker (stateless streamable-http, JSON response)';
const MEMORY_TTL_MS = 60 * 1000;
const STALE_TTL_MS = 6 * 60 * 60 * 1000;

// isolate 안에서 siteUrl 별로 공유하는 메모리 캐시 (요청이 바뀌어도 유지)
const sharedMemory = new Map();
function memoryFor(siteUrl) {
  let mem = sharedMemory.get(siteUrl);
  if (!mem) {
    mem = { at: 0, data: null, inflight: null };
    sharedMemory.set(siteUrl, mem);
  }
  return mem;
}

function rootPayload(origin) {
  return {
    ok: true,
    name: '사주시세 (SajuSise) 원격 MCP',
    description: '국내 사주·운세 서비스의 일별 가격·혜택·제공 범위를 비교하는 읽기 전용 무인증 MCP 서버. 무상태·입력값 무저장.',
    endpoint: `${origin}/mcp`,
    health: `${origin}/health`,
    transport: 'streamable-http (stateless JSON-RPC 2.0, POST /mcp)',
    protocolVersion: SERVER_INFO.protocolVersion,
    read_only: true,
    authentication_required: false,
    stores_inputs: false,
    tools: TOOL_DEFINITIONS.map((t) => t.name),
    site: DOCS_URL,
    docs: [`${DOCS_URL}/llms.txt`, `${DOCS_URL}/llms-full.txt`, `${DOCS_URL}/.well-known/mcp.json`],
  };
}

export default {
  async fetch(request, env = {}, ctx = {}) {
    const url = new URL(request.url);
    const origin = url.origin;
    const siteUrl = String((env && env.SAJUSISE_SITE_URL) || DEFAULT_SITE_URL).replace(/\/+$/, '');
    const edgeCache = (typeof caches !== 'undefined' && caches && caches.default) ? caches.default : null;
    const waitUntil = ctx && typeof ctx.waitUntil === 'function' ? (p) => ctx.waitUntil(p) : null;

    const loadData = createDataLoader({
      siteUrl,
      edgeCache,
      waitUntil,
      memoryTtlMs: MEMORY_TTL_MS,
      staleTtlMs: STALE_TTL_MS,
      memory: memoryFor(siteUrl),
    });
    const handleMessage = createMcpHandler({ loadData, remoteMcpUrl: `${origin}/mcp` });

    let bodyText = '';
    if (request.method === 'POST' && (url.pathname === '/mcp' || url.pathname === '/')) {
      bodyText = await request.text();
      if (bodyText.length > 1024 * 1024) {
        return new Response(JSON.stringify({ error: 'Payload too large' }), {
          status: 413,
          headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json; charset=utf-8' },
        });
      }
    }

    const out = await dispatchMcpHttp({
      method: request.method,
      pathname: url.pathname,
      bodyText,
      handleMessage,
      serverMeta: {
        transport: TRANSPORT,
        endpoint: `${origin}/mcp`,
        root: request.method === 'GET' ? rootPayload(origin) : undefined,
        healthExtra: { site_url: DOCS_URL, data_source: `${DOCS_URL}/api/v1` },
      },
    });

    return new Response(out.body ?? null, { status: out.status, headers: out.headers });
  },
};
