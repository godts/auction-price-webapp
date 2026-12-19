# Cloudflare Pages 배포

2026-11-29에 Vercel에서 Cloudflare Pages로 옮겼습니다.

## 주소

| 구분 | 주소 |
| --- | --- |
| 실제 서비스 | https://auction.jacobtalktoyou.com |
| Pages 기본 주소 | https://auction-price-webapp.pages.dev |
| Vercel(백업) | https://auction-price-webapp.vercel.app |

- Cloudflare 프로젝트 이름: `auction-price-webapp` (프로덕션 브랜치 `main`)
- Cloudflare Account ID: `fc93ddf7298f3ed227691850ba27e1a4`
- DNS: 가비아(`jacobtalktoyou.com`)의 `auction` CNAME → `auction-price-webapp.pages.dev.` (TTL 600)
- SSL 인증서는 Cloudflare가 자동 발급·갱신합니다.

## 구조

- 화면 파일은 저장소 루트에 그대로 있습니다(`index.html`, `manifest.json`, 아이콘, `og-image.png`).
- API는 Cloudflare Pages Functions인 `functions/api/auction.js`가 `/api/auction`으로 응답합니다.
  Vercel용 `api/auction.js`는 백업 경로로 남겨 두었습니다(화면은 상대경로 `/api/auction`만 호출).
- `scripts/build-static.sh`가 배포용 `dist/`를 만듭니다. `.env`·`.git`·`api/`는 `dist/`에 들어가지 않습니다.

## 환경변수

Cloudflare 대시보드 → Workers & Pages → `auction-price-webapp` → Settings → Variables and Secrets
(프로덕션·프리뷰 모두):

- `DATA_GO_KR_SERVICE_KEY` (secret) — 공공데이터포털 인증키
- `MAFRA_API_KEY` (secret) — 같은 값(코드 호환용)
- `MAFRA_OPENAPI_KEY` (선택) — 농림축산식품 공공데이터포털(data.mafra.go.kr)에서 발급받는 **별도 키**.
  넣으면 1·2차 경로가 모두 죽었을 때 3차 경로로 `http://data.mafra.go.kr:7080` 오픈API를 씁니다
  (쥬키니호박·딸기 등 품목 코드와 산지까지 그대로 옵니다). 키가 없으면 이 경로는 조용히 건너뜁니다.
  발급: data.mafra.go.kr 회원가입 → 해당 데이터(전국 공영도매시장 실시간 경매정보) 오픈 API 신청 → API_KEY 확인.
- `GARAK_API_PASSWD` (secret, 2026-12-18) — 서울시농수산식품공사(가락시장) 공공데이터 「품목별등급별가격(도매시장법인거래)」
  오픈API의 인증번호(passwd). `/api/garak`(화면의 가락시장 등급별 시세 카드)이 씁니다. 값이 없으면 `/api/garak`는
  조용히 빈 결과(`noKey: true`)를 돌려주고 카드는 숨겨집니다. 금고에는 같은 이름(`GARAK_API_PASSWD`)으로 보관.
- `GARAK_API_ID` (선택, 평문) — 가락시장 오픈API 아이디. 없으면 기본 `16335`(수정불가 값).

로컬 개발용 값은 저장소에 커밋하지 않는 `.env`에 둡니다.

## 엣지 캐시 (2026-12-03)

`functions/api/auction.js`가 Cloudflare Cache API(`caches.default`)로 응답을 엣지에 담아 둡니다.
같은 조건을 다시 조회하면 원천을 부르지 않고 0.1~0.3초 안에 응답합니다.

- **요청 단위 캐시**: `날짜·품목·시장·산지·모드·자동최근일` 조합의 최종 응답 전체.
- **3차 경로 원천 캐시**: `날짜·품목코드·시장` 조합(산지 제외). 이 경로는 산지를 원천에서 거르지 못하고
  32개 시장을 모두 긁은 뒤 메모리에서 거르므로, 산지를 뺀 키로 담아 두고 요청마다 산지만 걸러 냅니다.
- **TTL**: 당일 실시간 120초, 마감·확정분(경매원천정보·농림축산식품 오픈API)과 지난 날짜 600초.
  오늘 날짜의 **‘아직 경락 없음’·‘직전 경락일 자료’** 응답은 30초만 담습니다(2026-12-07).
  아침에 원천이 잠시 비어 답한 것이 2분씩 ‘오늘 경락 없음’으로 굳어, 그사이 들어온 새 경락이 보이지 않던 일이 있었습니다.
