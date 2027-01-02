# 사주시세 (SajuSise) — 2주 MVP

국내 사주·운세 서비스 **12곳**의 표시가·실결제가·혜택·제공 범위를 **2026-12-21(KST) 기준 공개 확인 데이터만**으로 정리한 **중립 비교 시세표** MVP입니다.
사람용 정적 웹사이트(모바일 390px 우선)와 별도로, 에이전트가 바로 읽고 호출하는 **llms.txt · 정적 JSON API · 읽기 전용 MCP 서버**를 함께 제공합니다.

- 추가 지출 0원: 외부 패키지 의존성 0, 정적 파일만으로 동작(무료 서브도메인 배포 가능)
- **운영: 마이크루(대표 남영우)** — 운나리와 같은 회사이나, 운나리는 동일 기준으로 비교되는 일반 항목 1곳으로만 편입(상단 고정·점수 조작 없음, 푸터·`/about/relations.html`에 공개)
- 확인되지 않은 가격·분량·환불 조건은 **절대 지어내지 않고** `null` / "수집 예정"으로 표시
- 원국 계산기: **브라우저 내 100% 로컬 계산 · 서버 전송 0건 · 저장 없음**

---

## 1. 디렉터리 구조

```
sajusise-mvp/
├─ .github/workflows/
│  └─ daily-snapshot.yml          # 매일 07:00 KST 스냅샷 점검·빌드·테스트·커밋·배포 (workflow_dispatch 포함)
├─ data/                          # 단일 데이터 소스 (JSON)
│  ├─ services.json               # 12개 서비스: 타입(A~E)·혜택 7축·카테고리 매트릭스·관계사 여부
│  ├─ categories.json             # 사주 종류 표준 분류 19개
│  ├─ prices/YYYY-MM-DD.json      # 일별 시세 스냅샷 67개 상품 (표시가/실결제가/변동/등급/출처/status)
│  └─ changelog.json              # 가격 변경 로그 (필드별 변동 + 일일 점검 기록)
├─ src/                           # 프론트엔드 소스 (빌드 시 public/assets 로 복사)
│  ├─ index.html                  # 4탭 정적 HTML (빌드 시 요약카드·JSON-LD 주입)
│  ├─ about-relations.html        # /about/relations.html — 운영 주체·관계사 고지
│  ├─ styles.css                  # 모바일 390px 우선 반응형 (외부 폰트·프레임워크 없음)
│  ├─ app.js                      # 시세표·혜택비교·종류매트릭스·원국계산기 UI
│  ├─ saju-engine.js              # 사주 원국 계산 엔진 (브라우저·MCP 공용, ESM)
│  ├─ lunar-data.js               # KARI 기반 음양력 데이터 (korean-lunar-calendar 0.4.0, MIT)
│  └─ solar-terms-data.js         # 12절 입절 시각 1900~2100 KST (lunar_python 1.5.0, MIT)
├─ scripts/
│  ├─ build.mjs                   # 데이터 검증 + public/ 정적 산출물 자동 생성 (최신 스냅샷 기준일 자동)
│  ├─ snapshot-update.mjs         # 일일 가격 스냅샷 점검·갱신 (공개 소스만, fail-closed 가드, --dry-run)
│  ├─ build-worker.mjs            # esbuild 단일 파일 번들 생성 (worker/dist/)
│  ├─ serve.mjs                   # 로컬 정적 서버 (의존성 0)
│  └─ screenshot.mjs              # Playwright 로컬 검증 + 스크린샷 (검증 도구, 선택)
├─ mcp/
│  ├─ core.mjs                    # 읽기 전용 MCP 코어 (Node·Cloudflare Worker 공용, 의존성 0)
│  └─ server.mjs                  # Node 전송 계층 (stdio + 로컬 HTTP 스텁) · data/ 파일 로딩
├─ worker/
│  ├─ index.mjs                   # Cloudflare Worker (원격 HTTP MCP, 무상태·읽기 전용·무인증)
│  ├─ data-loader.mjs             # sajusise.com/api/v1 JSON fetch + 엣지 캐시(300s) + 메모리 캐시
│  ├─ wrangler.toml               # Worker 설정 (바인딩 없음, Free 플랜)
│  └─ dist/sajusise-mcp-worker.mjs  # 단일 파일 ESM 번들 (대시보드 코드 에디터에 붙여넣는 산출물)
├─ test/
│  ├─ mcp.test.mjs                # MCP 도구·리소스·무저장·HTTP 스텁 테스트
│  ├─ worker.test.mjs             # Worker 라우팅·6도구·Node 동치·데이터 로더 캐시/폴백·번들 테스트
│  ├─ snapshot-update.test.mjs    # 스냅샷 파서·robots·병합(unchanged_unverified)·fail-closed 가드 테스트
│  └─ saju-engine.test.mjs        # 음양력 변환·절입 경계·일주·십성·야자시 테스트
├─ public/                        # ← 빌드 산출물 (정적 배포 루트, 생성물이므로 직접 수정 금지 · gitignore)
├─ vercel.json                    # Vercel 정적 배포 + llms/mcp/api 헤더 (대안 호스팅용)
├─ package.json                   # scripts: build · test · snapshot · serve · screenshot · mcp
└─ README.md
```

