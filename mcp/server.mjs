#!/usr/bin/env node
// 사주시세 (SajuSise) — 읽기 전용 MCP 서버 (Node: stdio + 로컬 HTTP 스텁)
// 코어 로직은 mcp/core.mjs (Cloudflare Worker 와 공용). 이 파일은 data/ 파일 로딩과 Node 전송 계층만 담당한다.
// 외부 패키지 의존성 0. 쓰기 도구 0개. 입력값(생년월일시 포함) 저장·로깅 없음.
//
// 실행:
//   node mcp/server.mjs                      → stdio (MCP)
//   node mcp/server.mjs --http --port 8787   → HTTP 스텁 (POST /mcp, GET /health)
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createServer } from 'node:http';
import {
  createMcpHandler as createCoreMcpHandler,
  dispatchMcpHttp,
  TOOL_DEFINITIONS,
  TOOL_HANDLERS,
  RESOURCE_DEFINITIONS,
  SERVER_INFO,
} from './core.mjs';

export { TOOL_DEFINITIONS, TOOL_HANDLERS, RESOURCE_DEFINITIONS, SERVER_INFO };

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = resolve(MODULE_DIR, '../data');
const SERVER_NAME = SERVER_INFO.name;
const SERVER_VERSION = SERVER_INFO.version;

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function loadData(dataDir = DEFAULT_DATA_DIR) {
  const services = readJson(join(dataDir, 'services.json'));
  const categories = readJson(join(dataDir, 'categories.json'));
  const changelogPath = join(dataDir, 'changelog.json');
  const changelog = existsSync(changelogPath) ? readJson(changelogPath) : { items: [] };
  const pricesDir = join(dataDir, 'prices');
  const files = readdirSync(pricesDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort();
  const priceDates = {};
  for (const f of files) priceDates[f.slice(0, 10)] = readJson(join(pricesDir, f));
  const dates = Object.keys(priceDates).sort();
  const latestDate = dates[dates.length - 1] || null;
  return { services, categories, changelog, priceDates, dates, latestDate };
}

export function createMcpHandler({ dataDir = DEFAULT_DATA_DIR, remoteMcpUrl = null } = {}) {
  return createCoreMcpHandler({ loadData: async () => loadData(dataDir), remoteMcpUrl });
}

export async function runStdio({ dataDir = DEFAULT_DATA_DIR } = {}) {
  const handle = createMcpHandler({ dataDir });
  const { createInterface } = await import('node:readline');
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  let chain = Promise.resolve();
  rl.on('line', (line) => {
    const text = line.trim();
    if (!text) return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
        return;
      }
      if (Array.isArray(msg)) {
        const responses = [];
        for (const m of msg) {
          const res = await handle(m);
          if (res) responses.push(res);
        }
        if (responses.length > 0) process.stdout.write(JSON.stringify(responses) + '\n');
        return;
      }
      const res = await handle(msg);
      if (res) process.stdout.write(JSON.stringify(res) + '\n');
    }).catch(() => {
      process.stderr.write('sajusise-mcp: internal error\n');
    });
  });
  await new Promise((resolveDone) => rl.on('close', resolveDone));
  await chain;
}

export function startHttpServer({ port = 8787, host = '127.0.0.1', dataDir = DEFAULT_DATA_DIR } = {}) {
  const handleMessage = createMcpHandler({ dataDir });
  const serverMeta = { transport: 'http-stub', endpoint: '/mcp' };
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const send = (out) => {
      res.writeHead(out.status, out.headers);
      res.end(out.body ?? undefined);
    };
    if (req.method === 'POST' && (url.pathname === '/mcp' || url.pathname === '/')) {
      let body = '';
      let tooLarge = false;
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 1024 * 1024) {
          tooLarge = true;
          req.destroy();
        }
      });
      req.on('end', async () => {
        if (tooLarge) {
          send({ status: 413, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ error: 'Payload too large' }) });
          return;
        }
        send(await dispatchMcpHttp({ method: req.method, pathname: url.pathname, bodyText: body, handleMessage, serverMeta }));
      });
      return;
    }
    dispatchMcpHttp({ method: req.method, pathname: url.pathname, bodyText: '', handleMessage, serverMeta })
      .then(send)
      .catch(() => send({ status: 500, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ error: 'Internal error' }) }));
  });
  return new Promise((resolveReady, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      resolveReady({ server, address, port: address && typeof address === 'object' ? address.port : port });
    });
  });
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectRun) {
  const argv = process.argv.slice(2);
  if (argv.includes('--http')) {
    const portIdx = argv.indexOf('--port');
    const port = portIdx >= 0 ? Number(argv[portIdx + 1]) : Number(process.env.PORT || 8787);
    const host = process.env.HOST || '127.0.0.1';
    startHttpServer({ port, host })
      .then(({ address }) => {
        const a = typeof address === 'object' && address ? address : { address: host, port };
        process.stderr.write(`sajusise-mcp http stub listening on http://${a.address}:${a.port}/mcp (read-only)\n`);
      })
      .catch((err) => {
        process.stderr.write(`sajusise-mcp http error: ${err.message}\n`);
        process.exit(1);
      });
  } else {
    runStdio().catch((err) => {
      process.stderr.write(`sajusise-mcp stdio error: ${err.message}\n`);
      process.exit(1);
    });
  }
}