- **과거 날짜 폴백**: 지난 날짜는 이미 확정된 자료라 그대로 믿지 않고, 실시간 경로가 **0건**이면 경매원천정보 → 농림축산식품 오픈API 순서로 한 번 더 확인합니다(2026-12-07). 가격 분석창의 날짜별 추이에서 그날만 빈 칸이 생기는 것을 막기 위한 것입니다.
  응답 헤더 `Cache-Control: public, max-age=<60 이하>, s-maxage=<TTL>`.
- **오류는 캐시하지 않음**: 503 `source_unavailable`·502는 `Cache-Control: no-store`이고 저장하지 않습니다.
- 일부 시장만 돌고 끝난(부분) 결과는 캐시하지 않습니다. 다만 대표 시장에서 0건이라 일부러 멈춘 결과는
  같은 조회 방식 안에서만 재사용합니다.
- 저장은 `waitUntil`로 응답 뒤에 미뤄 응답 시간을 늘리지 않습니다.
- 캐시는 데이터센터(콜로) 단위라 다른 지역의 첫 요청은 다시 원천을 부릅니다.
- 확인용 응답 헤더: `X-Cache: HIT|MISS`, `X-Cache-TTL`, `X-Mafra-Cache: HIT|MISS|NONE`.

Vercel 백업 경로(`api/auction.js`)에는 `caches`가 없어 자동으로 건너뜁니다(로직·응답은 동일).

### 가락시장 등급별 시세 경로 (`/api/garak`) — 2026-12-18

`functions/api/garak.js`가 `/api/garak`로 응답합니다. 화면의 **가락시장 등급별 시세** 카드(특·상·보통·하) 전용입니다.

- 원천: 서울시농수산식품공사(가락시장) 공공데이터 「(신)유통정보 - 품목별등급별가격(도매시장법인거래)」
  (`https://www.garak.co.kr/homepage/publicdata/dataJsonOpen.do`, `id=16335`, `dataid=data36`, `p_pos_gubun=1`, `s_pum_nm=2`).
- 호출: `GET /api/garak?item=쥬키니&date=20261218`. `item`은 품목명(표기 변형은 auction.js와 같은 `ITEM_VARIANTS` 표로 원천 표기로 이어서 시도).
  `s_pummok` 한글은 **UTF-8 URL 인코딩**으로 보냅니다(2026-12-18 실측: EUC-KR 인코딩은 0건).
- 응답: `{"date":"2026-12-18","item":"쥬키니","query":"쥬키니","source":"garak","rows":[{name,grade,unit,avg,min,max,fluc,prevAvg,prevRate,weekAvg,weekRate,yearAvg,yearRate,rowno}]}`.
  값에서 쉼표·공백을 떼고 음수·소수를 보존합니다. 쪽 크기 500행, 한 쪽이 꽉 차면 `pageidx`를 올려 이어 받습니다(최대 4쪽).
- 캐시: 엣지 캐시(`caches.default`)에 `날짜·검색어` 조합으로 담습니다. 당일 120초, 지난 날짜 600초, 오늘 빈 결과 30초(오전에 굳지 않게).
  `X-Cache: HIT|MISS` 헤더로 확인합니다. 오류는 캐시하지 않습니다(`no-store`).
- 값이 없거나 미지원 품목·휴장일: 200 + 빈 `rows`(화면은 오류 안내 없이 카드를 숨김). 인증번호 없음: 200 + `noKey: true`.
  원천 통신 실패·HTTP 500(잘못된 인증번호 포함): 503 `{"error":"source_unavailable","retryable":true}`.
- 인증번호는 응답·로그·캐시 키에 넣지 않습니다. 하루 호출 한도는 10,000회로, 캐시가 넘치지 않게 보호합니다.
- 단위 테스트: `node scripts/test-garak.mjs` — 값 파싱, 표기 변형, 응답 풀기, 날짜·캐시 규칙, `onRequest`의 URL·빈 결과·오류·페이지 연결(가짜 fetch).

### 정산 자료 경로 (`/api/history`) — 2026-12-07

`functions/api/history.js`가 `/api/history`로 응답합니다. `③ 날짜별 시세 추이`의 **최근 5개년** 보기 전용입니다.