### 빌드 산출물 (`public/`)

| 경로 | 내용 |
|---|---|
| `/` (`index.html`) | ① 일별 시세표 ② 혜택 비교 ③ 사주 종류 ④ 내 원국 무료 확인 + Schema.org JSON-LD(`WebSite`·`Organization`·`Dataset`·`FAQPage`, `dateModified`) |
| `/about/relations.html` | 운영 주체·관계사 고지 전문 |
| `/llms.txt` | 40줄 이내 에이전트 요약 (테스트/빌드에서 ≤50줄 검증) |
| `/llms-full.txt` | 12곳 가격·혜택·카테고리·FAQ·API·MCP 전문 |
| `/.well-known/mcp.json` | MCP 서버 카드 (도구 6종 스키마·전송·프라이버시) |
| `/api/v1/meta.json` | 데이터 버전·요약·엔드포인트·관계 고지 |
| `/api/v1/services.json` | 서비스 기본 정보 + 혜택 7축 + 카테고리 매트릭스 |
| `/api/v1/prices/today.json` | 최신 스냅샷 시세표 67개 상품 + 요약 (항목별 `status` 포함) |
| `/api/v1/prices/history/{service_id}.json` | 서비스별 일별 이력 (모든 스냅샷 날짜 누적) |
| `/api/v1/prices/YYYY-MM.json` | 월별 스냅샷 |
| `/api/v1/benefits.json` | 혜택 비교 7축 |
| `/api/v1/categories.json` | 카테고리 표준 + 서비스×카테고리 매트릭스 |
| `/api/v1/changelog.json` | 변경 로그 |
| `/robots.txt`, `/sitemap.xml`, `/_headers` | AI 크롤러 허용 명시(robots), 사이트맵, Cloudflare Pages 헤더 |

---

## 2. 로컬 실행

요구: Node.js 18+ (검증은 Node 24.9.0에서 수행). **npm install 불필요(의존성 0).**

```bash
cd sajusise-mvp
node scripts/build.mjs        # 데이터 검증 + public/ 생성
node scripts/serve.mjs        # http://127.0.0.1:4173/
# 포트 지정: node scripts/serve.mjs --port 4174
```

`public/index.html`을 `file://`로 직접 열면 `fetch('/api/v1/...')`가 막히므로 반드시 로컬 서버로 엽니다.

### 테스트

```bash
node --test test/*.test.mjs   # 또는 npm test
```

