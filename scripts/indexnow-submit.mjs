#!/usr/bin/env node
// IndexNow 제출 스크립트 — Bing·Yandex 등 IndexNow 참여 검색엔진에 변경 URL을 알린다.
// - 키는 환경변수 INDEXNOW_KEY 로만 받는다(저장소에 하드코딩 금지).
// - 키 파일은 빌드가 public/<INDEXNOW_KEY>.txt 로 만든다(scripts/build.mjs).
// - 사용법:
//     INDEXNOW_KEY=xxxx node scripts/indexnow-submit.mjs            # sitemap.xml 전체 URL 제출
//     INDEXNOW_KEY=xxxx node scripts/indexnow-submit.mjs --limit 200
//     node scripts/indexnow-submit.mjs --dry-run                    # 키 없이 URL 목록만 출력
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'public');
const SITE_URL = (process.env.SITE_URL || 'https://sajusise.com').replace(/\/+$/, '');
const ENDPOINT = 'https://api.indexnow.org/indexnow';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const limitIdx = args.indexOf('--limit');
const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) : 0;

function sitemapUrls() {
  const sm = join(PUBLIC, 'sitemap.xml');
  if (!existsSync(sm)) return [];
  const xml = readFileSync(sm, 'utf8');
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
}

const urls = sitemapUrls();
const list = limit > 0 ? urls.slice(0, limit) : urls;
if (!list.length) {
  console.error('sitemap.xml 에서 URL을 찾지 못했습니다. 먼저 node scripts/build.mjs 를 실행하세요.');
  process.exit(1);
}

if (dryRun) {
  console.log(`[dry-run] 제출 예정 URL ${list.length}개 (총 sitemap ${urls.length}개)`);
  for (const u of list.slice(0, 10)) console.log('  ' + u);
  if (list.length > 10) console.log(`  ... 외 ${list.length - 10}개`);
  process.exit(0);
}

const key = (process.env.INDEXNOW_KEY || '').trim();
if (!/^[A-Za-z0-9-]{8,128}$/.test(key)) {
  console.error('INDEXNOW_KEY 환경변수가 없거나 형식이 잘못되었습니다(영문·숫자·하이픈 8~128자).');
  process.exit(2);
}
const keyFile = join(PUBLIC, `${key}.txt`);
if (!existsSync(keyFile) || readFileSync(keyFile, 'utf8').trim() !== key) {
  console.error(`키 파일 public/${key}.txt 가 없거나 값이 다릅니다. INDEXNOW_KEY 를 넣고 node scripts/build.mjs 로 다시 빌드하세요.`);
  process.exit(2);
}

// 배포된 사이트에 키 파일이 실제로 올라가 있는지 먼저 확인(배포 빌드에 INDEXNOW_KEY 가 없으면 404)
try {
  const kr = await fetch(`${SITE_URL}/${key}.txt`, { redirect: 'error' });
  const kt = kr.ok ? (await kr.text()).trim() : '';
  if (!kr.ok || kt !== key) {
    console.error(`배포된 키 파일 ${SITE_URL}/${key}.txt 가 없거나 값이 다릅니다(HTTP ${kr.status}).`);
    console.error('daily-snapshot 워크플로의 Build 단계에도 INDEXNOW_KEY Secret 을 넘겨야 배포 사이트에 키 파일이 올라갑니다.');
    process.exit(3);
  }
} catch (e) {
  console.error(`키 파일 확인 실패: ${SITE_URL}/${key}.txt (${e.message})`);
  process.exit(3);
}

const body = {
  host: new URL(SITE_URL).host,
  key,
  keyLocation: `${SITE_URL}/${key}.txt`,
  urlList: list,
};
const res = await fetch(ENDPOINT, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify(body),
});
console.log(`IndexNow 제출: ${list.length}개 URL → HTTP ${res.status} ${res.statusText}`);
if (!res.ok) {
  const text = await res.text().catch(() => '');
  console.error(text.slice(0, 500));
  process.exit(1);
}