- 원천: 농림축산식품 공공데이터포털 **「도매시장 정산 가격 정보」**(`Grid_20240625000000000653_1`).
  2020-01-01부터 정산이 끝난 날까지, 시장·법인·품목·품종·규격·등급·**산지**별 집계(평균·최고·최저·물량·총금액)를 줍니다.
  실시간 경매정보(`katRealTime2`)는 최근 약 30일만 보관해 1년 전을 볼 수 없습니다.
- 호출: 한 요청에 `WHSALCD`(도매시장 코드)가 필수라, 하루치를 32개 시장으로 나눠 부릅니다(요청당 서브요청 32개 ≤ 50).
  그래서 화면은 **날짜 1개 = API 1회**로 부르고, 한 해의 같은 시기(앞뒤 3일)를 연도별로 모아 연도 통계를 만듭니다.
- 캐시: 지난 연도 정산 자료는 바뀌지 않아 **7일**(`s-maxage=604800`), 최근 7일 안의 날짜는 정정이 있을 수 있어 **10분**(`s-maxage=600`) 담습니다.
  일부 시장만 돈 결과는 캐시하지 않습니다.
- 인증키: `MAFRA_OPENAPI_KEY`(농림축산식품 공공데이터포털 **회원 인증키**, 기존 실시간 API와 같은 키).
  「전국 공영도매시장 정산정보」 오픈API를 2026-12-07 신청·자동승인 받았습니다.

### 정산 품목 코드 확장·대량 수집 모드 (2026-12-19)

`하우스 작부달력`의 미연결 작물(고들빼기·고수·냉이·시금치 등)을 연결하려고 `functions/api/history.js`를 넓혔습니다.

- **`ITEM_CODES` 확장**: 23개 품목 → 113개 항목. 정산 자료(Grid_20240625000000000653_1)를 32개 시장·연중 13일 표본으로 실제 조회해 얻은
  LARGE/MID/SMALL 코드·이름을 기준으로 했습니다(예: 고들빼기 `10/22`, 고수 `10/52`, 냉이 `10/18`, 시금치 `10/08`, 쪽파 `12/03`, 감자 `05/01`).
  같은 표를 `functions/api/auction.js`에도 넣었습니다.
- **동적 코드 파라미터**: `/api/history?date=…&item=고들빼기&l=10&m=22[&s=01]`처럼 `l`·`m`·`s`로 코드를 직접 넘길 수 있습니다.
  `ITEM_CODES`에 없는 품목도 코드를 알면 조회됩니다.
- **`bulk=1` (수집용 집계 모드)**: `/api/history?bulk=1&date=2026-11-25&page=1&codes=10/22,10/52&mkt=110001,110008`
  — 시장마다 1000행씩 받아 지정 코드의 kg·원/kg 가중합·상자 합계만 돌려줍니다(`stats`). 응답은 `{date,page,markets:[{code,total,got}],stats}`.
  **원천 경로의 숫자는 쪽/쪽크기가 아니라 행 번호 범위(START_INDEX/END_INDEX)**입니다(예: `/1/1000` → 1~1000행, `/1001/2000` → 1001~2000행).
  무료 Workers의 CPU 한도(10ms) 때문에 한 요청에 시장 2곳을 넘기지 말고, 태그는 정규식 대신 `fastTag`(indexOf/slice)로 읽습니다.
  일부 시장이 빠진 응답(`partial: true`)은 캐시하지 않습니다.
- **`catalog=1` (점검·코드 확인 모드)**: `/api/history?catalog=1&date=…` — 그날 정산 자료의 LARGE/MID/SMALL 코드와 이름, 행 수를 모아 돌려줍니다.
- 품목 코드 OpenAPI(`Grid_20240626000000000668_1`)는 지금의 `MAFRA_OPENAPI_KEY`로는 `INFO-100`(인증키 유효하지 않음)이 나와,
  코드 목록은 위 `catalog=1`로 정산 자료에서 읽었습니다.
- 수집·집계 결과: `crop-planner-webapp/tools/collect_settle.py`(220일 × 32개 시장) → `aggregate_settle.py` → `data/market-settle.json`(68개 품목).
  영지버섯·오미자는 표본이 너무 드물어(순별 유효 값 6~7개) 연결하지 않았습니다.

## 품목 표기 변형 매칭 (2026-12-15)