- `test/saju-engine.test.mjs` (12): KARI 대조 음양력 변환, 2000-01-01=戊午 일주, 2024-02-10 甲辰 丙寅 甲辰 庚午, 2026 입춘 05:02 KST 경계, 야자시 next_day/same_day, 시간 모름 6글자, 진태양시 보정, 십성, 오류 처리
- `test/mcp.test.mjs` (11): stdio `initialize`/`tools/list`/4+2도구 호출, 필터·최저가 규칙, `resources/read`, 무저장(data/ 무변경·stderr 무출력), HTTP 스텁(`GET /health`, `POST /mcp`)
- `test/worker.test.mjs` (8): Worker `GET /health`·`GET /`·CORS preflight, `initialize`/`notifications/initialized`(202)/`ping`/`tools/list`, 6개 도구 실제 데이터, Node 코어와 도구 출력 완전 동치, 오류 처리(405·404·400·-32602·-32601), 데이터 로더 엣지/메모리 캐시·스테일 폴백·다중 날짜 복원, 빌드 번들(worker/dist) 동작
- `test/snapshot-update.test.mjs` (10): 서비스별 파서(운나리·앱스토어 IAP·사주게이트·밑줄사주·명문사주·천문사주·조선사주·사주천궁), robots.txt 평가, `unchanged_unverified` 유지, 50% 급변·상품 수 감소 fail-closed 가드
- 기준일·스냅샷 수는 `data/prices/` 최신 파일에서 동적으로 읽으므로 일일 스냅샷이 쌓여도 테스트가 그대로 통과합니다.

### 로컬 검증 + 스크린샷

```bash
node scripts/screenshot.mjs   # 68개 체크 + downloads/sajusise-mvp-mobile.png(390px) / -desktop.png(1440px) / -mobile-chart.png
```

- Playwright(크로미움)가 필요합니다(프로젝트 의존성에는 포함하지 않음). `PLAYWRIGHT_MODULE` 또는 `NODE_PATH`로 playwright 경로를 지정하고, 필요하면 `PLAYWRIGHT_BROWSERS_PATH`로 브라우저 설치 위치를 지정합니다.
- 검증 항목 요약: 4탭 동작, 필터·정렬·상세시트·모달, 390px 가로 넘침 없음, 콘솔 오류 0, JSON-LD 4종, 원국 계산 중 **네트워크 요청 0건**, localStorage/sessionStorage 0, 음력/시간모름/진태양시, 조건 필터 링크, 데스크톱 3카드 한 줄.

---

## 3. MCP 서버 (읽기 전용 · 인증 없음 · 입력 무저장)

```bash
# stdio (MCP 클라이언트가 프로세스로 실행)
node mcp/server.mjs

# HTTP 스텁 (로컬 검증용)
node mcp/server.mjs --http --port 8787
#   POST http://127.0.0.1:8787/mcp   (JSON-RPC 2.0, application/json)
#   GET  http://127.0.0.1:8787/health
```

예시 호출:

```bash
curl -s http://127.0.0.1:8787/mcp -H 'Content-Type: application/json' -d '{
  "jsonrpc":"2.0","id":1,"method":"tools/call","params":{
    "name":"get_daily_saju_prices","arguments":{"category":"newyear"}}}'
```

| 도구 | 입력 | 출력 |
|---|---|---|
| `get_daily_saju_prices` | `date?`, `category?`, `service?`, `limit?≤50` | 시세표 items(표시가·실결제가·전일 대비·단위·출처·등급) + `lowest_price_ab` |
| `compare_saju_benefits` | `service_ids?[]`, `category?`, `axes?[]` | 7축(무료 범위·첫 결제·이벤트·구독·분량·사후 지원·환불) + `time_unknown_supported` |
| `list_saju_categories` | `service_id?`, `category?`, `free_only?` | 서비스×카테고리 매트릭스(지원·무료·최저가·비고) |
| `calculate_free_saju_chart` | `birth_date`, `calendar`, `birth_time?`, `time_unknown?`, `options?` | 4기둥·일간·오행 분포·십성 요약·계산 기준, `stored:false`, 해석 없음 |
| `get_site_capabilities` (보조) | — | 사이트 소개·데이터 범위·한계·프라이버시 |
| `get_price_history` (보조) | `service_id`, `product_id?`, `from?`, `to?` | 일별 가격 이력(최대 90일) |

MCP resources: `sajusise://prices/today`, `sajusise://categories/matrix`, `sajusise://changelog`

