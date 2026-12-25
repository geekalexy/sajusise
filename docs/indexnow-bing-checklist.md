# Bing Webmaster Tools · IndexNow 등록 체크리스트 (Alex님용)

## 1. Bing Webmaster Tools 등록
1. https://www.bing.com/webmasters 접속 → Google 계정으로 로그인
2. **"Google Search Console에서 가져오기(Import from Google Search Console)"** 선택
   - GSC에 이미 소유확인이 끝난 `sajusise.com` 속성을 그대로 가져올 수 있습니다.
3. 속성 목록에 `https://sajusise.com` 이 보이면 등록 완료.

## 2. 소유확인(둘 중 하나)
- **방법 A (권장): GSC Import** — 위 1번만 하면 소유확인이 함께 넘어옵니다.
- **방법 B: 메타 태그** — Bing이 `BingSiteAuth` 메타를 줄 경우, 아래 자리에 넣습니다.
  - 위치: `src/index.html` `<head>` 의 `naver-site-verification` 바로 아래
  - 형식: `<meta name="msvalidate.01" content="<Bing이 준 값>" />`
  - 값은 저장소에 커밋하기 전에 Alex님이 직접 확인해 주세요(공개 HTML에 들어가는 값).

## 3. 사이트맵 제출
- Bing Webmaster Tools → 사이트맵 → `https://sajusise.com/sitemap.xml` 제출

## 4. IndexNow 키 등록 (자동 제출용)
1. 키 생성: 영문·숫자·하이픈 8~128자 (예: `openssl rand -hex 16`)
2. GitHub 저장소 → Settings → Secrets and variables → Actions → New repository secret
   - Name: `INDEXNOW_KEY`
   - Value: 위에서 만든 키
3. **daily-snapshot 워크플로에도 `INDEXNOW_KEY` 를 넘겨야 합니다** — 배포 빌드가 `public/<key>.txt` 를 만들어야 제출이 통과합니다. `.github/workflows/daily-snapshot.yml` 의 Build 단계 env 에 `INDEXNOW_KEY: ${{ secrets.INDEXNOW_KEY }}` 를 한 줄 추가(또는 제출 스크립트가 배포된 키 파일을 확인하고 없으면 멈춥니다).
4. 워크플로 파일 `.github/workflows/indexnow.yml` 을 저장소에 추가
   - 이 PR에는 `docs/indexnow.workflow.yml` 사본이 있습니다.
   - `gh` 토큰에 `workflow` 권한이 없어 push가 막혀 있어, GitHub 웹 UI에서 파일 추가(또는 `gh auth refresh -s workflow`)가 필요합니다.
5. Actions → **indexnow** → Run workflow 로 한 번 수동 실행해 제출 확인
   - `daily-snapshot` 워크플로가 성공하면 자동으로 이어서 실행됩니다.

## 5. 로컬에서 미리 보기 (키 없이)
```bash
node scripts/build.mjs
node scripts/indexnow-submit.mjs --dry-run
```