`functions/api/auction.js`의 `ITEM_VARIANTS` 표가 같은 품목의 여러 표기를 잇습니다.
배열의 첫 값이 원천이 실제로 쓰는 표기이고, 나머지가 사용자가 입력할 수 있는 표기입니다.

| 사용자 입력 | 원천 품목명 |
| --- | --- |
| 주키니 · 주키니호박 | 쥬키니호박 (`호박/02`) |
| 샤인머스캣 · 샤인머스켓 · 머스캣 | 포도(샤인마스캇) |
| 메론 | 멜론 |
| 알배추 | 얼갈이배추(알배기) |
| 콜리플라워 | 칼리플라워 |

- 이 표는 ① 원천 조회 조건(`buildConditions`)과 ② 받은 뒤 품목명으로 거르는 단계(`filterByItem`)
  두 곳에 함께 쓰입니다. 예전에는 별칭(`ITEM_ALIASES`)으로 원천 조회는 했지만 거르는 단계에서
  `주키니`가 `쥬키니호박`과 글자로 맞지 않아 전부 걸러져 0건이 되었습니다.
- 별칭·품목 코드로 이미 품목이 좁혀진 경로에서 거르는 결과가 0건이면, 그 경로의 행을 그대로 씁니다
  (표에 없는 새 표기가 와도 0건으로 막히지 않게 하는 안전장치).
- 캐시 키에 `v=2`를 넣어, 수정 전에 0건으로 담긴 응답을 물려받지 않습니다.
- 점검: `node scripts/test-item-search.mjs [YYYY-MM-DD]` — 여러 표기로 `/api`를 직접 불러
  건수·매칭 조건·실제 품목명을 표로 찍습니다(`.env`의 인증키 사용, 원천 API 실호출).

## 수동 배포

```bash
cd projects/auction-price-webapp
./scripts/build-static.sh
CLOUDFLARE_API_TOKEN=<Pages 편집 권한 토큰> \
CLOUDFLARE_ACCOUNT_ID=fc93ddf7298f3ed227691850ba27e1a4 \
npx wrangler pages deploy dist --project-name=auction-price-webapp --branch=main
```

`--branch=main`이면 프로덕션 배포가 됩니다(그 외 브랜치는 프리뷰 주소).

### 주의 — wrangler는 반드시 이 프로젝트 폴더에서 실행 (2026-12-14)

다른 폴더(예: `~/.tools/wrangler`)에서 `wrangler pages deploy /…/dist`를 실행하면 **정적 파일만 올라가고
Functions(`functions/`)가 빠진 채 배포**됩니다. 이때 화면은 정상처럼 보이지만 `/api/auction` 요청이
`index.html`(HTML)을 돌려줘 조회가 실패합니다. 2026-12-14에 이 방식으로 배포해 13분쯤 이 상태가 있었고,
2026-12-19 08:3x에도 같은 실수로 약 6분간 같은 상태가 있었습니다(같은 명령을 이 폴더에서 다시 실행해 즉시 복구).
실행 위치를 헷갈리지 않도록, `wrangler` 실행 파일은 절대경로로 부르더라도 **작업 폴더(cwd)는 반드시
`projects/auction-price-webapp`** 으로 둡니다.

- Functions가 실렸는지는 배포 출력의 **`✨ Uploading Functions bundle`** 줄로 확인합니다. 이 줄이 없으면 빠진 것입니다.
- 배포 뒤 `curl -s https://auction.jacobtalktoyou.com/api/auction?item=배추 | head -c 80`로 JSON(`{"demo":…`)인지 확인합니다.
  HTML(`<!DOCTYPE html>`)이 나오면 Functions가 빠진 배포입니다.
- 같은 명령을 **이 폴더에서** 다시 실행하면 바로 고쳐집니다(정적 파일은 재사용되어 빠름).

## 자동배포 상태

`.github/workflows/cloudflare-pages.yml`이 준비되어 있지만 아직 저장소에 올리지 않았습니다.
GitHub 앱 권한(`workflows`, `secrets`)이 없어 푸시·시크릿 등록이 막혀 있어서, 아래 중 하나가 필요합니다.

1. GitHub 저장소 Settings → Secrets and variables → Actions 에 `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` 추가 + 워크플로 파일을 GitHub 화면에서 직접 추가
2. Cloudflare Pages 대시보드에서 GitHub 저장소를 연결(GitHub 로그인 필요) — 이후 푸시하면 자동 배포