- 쓰기 도구 0개. `calculate_free_saju_chart`는 입력한 생년월일시를 메모리에서 계산 후 즉시 폐기하며 로그·파일로 남기지 않습니다(테스트로 `data/` 무변경 확인).
- **공개 원격 HTTP MCP (Cloudflare Worker, Free 플랜 · 무상태 · 무인증 · 읽기 전용)**
  - 엔드포인트: `https://sajusise-mcp.mycrew-bridge-relay.workers.dev/mcp` — `POST /mcp` (JSON-RPC 2.0, JSON 응답, Streamable HTTP) · `GET /health` · `GET /` · `OPTIONS` CORS `*`
  - 지원 메서드: `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call` (도구 6종 동일 스키마). `GET /mcp`는 405(SSE 스트림 없음).
  - 데이터: `https://sajusise.com/api/v1/*.json`을 fetch — 엣지 캐시 300초 + isolate 메모리 60초, 업스트림 장애 시 최근 성공 데이터(최대 6시간) 재사용. 매일 스냅샷이 Pages에 배포되면 Worker 재배포 없이 자동 반영(`meta.json`의 `counts.snapshot_dates` 기준).
  - 빌드: `node scripts/build-worker.mjs` → `worker/dist/sajusise-mcp-worker.mjs` (단일 ESM 번들, ~73KB, 외부 의존성 0). Cloudflare 대시보드 Workers & Pages → `sajusise-mcp` → Edit code 에 이 파일을 붙여넣고 Deploy.
  - 라이브 검증: daily-snapshot 워크플로의 `Verify live site after deploy` 단계(`/`, `/api/v1/meta.json`, `/api/v1/prices/today.json`, 원격 MCP `/health`)
  - 사이트 메타데이터 반영은 `MCP_REMOTE_URL` 환경변수와 함께 빌드: `SITE_URL=https://sajusise.com MCP_REMOTE_URL=https://sajusise-mcp.mycrew-bridge-relay.workers.dev/mcp node scripts/build.mjs` → `/.well-known/mcp.json` transports·`llms.txt`·`llms-full.txt`·`api/v1/meta.json`에 등록.
- 로컬 HTTP 스텁(`--http`)은 개발·테스트용입니다. 원격 Worker 와 같은 코어(`mcp/core.mjs`)를 사용합니다.

---

## 4. 배포·일일 스냅샷 자동화 (GitHub Actions + Cloudflare Pages)

- **라이브 사이트**: https://sajusise.com (Cloudflare Pages, 프로젝트 `sajusise`, Direct Upload)
- **원격 HTTP MCP**: https://sajusise-mcp.mycrew-bridge-relay.workers.dev/mcp (Cloudflare Worker — `api/v1/*.json`을 실시간 fetch하므로 Pages만 갱신되면 Worker 재배포 불필요)
- **저장소**: https://github.com/geekalexy/sajusise (public · 코드에 시크릿/개인정보 없음 · GitHub Actions 무료)
- **필수 GitHub Actions Secrets**: `CLOUDFLARE_API_TOKEN` (Account → Cloudflare Pages: Edit, 해당 계정 한정), `CLOUDFLARE_ACCOUNT_ID`

### 매일 07:00 KST 자동 실행 — `.github/workflows/daily-snapshot.yml`

`cron: '0 22 * * *'` (UTC 22:00 = 07:00 KST) + `workflow_dispatch`(수동 실행, `force_deploy=true`면 데이터 변경이 없어도 배포):

1. `node scripts/snapshot-update.mjs` — 공개 웹 페이지·공식 스토어 공개 목록만 순차·저속(요청 간 1초+)으로 확인해 새 날짜 스냅샷 생성
2. `SITE_URL=… MCP_REMOTE_URL=… node scripts/build.mjs` — 최신 스냅샷 기준일로 `public/` 재생성
3. `node --test test/*.test.mjs` — 41개 단위 테스트
4. `data/` 변경분이 있으면 커밋·푸시 (`chore(snapshot): daily price snapshot YYYY-MM-DD`)
5. `npx wrangler@4.176.2 pages deploy public --project-name=sajusise --branch=main --commit-dirty=true`
6. 배포 후 라이브 확인: `/` 200, `/api/v1/meta.json`·`/api/v1/prices/today.json` 의 기준일이 오늘 스냅샷과 일치, 원격 MCP `/health` ok

