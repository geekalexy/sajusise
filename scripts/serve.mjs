#!/usr/bin/env node
// 사주시세 로컬 정적 서버 (외부 의존성 0). public/ 디렉터리를 제공한다.
// 사용: node scripts/serve.mjs [--port 4173]
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, dirname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = join(ROOT, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

export function startStaticServer({ port = 4173, host = '127.0.0.1', root = PUBLIC_DIR } = {}) {
  // 빌드가 생성하는 사이트 내부 고정 경로 301만 적용한다.
  const rules = join(root, '_redirects');
  const redirects = new Map();
  if (existsSync(rules)) {
    for (const line of readFileSync(rules, 'utf8').split('\n')) {
      const [from, to, code] = line.trim().split(/\s+/);
      if (code === '301' && /^\/[a-z0-9_/-]*$/.test(to) && !to.startsWith('//')) redirects.set(from, to);
    }
  }
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }
      const url = new URL(req.url || '/', 'http://localhost');
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }
      if (redirects.has(pathname)) {
        res.writeHead(301, { Location: redirects.get(pathname) + url.search });
        res.end();
        return;
      }
      if (/^\/(q|about)\/[a-z0-9_-]+$/.test(pathname)) pathname += '.html';
      if (pathname.endsWith('/')) pathname += 'index.html';
      const filePath = normalize(join(root, pathname));
      if (filePath !== root && !filePath.startsWith(root + sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      let finalPath = filePath;
      let st;
      try {
        st = await stat(finalPath);
        if (st.isDirectory()) {
          finalPath = join(finalPath, 'index.html');
          st = await stat(finalPath);
        }
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<meta charset="utf-8"><h1>404 — 페이지를 찾을 수 없습니다</h1><p><a href="/">사주시세 홈</a></p>');
        return;
      }
      const data = await readFile(finalPath);
      const type = MIME[extname(finalPath).toLowerCase()] || 'application/octet-stream';
      const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
      if (pathname.startsWith('/api/') || pathname.startsWith('/.well-known/') || pathname === '/llms.txt' || pathname === '/llms-full.txt') {
        headers['Access-Control-Allow-Origin'] = '*';
      }
      res.writeHead(200, headers);
      if (req.method === 'HEAD') res.end(); else res.end(data);
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal error');
    }
  });
  return new Promise((resolveReady, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolveReady({ server, port: server.address().port }));
  });
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  const args = process.argv.slice(2);
  const portIdx = args.indexOf('--port');
  const port = portIdx >= 0 ? Number(args[portIdx + 1]) : Number(process.env.PORT || 4173);
  startStaticServer({ port, host: process.env.HOST || '127.0.0.1' })
    .then(({ port: p }) => {
      console.log(`사주시세 로컬 서버: http://127.0.0.1:${p}/`);
    })
    .catch((err) => {
      console.error(`서버 시작 실패: ${err.message}`);
      process.exit(1);
    });
}