`snapshot-update.mjs` 가 가드(fail-closed)에 걸려 exit 2 하면(단일 상품 50% 이상 급변·상품 수 감소) 데이터를 쓰지 않고 `reports/snapshot-YYYY-MM-DD.json` 리포트만 artifact로 남긴 뒤 워크플로가 중단되어 기존 라이브 사이트가 유지됩니다. 빌드·테스트 실패 시에도 배포하지 않습니다.

### 로컬 실행

```bash
node scripts/snapshot-update.mjs --dry-run      # 네트워크 점검 결과만 출력(파일 변경 없음)
node scripts/snapshot-update.mjs                # 오늘(KST) 스냅샷 생성·changelog 갱신
SITE_URL=https://sajusise.com \
  MCP_REMOTE_URL=https://sajusise-mcp.mycrew-bridge-relay.workers.dev/mcp \
  node scripts/build.mjs                        # 데이터 검증 + public/ 생성
node --test test/*.test.mjs                     # 단위 테스트 41개
```

### 자동 확인 소스와 수동 확인 대상 (솔직한 분류)

| 서비스 | 자동 확인 소스 | 상품 수 | 비고 |
|---|---|---|---|
| 운나리 | 공식 판매 페이지 | 7/7 | 카드별 정가·할인가·판매 준비중 |
| 점신 | App Store KR 공개 앱 내 구입 | 6/6 | |
| 헬로우봇 | App Store KR 공개 앱 내 구입 | 6/8 | 하트 75·150은 같은 이름에 가격 2개(모호) → `unchanged_unverified` 유지 |
| 밑줄사주 | 공식 비교 페이지 | 1/1 | |
| 명문사주 | 공식 가격 페이지 | 11/11 | |
| 천문사주 | 공식 홈페이지 | 7/7 | |
| 조선사주 | 공식 정통사주 페이지 | 6/6 | 2026-12-22 점검에서 5개 상품의 정가(표시가) 미확인값 보강 |
| 천명 | App Store KR 공개 앱 내 구입 + 소개 문구 | 7/8 | 상담사 1곳 예시 페이지는 대표성 없음 → 수동 유지 |
| 사주천궁 | Google Play 공개 앱 소개 문구 | 1/3 | 선불·060 요금은 제3자 인용(C등급)뿐 → 수동 유지 |
| 사주게이트 | (공식 상점) | 0/7 | robots.txt가 Yeti 외 전면 차단 → 요청하지 않고 기존 값 유지 |
| 포스텔러 | — | 0/2 | 공개 공식 가격 페이지 없음(국내 코인 가는 C등급 제3자 인용) → 수동 유지 |
| 신한라이프 운세/사주 | — | 0/1 | 무료 여부만 제3자 정리 글 근거 → 수동 유지 |

원칙: HTTP 오류·타임아웃·파싱 실패·robots 차단·봇 차단·중복 라벨 모호성은 절대 값을 덮어쓰지 않고 기존 검증 값을 유지하며 항목 `status: "unchanged_unverified"` 와 `status_reason` 을 기록합니다. 추정·임의 수정은 하지 않습니다.

### 트러블슈팅

- 수동으로 지금 돌리려면: Actions 탭 → `daily-snapshot` → `Run workflow` (또는 `gh workflow run daily-snapshot.yml -R geekalexy/sajusise`).
- Cloudflare Pages 배포는 같은 레포의 `main` 기준 Direct Upload로 올라가며, 프로젝트 설정·도메인은 변경하지 않습니다.

### 남은 후속 항목

- `/q/{slug}` 질의별 정적 요약 페이지 16개 + 자체 도메인(sajusise.com 등) 연결
- 가격 오류 제보 폼·정정 로그

---

## 5. 데이터 규칙 (중요)

- **신뢰 등급**: `A` 공식 페이지 직접 확인 · `B` 공식 스토어/페이지 검색 확인 · `C` 제3자 인용(최저가·가격 필터 제외) · `D` 미확인(수집 예정)
- **최저가**: `confidence A·B` + `availability=available` + 무료 제외 + 카테고리가 있는 단건 리포트(`one_time`)만. 코인 충전·기간권·30초 과금·묶음은 제외.
- **null 규율**: 확인되지 않은 값은 `null` → 화면 `—` / "수집 예정". 추정값을 사실처럼 쓰지 않음.
- **관계사**: `운나리`(`related_party: true`)는 서비스 목록 마지막(타입 E)에 동일 형식으로만 표시. 푸터·혜택 비교·상세 시트에 "관계사" 배지와 고지 문구.
- **일별 스냅샷**: `node scripts/snapshot-update.mjs` 가 전일 스냅샷을 이어받아 새 날짜 `data/prices/YYYY-MM-DD.json` 을 만들고 `data/changelog.json` 을 갱신합니다. 항목별 `status`: `verified`(재확인, 변동 없음) · `verified_changed`(재확인 후 변동) · `unchanged_unverified`(확인하지 못해 기존 검증 값 유지, `status_reason` 참조). 스냅샷 최상위 `source_checks` 에 서비스별 확인 결과·사유를 기록합니다.
- **변동 계산**: `prev_final_price_krw`·`change_krw`·`change_pct`·`is_all_time_low` 는 검증 성공 시에만 갱신하고, 가격 산식(`list − instant_discount − coupon = final`)을 검증합니다.

---

## 6. 출처·라이선스

- 서비스 가격·혜택: 2026-12-21 초기 공개 확인분 및 이후 일일 스냅샷(각 레코드의 `source_url`, `last_verified_at`). 기획서(2026-12-21) 부록 A/B 기준.
- 음양력 데이터: `korean-lunar-calendar` 0.4.0 (KARI 기반, MIT License, © 2018-2026 Jinil Lee) — `src/lunar-data.js` 머리말에 고지.
- 12절 입절 시각: `lunar_python` 1.5.0 (ShouXing 알고리즘, MIT License, 6tail)으로 생성한 1900~2100 KST 표.
- 사이트 데이터 라이선스: CC BY 4.0 (사실 데이터). 면책: 사주는 전통 해석 기반 참고 정보이며 의료·법률·투자 판단을 대신하지 않습니다.

### 검색 페이지 생성 및 검증

`npm run build` 후 `npm run verify:seo`를 실행합니다. 검증은 로컬 루프백 서버에서만 실행하며 검색엔진에 URL을 제출하지 않습니다. 사이트맵과 색인 대상 HTML의 일치, 고유 제목·canonical, JSON-LD 필수 구조, 목차 링크·내부 리소스·앵커, HTTP 200과 단일 301을 확인합니다.

- 2027-01-02 데이터 기준으로 `data/longtail.json` 50건과 `scripts/longtail.mjs`의 서비스 12건, 메뉴 59건, 서비스 쌍 66건, 결제 방식 6건을 합쳐 롱테일 193건입니다. 기존 카테고리 16건과 함께 `/q/`에서 찾을 수 있습니다.
- 서비스 ID와 카테고리 코드로 경로를 정하고 서비스 쌍은 ID 순으로 한 번만 생성합니다. 가격과 순위는 경로에 영향을 주지 않습니다. 기존 카테고리·이전 주소·시드와 충돌하면 빌드가 실패합니다.
- 메뉴 정보는 `data/services.json`, 실결제가는 최신 `data/prices/*.json`에서 가져옵니다. 준비 중인 메뉴는 상태만 안내합니다. 당일 재확인하지 못한 기존 가격에는 확인일과 이전 확인가 표시를 붙입니다.
- 파일형 주소는 확장자 없는 canonical로 이동합니다. 목차는 `/q/`로 통일합니다. 실제 호스팅의 리디렉션과 검색 색인 결과는 배포 후 별도 확인이 필요합니다.
