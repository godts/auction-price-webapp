// Cloudflare Pages Function — /api/auction
// Vercel용 api/auction.js(Serverless Function)와 로직·응답 형식이 동일합니다.
// 필요 환경변수: DATA_GO_KR_SERVICE_KEY (또는 MAFRA_API_KEY) — data.go.kr (15141808 / 15141810)
//
// 품목 조회 방식 (2026-11-27 수정)
// ------------------------------------------------------------------
// 원천 API의 대분류 코드(gds_mclsf_cd)는 품목별로 유일하지 않습니다.
// 예를 들어 무·오이·배추·양파가 모두 01로 내려오고, 딸기는 04, 시금치는 08입니다.
// 그래서 코드로 품목을 고르면 다른 품목이 섞여 500건 한도를 채우거나,
// 아예 결과가 0건이 됩니다(딸기·토마토·배추·무·양파·대파·사과·감귤 등).
// 이 프록시는 대신 품목명(gds_mclsf_nm / gds_sclsf_nm / corp_gds_item_nm)으로
// 조회합니다. 정확한 품목명을 먼저 보고, 없으면 부분 일치로 넓혀 갑니다.
// '쥬키니'처럼 품목명이 아닌 별칭은 ITEM_ALIASES에서 실제 품목명으로 바꿔 줍니다.
//
// 원천 장애 대응 (2026-12-03 수정)
// ------------------------------------------------------------------
// 원천이 죽어 있으면(게이트웨이가 OpenAPI_ServiceResponse/cmmMsgHeader 오류를 돌려줌)
// 조건을 바꿔 5번 다시 부르는 것은 의미가 없습니다. 같은 서버가 같은 오류를 돌려주기
// 때문입니다. 그래서 이제는
//   1) 첫 호출에서 '서비스 오류'를 만나면 그 자리에서 조건 반복을 멈추고,
//   2) 곧바로 다른 경로(경매원천정보 = 마감 후 확정 데이터)로 한 번 넘어가며,
//   3) 그 경로까지 실패하면 200 + 빈 결과가 아니라 503 + error:"source_unavailable"을
//      돌려줍니다. 화면은 이 값으로 "일시적 연결 지연" 안내를 띄웁니다.
// 200에 rows:[]를 돌려주면 화면이 '조회 결과 없음'과 '원천 장애'를 구분하지 못해
// 아무 안내 없이 '-'만 보이던 것이 원인이었습니다.
//
// 3차 경로 (2026-12-03 추가)
// ------------------------------------------------------------------
// 위 두 경로가 모두 실패하면 농림축산식품 공공데이터포털 오픈 API
// (data.mafra.go.kr:7080)를 마지막으로 한 번 더 시도합니다. 환경변수
// MAFRA_OPENAPI_KEY 가 있어야 동작하며, 없으면 조용히 건너뜁니다.

const REALTIME_URL = "https://apis.data.go.kr/B552845/katRealTime2/trades2";
const ORIGIN_URL = "https://apis.data.go.kr/B552845/katOrigin/trades";
const PAGE_ROWS = 1000;
// 한 번의 원천 호출에 걸어 두는 시간. 이 시간을 넘기면 그 호출은 실패로 보고
// 다음 조건으로 넘어가지 않고 곧바로 다른 경로로 넘어갑니다.
const ATTEMPT_TIMEOUT_MS = 5000;
// 조건을 넓혀 가며 여러 번 부를 때 전체에 걸어 두는 시간(넘으면 다른 경로로 넘어갑니다).
const WIDEN_BUDGET_MS = 9000;
// 요청 하나가 원천 응답을 기다리는 전체 시간. 화면은 24초에 끊으므로 그 아래로 잡습니다.
const WALL_BUDGET_MS = 21000;
// 오늘 날짜에 자료가 없을 때 며칠 전까지 거슬러 올라가 볼지.
const FALLBACK_DAYS = 3;

// ── 엣지 캐시 (2026-12-03 추가) ────────────────────────────────
// Cloudflare Cache API(caches.default)에 응답을 담아 두고, 같은 조건의 다음 요청은
// 원천을 다시 두드리지 않고 곧바로 돌려줍니다(엣지 데이터센터 단위 캐시).
//
// 두 층으로 둡니다.
//   1) 요청 단위 캐시: (날짜·품목·시장·산지·모드·자동최근일) 조합의 최종 응답 전체.
//      같은 조건을 다시 조회하면 원천 호출 없이 0.1초 안에 끝납니다.
//   2) 3차 경로(농림축산식품 공공데이터포털) 원천 캐시: (날짜·품목코드·시장) 조합.
//      이 경로는 산지 필터를 원천에서 지원하지 않아 32개 시장을 모두 긁은 뒤
//      메모리에서 산지로 거릅니다. 그래서 산지를 뺀 키로 캐시해 두면, 누군가
//      '논산'으로 조회한 직후 '진주'나 '산지 전체'로 바꿔도 32개 시장을 다시
//      부르지 않고 캐시된 결과에서 0.1초 만에 산지만 걸러 응답합니다.
//
// TTL: 당일 실시간(realtime) 120초, 마감·확정분(origin/mafra)·지난 날짜 600초.
// 오류 응답(4xx·5xx)은 절대 캐시하지 않습니다(Cache-Control: no-store).
// 저장은 waitUntil로 미뤄 응답 시간을 늘리지 않습니다.
const CACHE_TTL_REALTIME = 120;
const CACHE_TTL_SETTLED = 600;
const CACHE_PATH = "__edge_cache";

// caches.default는 Cloudflare Workers/Pages에서만 있습니다(Vercel 백업 경로에서는 없음).
function edgeCache() {
  try {
    if (typeof caches !== "undefined" && caches && caches.default) return caches.default;
  } catch (_) {}
  return null;
}

// 캐시 키는 요청과 같은 오리진(같은 존) 안에서 만듭니다.
// 파라미터 순서가 달라도 같은 키가 되도록 이름순으로 정렬합니다.
function cacheKeyRequest(origin, kind, params) {
  const qs = Object.keys(params)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k] == null ? "" : params[k])}`)
    .join("&");
  return new Request(`${origin}/${CACHE_PATH}/${kind}?${qs}`, { method: "GET" });
}

// 응답 본문(payload)에 맞는 캐시 TTL(초). 0이면 캐시하지 않습니다.
function cacheTtlFor(payload, requestedDate) {
  if (!payload || payload.error) return 0;
  if (payload.source === "origin" || payload.source === "mafra") return CACHE_TTL_SETTLED;
  // 지난 날짜는 이미 확정된 자료라 오래 담아 둬도 됩니다.
  if (requestedDate && requestedDate < kstTodayIso()) return CACHE_TTL_SETTLED;
  // 오늘 날짜의 '아직 경락 없음'·'직전 경락일 자료' 응답은 30초만 담습니다(2026-12-07).
  // 아침에 원천이 한 번 비어 답한 것이 2분씩 '오늘 경락 없음'으로 굳어, 그사이 들어온
  // 새 경락이 보이지 않던 일이 있었습니다(가격 분석의 날짜별 조회도 같은 캐시를 씁니다).
  if (payload.isFallbackDate || !Array.isArray(payload.rows) || !payload.rows.length) return 30;
  return CACHE_TTL_REALTIME;
}

function cacheControlFor(ttl) {
  if (!ttl) return "no-store";
  // 브라우저는 TTL의 절반(최대 60초)만, 엣지·중계 캐시는 TTL만큼 담아 둡니다.
  return `public, max-age=${Math.min(60, Math.floor(ttl / 2))}, s-maxage=${ttl}, stale-while-revalidate=300`;
}

// 별칭 → 원천 API의 중분류명(item) + 소분류코드(sclsf)
const ITEM_ALIASES = [
  { keywords: ["쥬키니", "주키니"], item: "호박", sclsf: "02" },
  { keywords: ["애호박"], item: "호박", sclsf: "01" },
  { keywords: ["단호박"], item: "호박", sclsf: "05" },
  { keywords: ["늙은호박"], item: "호박", sclsf: "03" },
  { keywords: ["풋호박"], item: "호박", sclsf: "04" },
];

// ── 품목 표기 변형 사전 (2026-12-15 추가) ──────────────────────────
// 같은 품목을 사람마다 다르게 적습니다(주키니/쥬키니, 샤인머스캣/샤인마스캇,
// 메론/멜론, 알배추/알배기, 콜리플라워/칼리플라워). 원천은 한 표기만 씁니다.
// 그래서 다른 표기로 검색하면 ① 원천 조회에서 0건이 되거나(샤인머스캣·메론),
// ② 별칭으로 원천 조회는 했는데 받은 뒤 품목명으로 한 번 더 거르는 단계에서
//    글자가 달라 전부 걸러져 0건이 되었습니다(2026-12-15 '주키니' 0건의 원인).
// 이제는 표기 묶음을 두고, ① 원천 조회 조건 ② 받은 뒤 거르는 조건 두 곳에서
// 같은 묶음을 씁니다. 배열의 첫 값이 원천이 실제로 쓰는 표기입니다(먼저 시도).
const ITEM_VARIANTS = [
  ["쥬키니", "주키니"],
  ["쥬키니호박", "주키니호박"],
  ["샤인", "샤인머스캣", "샤인머스켓", "샤인마스캇", "샤인마스켓"],
  ["마스캇", "머스캣", "머스켓"],
  ["멜론", "메론"],
  ["알배기", "알배추", "알배기배추"],
  ["칼리플라워", "콜리플라워", "꽃양배추"],
];

// 띄어쓰기·대소문자를 지운 비교용 문자열('쥬키니 호박'과 '쥬키니호박'을 같게 봅니다).
function squash(s) {
  return String(s == null ? "" : s).replace(/\s+/g, "").toLowerCase();
}

// 검색어 하나에서 ① 받은 행을 거를 때 쓸 표기들(needles) ② 원천에 시도할 표기들(queries).
// 묶음은 검색어가 그 표기를 그대로 담고 있을 때만 씁니다('배추'가 '알배추' 묶음으로
// 새어 들어가 알배기만 보이는 일을 막습니다).
function itemVariantsOf(term) {
  const t = squash(term);
  if (!t) return { needles: [], queries: [] };
  const needles = new Set([t]);
  const queries = [];
  for (const group of ITEM_VARIANTS) {
    if (!group.some((k) => t === squash(k) || t.includes(squash(k)))) continue;
    group.forEach((k) => needles.add(squash(k)));
    // 원천 표기를 먼저, 그다음 사용자가 적은 표기를 시도합니다.
    queries.push(group[0], term.trim());
  }
  return { needles: Array.from(needles), queries };
}

// 3) 농림축산식품 공공데이터포털 오픈 API — 2026-12-03 추가
// ------------------------------------------------------------------
// data.go.kr ↔ aT 연동이 끊겨도(2026-12-03에는 aT 오픈API 자체가 장애),
// 같은 경락 자료를 농림축산식품 공공데이터포털 게이트웨이가 따로 내려줍니다.
// 2026-12-03 Cloudflare 엣지(PDX 콜로)에서 직접 확인한 사실:
//   GET http://data.mafra.go.kr:7080/openapi/sample/xml/Grid_20240625000000000654_1/1/5
//       ?SALEDATE=20261202&WHSALCD=&LARGE=09&MID=02&SMALL=02
//   → 200, 쥬키니호박 165건(전국). 항목 이름이 기존 rows와 거의 그대로 맞습니다
//     (SBIDTIME·WHSALCD·WHSALNAME·CMPNAME·MIDNAME/SMALLNAME·SANNAME·STD·QTY·COST).
// WHSALCD를 비우면 전국 시장을 한 번에 주고, LARGE/MID/SMALL로 품목을 좁힙니다.
// 다만 API_KEY가 있어야 하고, 샘플 키(sample)는 1회 5건까지만 돌려줍니다.
// 그래서 정식 키(환경변수 MAFRA_OPENAPI_KEY)가 설정된 경우에만 이 경로를 씁니다.
// 키가 없으면 이 경로는 아예 건너뜁니다(없는 경로를 흉내 내지 않습니다).
const MAFRA_BASE = "http://data.mafra.go.kr:7080/openapi";
const MAFRA_GRID = "Grid_20240625000000000654_1"; // 도매시장 실시간 경락 정보
const MAFRA_PAGE_ROWS = 1000;

// 검색어 → 오픈 API 품목 코드(LARGE·MID·SMALL). aT 표준코드 체계이며
// 09/02/02(쥬키니호박)·08/04(딸기)·09/01(오이)는 2026-12-03에 실제 응답으로 확인했습니다.
const ITEM_CODES = [
  { keywords: ["쥬키니", "주키니"], large: "09", mid: "02", small: "02" },
  { keywords: ["쥬키니호박", "주키니호박"], large: "09", mid: "02", small: "02" },
  { keywords: ["애호박"], large: "09", mid: "02", small: "01" },
  { keywords: ["단호박"], large: "09", mid: "02", small: "05" },
  { keywords: ["늙은호박"], large: "09", mid: "02", small: "03" },
  { keywords: ["풋호박"], large: "09", mid: "02", small: "04" },
  { keywords: ["호박"], large: "09", mid: "02" },
  { keywords: ["딸기"], large: "08", mid: "04" },
  { keywords: ["방울토마토"], large: "08", mid: "06" },
  { keywords: ["토마토"], large: "08", mid: "03" },
  { keywords: ["수박"], large: "08", mid: "01" },
  { keywords: ["참외"], large: "08", mid: "02" },
  { keywords: ["멜론", "메론"], large: "08", mid: "05" },
  { keywords: ["오이"], large: "09", mid: "01" },
  { keywords: ["가지"], large: "09", mid: "03" },
  { keywords: ["배추", "고랭지배추"], large: "10", mid: "01" },
  { keywords: ["얼갈이배추", "알배기", "알배추"], large: "10", mid: "02" },
  { keywords: ["봄동배추", "봄동"], large: "10", mid: "03" },
  { keywords: ["양배추"], large: "10", mid: "04" },
  { keywords: ["상추"], large: "10", mid: "05" },
  { keywords: ["열무"], large: "10", mid: "06" },
  { keywords: ["순무"], large: "10", mid: "07" },
  { keywords: ["시금치"], large: "10", mid: "08" },
  { keywords: ["미나리"], large: "10", mid: "09" },
  { keywords: ["부추"], large: "10", mid: "10" },
  { keywords: ["깻잎", "들깨잎", "들깨(잎)"], large: "10", mid: "11" },
  { keywords: ["쑥갓"], large: "10", mid: "12" },
  { keywords: ["갓"], large: "10", mid: "13" },
  { keywords: ["근대"], large: "10", mid: "14" },
  { keywords: ["아욱"], large: "10", mid: "15" },
  { keywords: ["냉이"], large: "10", mid: "18" },
  { keywords: ["달래"], large: "10", mid: "20" },
  { keywords: ["고들빼기"], large: "10", mid: "22" },
  { keywords: ["신선초"], large: "10", mid: "28" },
  { keywords: ["청경채"], large: "10", mid: "31" },
  { keywords: ["고수"], large: "10", mid: "52" },
  { keywords: ["무", "고랭지무", "무청"], large: "11", mid: "01" },
  { keywords: ["알타리무"], large: "11", mid: "02" },
  { keywords: ["당근"], large: "11", mid: "03" },
  { keywords: ["우엉"], large: "11", mid: "04" },
  { keywords: ["연근"], large: "11", mid: "05" },
  { keywords: ["토란"], large: "11", mid: "06" },
  { keywords: ["양파"], large: "12", mid: "01" },
  { keywords: ["대파"], large: "12", mid: "02" },
  { keywords: ["쪽파"], large: "12", mid: "03" },
  { keywords: ["실파"], large: "12", mid: "04" },
  { keywords: ["풋고추"], large: "12", mid: "05" },
  { keywords: ["꽈리고추"], large: "12", mid: "06" },
  { keywords: ["건고추"], large: "12", mid: "07" },
  { keywords: ["홍고추"], large: "12", mid: "08" },
  { keywords: ["마늘"], large: "12", mid: "09" },
  { keywords: ["잎마늘", "풋마늘"], large: "12", mid: "09", small: "05" },
  { keywords: ["생강"], large: "12", mid: "10" },
  { keywords: ["양상추", "결구상추"], large: "13", mid: "01" },
  { keywords: ["피망", "단고추"], large: "13", mid: "02" },
  { keywords: ["치커리"], large: "13", mid: "03" },
  { keywords: ["치커리(치콘)", "치콘"], large: "13", mid: "03", small: "07" },
  { keywords: ["셀러리"], large: "13", mid: "04" },
  { keywords: ["적채"], large: "13", mid: "05" },
  { keywords: ["브로콜리", "브로콜리(고랭지)", "고랭지브로콜리"], large: "13", mid: "06" },
  { keywords: ["케일"], large: "13", mid: "07" },
  { keywords: ["파슬리", "파세리", "향미나리"], large: "13", mid: "08" },
  { keywords: ["비트"], large: "13", mid: "11" },
  { keywords: ["컬리플라워", "칼리플라워", "콜리플라워", "꽃양배추"], large: "13", mid: "12" },
  { keywords: ["아스파라거스"], large: "13", mid: "15" },
  { keywords: ["파프리카"], large: "13", mid: "26" },
  { keywords: ["로메인"], large: "13", mid: "28" },
  { keywords: ["취나물", "참취", "참취(취나물)"], large: "14", mid: "01" },
  { keywords: ["곰취", "곰취나물"], large: "14", mid: "01", small: "04" },
  { keywords: ["고사리"], large: "14", mid: "02" },
  { keywords: ["두릅"], large: "14", mid: "03" },
  { keywords: ["참나물", "파드득나물"], large: "14", mid: "06" },
  { keywords: ["도라지"], large: "14", mid: "07" },
  { keywords: ["마(산약)", "산약", "마"], large: "14", mid: "08" },
  { keywords: ["더덕"], large: "14", mid: "09" },
  { keywords: ["돌나물"], large: "14", mid: "11" },
  { keywords: ["세발나물", "새발나물"], large: "14", mid: "42" },
  { keywords: ["참깨"], large: "16", mid: "01" },
  { keywords: ["들깨", "들깨(종실)"], large: "16", mid: "02" },
  { keywords: ["땅콩"], large: "16", mid: "03" },
  { keywords: ["유채"], large: "16", mid: "06" },
  { keywords: ["느타리버섯", "느타리"], large: "17", mid: "01" },
  { keywords: ["양송이버섯", "양송이"], large: "17", mid: "02" },
  { keywords: ["표고버섯", "표고"], large: "17", mid: "04" },
  { keywords: ["팽이버섯", "팽이"], large: "17", mid: "05" },
  { keywords: ["만가닥버섯"], large: "17", mid: "06" },
  { keywords: ["영지버섯", "영지"], large: "17", mid: "09" },
  { keywords: ["새송이버섯", "새송이"], large: "17", mid: "11" },
  { keywords: ["수삼", "인삼"], large: "18", mid: "01" },
  { keywords: ["황기"], large: "19", mid: "24" },
  { keywords: ["오미자"], large: "19", mid: "30" },
  { keywords: ["보리", "일반보리", "맥주보리"], large: "02", mid: "01" },
  { keywords: ["콩"], large: "03", mid: "01" },
  { keywords: ["풋콩"], large: "03", mid: "01", small: "10" },
  { keywords: ["팥"], large: "03", mid: "02" },
  { keywords: ["완두"], large: "03", mid: "04" },
  { keywords: ["강낭콩"], large: "03", mid: "05" },
  { keywords: ["옥수수"], large: "04", mid: "01" },
  { keywords: ["수수"], large: "04", mid: "03" },
  { keywords: ["메밀"], large: "04", mid: "04" },
  { keywords: ["감자"], large: "05", mid: "01" },
  { keywords: ["고구마"], large: "05", mid: "02" },
  { keywords: ["사과"], large: "06", mid: "01" },
  { keywords: ["배"], large: "06", mid: "02" },
  { keywords: ["포도", "샤인머스캣", "샤인머스켓", "샤인마스캇", "샤인마스켓", "머스캣", "머스켓"], large: "06", mid: "03" },
  { keywords: ["복숭아"], large: "06", mid: "04" },
  { keywords: ["단감"], large: "06", mid: "05" },
  { keywords: ["자두"], large: "06", mid: "08" },
  { keywords: ["감귤"], large: "06", mid: "14" },
  { keywords: ["매실"], large: "06", mid: "25" },
  { keywords: ["블루베리"], large: "06", mid: "59" },
  { keywords: ["밤"], large: "07", mid: "01" },
  { keywords: ["대추"], large: "07", mid: "02" },
];

// 한 글자 키워드(무·배)는 검색어가 그것과 똑같을 때만 씁니다.
// (그렇지 않으면 '무화과'가 무로, '배추'가 배로 잘못 잡힙니다.)
function findItemCode(term) {
  const t = (term || "").trim();
  if (!t) return null;
  // 정확히 같은 이름 우선
  const exact = ITEM_CODES.find((c) => c.keywords.includes(t));
  if (exact) return exact;
  // '쥬키니호박'처럼 검색어가 품목명으로 시작하거나, 검색어가 품목명의 앞부분일 때만 잡습니다.
  // ('양배추'가 '배추'로, '무화과'가 '무'로 잘못 잡히는 것을 막습니다.)
  const cands = ITEM_CODES.filter((c) => c.keywords.some((k) => k.length >= 2 && (t.startsWith(k) || k.startsWith(t))));
  if (!cands.length) return null;
  const longest = (c) => Math.max(...c.keywords.map((k) => k.length));
  cands.sort((a, b) => longest(b) - longest(a));
  return cands[0];
}

function mafraText(block, tag) {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  if (!m) return "";
  return m[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

// 오픈 API의 규격 표기는 "10.000kg상자"처럼 소수점이 붙습니다. 화면 표기용으로 다듬습니다.
function cleanMafraStd(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  return s
    .replace(/(\d)\.0+(?=\D|$)/g, "$1")
    .replace(/([a-zA-Z])([가-힣])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

function mapMafraRow(r) {
  const qty = Number(r.QTY || 0);
  const cost = Number(r.COST || 0);
  const smallname = (r.SMALLNAME || r.MIDNAME || "").trim();
  const haystack = [r.LARGENAME, r.MIDNAME, r.SMALLNAME, smallname].filter(Boolean).join(" ");
  return {
    sbidtime: r.SBIDTIME || "",
    whsalcd: r.WHSALCD || "",
    whsalname: r.WHSALNAME || "",
    cmpname: r.CMPNAME || "",
    smallname,
    sanname: r.SANNAME || "",
    std: cleanMafraStd(r.STD),
    qty,
    cost,
    haystack,
  };
}

// 화면의 도매시장 선택지와 같은 32개 공영도매시장 코드.
// 이 오픈 API는 도매시장 코드(WHSALCD)가 필수라서, '전체 도매시장' 조회는
// 이 목록을 6개씩 묶어 병렬로 부릅니다.
const MAFRA_MARKETS = [
  "110001", "110008", "230001", "230003", "310101", "310401", "310901", "311201",
  "250001", "250003", "330101", "330201", "340101", "240001", "240004", "350101",
  "350301", "350402", "360301", "210001", "210009", "220001", "380201", "370101",
  "370401", "371501", "380101", "380303", "380401", "320101", "320201", "320301",
];
const MAFRA_BUDGET_MS = 15000; // 3차 경로 전체에 걸어 두는 시간(화면은 24초에 끊습니다)
const MAFRA_CONCURRENCY = 8; // 한 번에 동시에 부르는 시장 수

// 첫 묶음으로 쓰는 대표 시장(서울가락·인천남촌·광주각화·대구북부·부산엄궁·수원).
// 이 여섯 곳에서 그날 경락이 한 건도 없으면 그날은 경락이 없는 날(휴장·경매 전)로 보고
// 나머지 시장은 부르지 않습니다. 그래야 '오늘 → 어제'로 넘어가는 데 드는 시간이
// 한 묶음(약 2초)으로 끝납니다. (32곳을 다 돌면 12초라, 오늘·어제를 연달아 돌면
// 화면 제한 시간 18초를 넘겼습니다.)
const MAFRA_PROBE_MARKETS = ["110001", "230001", "240001", "220001", "210001", "310101"];
const MAFRA_ORDERED = MAFRA_PROBE_MARKETS.concat(MAFRA_MARKETS.filter((m) => !MAFRA_PROBE_MARKETS.includes(m)));

// 한 시장분 조회. XML을 정규식으로 풀어 씁니다(Worker에는 DOMParser가 없습니다).
async function fetchMafraMarket(dateIso, marketCode, code, apiKey, timeoutMs) {
  const params = [
    `SALEDATE=${dateIso.replace(/-/g, "")}`,
    `WHSALCD=${encodeURIComponent(marketCode)}`,
    `LARGE=${code.large}`,
    `MID=${code.mid}`,
  ];
  if (code.small) params.push(`SMALL=${code.small}`);
  const url = `${MAFRA_BASE}/${encodeURIComponent(apiKey)}/xml/${MAFRA_GRID}/1/${MAFRA_PAGE_ROWS}?${params.join("&")}`;

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer = 0;
  if (controller) {
    timer = setTimeout(() => {
      try { controller.abort(); } catch (_) {}
    }, timeoutMs);
  }
  try {
    const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
    const text = await res.text();
    const errCode = mafraText(text, "code");
    if (errCode && errCode !== "INFO-000") {
      return { error: { kind: "service", code: errCode, message: mafraText(text, "message") } };
    }
    const blocks = text.match(/<row>[\s\S]*?<\/row>/g) || [];
    const items = blocks.map((b) => {
      const r = {};
      for (const tag of ["SALEDATE", "WHSALCD", "WHSALNAME", "CMPCD", "CMPNAME", "LARGE", "LARGENAME", "MID", "MIDNAME", "SMALL", "SMALLNAME", "SANCD", "SANNAME", "COST", "QTY", "STD", "SBIDTIME"]) {
        r[tag] = mafraText(b, tag);
      }
      return r;
    });
    const totalMatch = text.match(/<totalCnt>(\d+)<\/totalCnt>/);
    const total = totalMatch ? Number(totalMatch[1]) : items.length;
    return { items, total };
  } catch (_) {
    return { error: { kind: "network" } };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// 농림축산식품 공공데이터포털에서 하루치 경락 자료를 받아 옵니다.
//   { items, total, partial, markets, stoppedEmpty }   정상 응답(0건 포함)
//   { error: { kind, ... } }                          키 없음·품목 코드 없음·전부 실패
// opts.deadline  : 이 시각(ms)을 넘기면 남은 시장은 부르지 않습니다.
// opts.stopIfEmpty: 첫 묶음(대표 시장 6곳)에서 한 건도 없으면 나머지 시장은 부르지 않고
//                   '그날은 경락 없음'으로 끝냅니다(다음 날짜로 빨리 넘어가기 위해).
// 시장 호출은 6개씩 묶어 기다리는 대신, 하나가 끝나면 바로 다음 시장을 채우는
// 방식(연결 6개 유지)입니다. 묶음으로 기다리면 그 묶음에서 느린 시장 하나가
// 나머지 다섯 자리를 비우게 되어, 32개 시장을 다 도는 데 시간이 모자랐습니다.
async function fetchMafra(dateIso, market, item, apiKey, opts) {
  const o = opts || {};
  if (!apiKey) return { error: { kind: "no_key" } };
  const code = findItemCode(item);
  if (!code) return { error: { kind: "no_item_code" } };

  // 원천 캐시 키에는 산지를 넣지 않습니다(이 경로는 산지를 원천에서 거르지 못하므로).
  // 첫 묶음 크기(probeCount)와 조기 종료 여부(stopIfEmpty)는 결과의 범위를 바꾸므로 키에 넣습니다.
  const cache = edgeCache();
  const fanKey = cache && o.origin
    ? cacheKeyRequest(o.origin, "mafra", {
        date: dateIso,
        market: market || "all",
        l: code.large,
        m: code.mid,
        s: code.small || "",
        p: String(o.probeCount || 0),
        e: o.stopIfEmpty ? "1" : "0",
      })
    : null;
  if (fanKey) {
    try {
      const hit = await cache.match(fanKey);
      if (hit) {
        const data = await hit.json();
        return {
          items: Array.isArray(data.items) ? data.items : [],
          total: Number(data.total || 0),
          partial: false,
          markets: data.markets || null,
          stoppedEmpty: !!data.stoppedEmpty,
          cache: "HIT",
        };
      }
    } catch (_) {}
  }

  const targets = market ? [market] : MAFRA_ORDERED.slice();
  const started = Date.now();
  const deadline = Math.min(o.deadline || started + MAFRA_BUDGET_MS, started + MAFRA_BUDGET_MS);
  const items = [];
  let total = 0;
  let ok = 0;
  let failed = 0;
  let lastError = null;
  let next = 0;
  let done = 0;
  let stoppedEmpty = false;
  const firstBatch = Math.min(o.probeCount || MAFRA_CONCURRENCY, targets.length);

  const runOne = async (m) => {
    const left = Math.max(2500, Math.min(8000, deadline - Date.now()));
    const r = await fetchMafraMarket(dateIso, m, code, apiKey, left);
    done += 1;
    if (r.error) {
      failed += 1;
      lastError = r.error;
    } else {
      ok += 1;
      total += r.total;
      for (const it of r.items) items.push(it);
    }
  };

  const running = new Set();
  const launch = () => {
    if (next >= targets.length) return;
    // 남은 시간이 없으면 남은 시장은 부르지 않고 끝냅니다.
    if (Date.now() > deadline - 2500) {
      next = targets.length;
      return;
    }
    const m = targets[next];
    next += 1;
    const p = runOne(m).finally(() => running.delete(p));
    running.add(p);
  };

  for (let k = 0; k < firstBatch; k += 1) launch();
  while (running.size) {
    await Promise.race(running);
    // 대표 시장 묶음이 다 돌았는데 한 건도 없으면 그날은 경락이 없는 것으로 봅니다.
    if (o.stopIfEmpty && ok > 0 && !items.length && done >= firstBatch) {
      stoppedEmpty = true;
      next = targets.length;
    }
    // 1,000건 한도를 넘겨 쌓이지 않게 합니다.
    if (items.length >= MAFRA_PAGE_ROWS * 4) next = targets.length;
    while (running.size < MAFRA_CONCURRENCY && next < targets.length) {
      // 대표 시장이 벌써 0건을 돌려줬다면, 첫 묶음 결과를 보고 다음 시장을 부를지 정합니다.
      if (o.stopIfEmpty && ok > 0 && done < firstBatch) break;
      launch();
    }
  }

  const skipped = Math.max(0, targets.length - done);
  const markets = { tried: targets.length, ok, failed, skipped };
  if (!ok) return { error: lastError || { kind: "network" }, markets };
  // partial = '시장을 다 돌지 못해 일부 시장 자료가 빠졌다'. 대표 시장이 비어 일부러 멈춘
  // 경우(stoppedEmpty: 오늘 아직 경락 없음)는 누락이 아니므로 partial로 치지 않습니다(2026-12-19).
  const out = { items, total: Math.max(total, items.length), partial: !stoppedEmpty && failed + skipped > 0, markets, stoppedEmpty, cache: "MISS" };

  // 일부 시장을 건너뛴 결과(partial)는 캐시하지 않습니다. 다음 요청이 그 빈 부분을
  // 캐시에서 그대로 받아 영영 빠진 채로 보이기 때문입니다.
  // 다만 '대표 시장에서 0건이라 일부러 멈춘' 결과(stoppedEmpty)는 그 자체가 답이므로
  // 같은 조회 방식(p·e 키) 안에서만 재사용합니다.
  if (fanKey && (!out.partial || out.stoppedEmpty)) {
    const ttl = dateIso < kstTodayIso() ? CACHE_TTL_SETTLED : CACHE_TTL_REALTIME;
    const toStore = new Response(
      JSON.stringify({ items, total: out.total, markets, stoppedEmpty }),
      { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": `public, s-maxage=${ttl}` } }
    );
    const p = cache.put(fanKey, toStore).catch(() => {});
    if (typeof o.waitUntil === "function") o.waitUntil(p);
  }
  return out;
}


function toIsoDate(raw) {
  const s = (raw || "").replace(/[^0-9]/g, "");
  if (s.length === 8) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  const now = new Date(Date.now() + 9 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

// 한국 시간 기준 오늘 날짜(YYYY-MM-DD). 서버 시간대와 상관없이 맞춥니다.
function kstTodayIso() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

// '2026-12-03' 에서 하루 전·이틀 전 날짜를 구합니다.
function shiftIsoDate(iso, deltaDays) {
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(t)) return iso;
  return new Date(t + deltaDays * 86400000).toISOString().slice(0, 10);
}

function displayName(r) {
  const m = (r.gds_mclsf_nm || "").trim();
  const s = (r.gds_sclsf_nm || "").trim();
  if (s && (!m || s.includes(m))) return s;
  if (s) return `${m}(${s})`;
  return m || (r.corp_gds_item_nm || "").trim();
}

// 원천 API의 unit_qty는 "1.000", "0.500", "10.000"처럼 소수 셋째 자리까지
// 문자열로 내려옵니다. 화면에 "1.000kg"이 아니라 "1kg"으로 보이게 정리합니다.
function cleanQty(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  const n = Number(s.replace(/,/g, ""));
  if (Number.isFinite(n)) return String(n);
  return s;
}

// unit_nm·pkg_nm에 의미 없는 "."만 들어오는 경우가 있습니다("10kg .", "10. .").
// 그런 값은 표기에서 빼서 "10kg"처럼 남깁니다.
function cleanLabel(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s || /^[.\s]+$/.test(s)) return "";
  return s;
}

function mapRow(r) {
  const qty = Number(r.qty || 0);
  const cost = Number(r.scsbd_prc || 0);
  const qtyText = cleanQty(r.unit_qty);
  const unitLabel = cleanLabel(r.unit_nm);
  // unit_qty는 원천에서 항상 kg 단위 무게입니다(unit_nm이 "kg"인 행이 6,000여 건 중
  // 거의 전부). unit_nm이 "."로 비어 오는 몇 건은 숫자만 남기면 뜻이 없어 kg를 붙입니다.
  const unit = `${qtyText}${unitLabel || (qtyText ? "kg" : "")}`;
  const pkg = cleanLabel(r.pkg_nm);
  const grd = cleanLabel(r.grd_nm) ? ` (${cleanLabel(r.grd_nm)})` : "";
  const smallname = displayName(r);
  // 검색어 대조용 문자열(품목명·품종명·법인 품목명). 응답 전에 지웁니다.
  const haystack = [r.gds_mclsf_nm, r.gds_sclsf_nm, r.corp_gds_item_nm, r.corp_gds_vrty_nm, smallname]
    .filter(Boolean)
    .join(" ");
  return {
    sbidtime: r.scsbd_dt || "",
    whsalcd: r.whsl_mrkt_cd || "",
    whsalname: r.whsl_mrkt_nm || "",
    cmpname: r.corp_nm || "",
    smallname,
    sanname: r.plor_nm || "",
    std: `${unit} ${pkg}${grd}`.replace(/\s+/g, " ").trim(),
    qty,
    cost,
    haystack,
  };
}

// 검색어에 대해 시도할 조회 조건(넓어지는 순서). 처음 결과가 나오는 조건에서 멈춥니다.
// 표기 변형(주키니→쥬키니 등)은 원천 표기를 먼저, 사용자가 적은 표기를 그다음에 시도합니다.
function buildConditions(term) {
  const t = (term || "").trim();
  if (!t) return [{ label: "all", extra: {} }];

  const terms = [];
  for (const q of [...itemVariantsOf(t).queries, t]) {
    if (q && !terms.includes(q)) terms.push(q);
  }

  const conds = [];
  const seen = new Set();
  const push = (cond) => {
    if (seen.has(cond.label)) return;
    seen.add(cond.label);
    conds.push(cond);
  };

  for (const q of terms) {
    const alias = ITEM_ALIASES.find((a) => a.keywords.some((k) => q.includes(k)));
    if (alias) {
      push({
        label: `alias ${alias.item}/${alias.sclsf}`,
        extra: { "cond[gds_mclsf_nm::EQ]": alias.item, "cond[gds_sclsf_cd::EQ]": alias.sclsf },
      });
    }
    push({ label: `item=${q}`, extra: { "cond[gds_mclsf_nm::EQ]": q } });
    push({ label: `item~${q}`, extra: { "cond[gds_mclsf_nm::LIKE]": q } });
    push({ label: `variety~${q}`, extra: { "cond[gds_sclsf_nm::LIKE]": q } });
    push({ label: `corpitem~${q}`, extra: { "cond[corp_gds_item_nm::LIKE]": q } });
  }
  return conds;
}

// 받은 행을 품목명으로 거릅니다. 표기 변형은 어느 하나만 맞아도 통과시킵니다.
// (한 건도 남지 않았는데 원천이 행은 돌려줬다면 그 경로가 이미 품목을 좁혀 준 것이므로
//  (별칭 조건·품목 코드 경로) 걸러진 채 0건으로 만들지 않고 그대로 씁니다.)
function filterByItem(rows, term, codeScoped) {
  if (!term) return rows;
  const needles = itemVariantsOf(term).needles;
  const picked = rows.filter((r) => {
    const h = squash(r.haystack);
    return needles.some((n) => h.includes(n));
  });
  if (!picked.length && rows.length && codeScoped) return rows;
  return picked;
}

// 한 번의 원천 호출. 결과를 세 갈래로 구분해 돌려줍니다.
//   { items, total }            정상 응답(0건 포함)
//   { error: { kind, ... } }    서비스 오류·통신 실패 — 조건을 바꿔도 같은 결과입니다
async function fetchOnce(baseUrl, params, serviceKey, timeoutMs) {
  const qs = new URLSearchParams(params).toString();
  const url = `${baseUrl}?serviceKey=${serviceKey}&${qs}`;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer = 0;
  if (controller) {
    timer = setTimeout(() => {
      try { controller.abort(); } catch (_) {}
    }, timeoutMs || ATTEMPT_TIMEOUT_MS);
  }
  try {
    const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }

    // 원천이 죽었을 때 오는 표준 오류 형식
    // { OpenAPI_ServiceResponse: { cmmMsgHeader: { errMsg, returnAuthMsg, returnReasonCode } } }
    const header = data && data.OpenAPI_ServiceResponse && data.OpenAPI_ServiceResponse.cmmMsgHeader;
    if (header) {
      return {
        error: {
          kind: "service",
          code: String(header.returnReasonCode || ""),
          message: String(header.errMsg || header.returnAuthMsg || ""),
        },
      };
    }

    const body = data && data.response ? data.response.body : null;
    if (!body) {
      return { error: { kind: res.ok ? "shape" : "http", code: String(res.status || "") } };
    }
    // 성공 코드는 표준이 "00"이지만, aT 실서버는 2026-12-03부터 "0"(resultMsg "정상")으로
    // 내려옵니다. "0"을 오류로 보면 정상 응답(오늘 쥬키니 전국 325건)을 서비스 장애로 오인해
    // 다른 경로로 넘어가고, 결국 오늘 시세가 나오지 않습니다. 둘 다 성공으로 봅니다.
    const resultCode = data.response.header ? String(data.response.header.resultCode || "") : "00";
    if (resultCode && resultCode !== "00" && resultCode !== "0") {
      return {
        error: {
          kind: "service",
          code: resultCode,
          message: String((data.response.header && data.response.header.resultMsg) || ""),
        },
      };
    }

    let items = body.items ? body.items.item : [];
    if (!Array.isArray(items)) items = items ? [items] : [];
    return { items, total: Number(body.totalCount || items.length) };
  } catch (_) {
    return { error: { kind: "network" } };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// 조건을 넓혀 가며 조회합니다. 서비스 오류를 만나면 조건 반복을 즉시 멈춥니다.
// opts.attemptTimeout·opts.widenBudget 은 직전 날짜로 거슬러 올라갈 때 시간을 줄이려고 씁니다.
async function queryUpstream(baseUrl, baseParams, conds, serviceKey, opts) {
  const o = opts || {};
  const attemptTimeout = o.attemptTimeout || ATTEMPT_TIMEOUT_MS;
  const widenBudget = o.widenBudget || WIDEN_BUDGET_MS;
  const deadline = o.deadline || 0;
  const started = Date.now();
  for (const cond of conds) {
    // 조건을 넓혀 가며 여러 번 부를 때 전체 시간이 길어지지 않게 상한을 둡니다.
    if (Date.now() - started > widenBudget || (deadline && Date.now() > deadline)) {
      return { items: [], total: 0, cond: null, failed: true, failure: { kind: "timeout" }, tried: cond.label };
    }
    const params = { ...baseParams };
    for (const [k, v] of Object.entries(cond.extra)) {
      if (v !== undefined && v !== null && v !== "") params[k] = String(v);
    }
    const out = await fetchOnce(baseUrl, params, serviceKey, attemptTimeout);
    if (out.error) {
      return { items: [], total: 0, cond: null, failed: true, failure: out.error, tried: cond.label };
    }
    if (out.items.length) {
      return { items: out.items, total: out.total, cond: cond.label, failed: false, failure: null };
    }
  }
  return { items: [], total: 0, cond: null, failed: false, failure: null };
}

function jsonResponse(payload, status) {
  return new Response(JSON.stringify(payload), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

// ── 한 날짜 조회 ────────────────────────────────────────────────
// 한 날짜에 대해 세 경로(실시간 → 경매원천정보 → 농림축산식품 공공데이터포털)를 차례로
// 시도하고, 그 날짜의 '품목 기준' 행을 돌려줍니다.
// 산지 필터는 여기서 걸지 않습니다. '그 날짜에 그 품목 경락이 있었는지'로 직전 경락일을
// 찾아야 하는데, 산지까지 걸어 0건이 나오면 산지가 없는 날마다 엉뚱하게 날짜를
// 거슬러 올라가기 때문입니다.
//   { date, result, source, degraded, failed, itemRows, rows, mafraEmpty }
async function collectDate(dateIso, ctx) {
  const { item, market, origin, conds, serviceKey, mafraKey, mode, deadline, quick, cacheOrigin, waitUntil } = ctx;

  const baseParams = {
    returnType: "json",
    pageNo: "1",
    numOfRows: String(PAGE_ROWS),
    "cond[trd_clcln_ymd::EQ]": dateIso,
  };
  if (market) baseParams["cond[whsl_mrkt_cd::EQ]"] = market;
  // 산지는 원천 API에서 직접 걸러야 합니다. 응답을 받은 뒤 자르면
  // 1,000건 한도 밖의 산지가 빠져 "결과 0건"처럼 보입니다.
  if (origin) baseParams["cond[plor_nm::LIKE]"] = origin;

  // 직전 날짜로 거슬러 올라갈 때는 원천 응답을 오래 기다리지 않습니다(화면 제한 시간).
  const atOpts = quick ? { attemptTimeout: 2500, widenBudget: 3000, deadline } : { deadline };

  const routes = [];
  let result = { items: [], total: 0, cond: null, failed: false, failure: null };
  let source = "realtime";
  let degraded = false;
  let mafraEmpty = false;
  let mafraMarkets = null;
  let mafraCache = "NONE";
  let mafraStoppedEmpty = false;

  // ── 과거 날짜도 '0건이면 다른 경로로' 넘어가게 합니다 (2026-12-07 수정) ──
  // 예전 조건식 `result.failed || (!items.length && market)`은 시장을 고르지 않은(전체)
  // 조회에서 실시간이 0건을 돌려주면 곧바로 끝나 버렸습니다. 7일·1개월 시세 추이는
  // 날짜별로 시장을 고르지 않고(전체 시장) 부르므로, 하루라도 0건이 오면 그날이
  // 빈 칸으로 남았습니다. 이제 과거 날짜이면서 0건이면 경매원천정보 → 농림축산식품
  // 오픈API 순서로 한 번 더 확인합니다(휴장일이면 그대로 '경락 없음'으로 확정).
  // ※ 오늘 날짜 + 전체 시장은 예전 그대로 곧바로 직전 날짜로 넘깁니다
  //   (아직 경매 전인 아침에 빈 응답이 정상이라, 다른 경로를 다 돌면 느려지기만 합니다).
  const pastDate = dateIso < kstTodayIso();

  // 1) 실시간 경매정보 (기본 경로)
  if (mode !== "origin") {
    result = await queryUpstream(REALTIME_URL, baseParams, conds, serviceKey, atOpts);
    routes.push({ provider: "realtime", date: dateIso, failed: result.failed, error: result.failure });
  } else {
    result.failed = true; // mode=origin 이면 처음부터 경매원천정보만 씁니다
    result.failure = { kind: "skipped" };
  }

  // 2) 기본 경로가 죽었거나 결과가 비었으면 경매원천정보(마감 후 확정 데이터)로 넘어갑니다.
  if (result.failed || (!result.items.length && (!!market || pastDate))) {
    const alt = await queryUpstream(ORIGIN_URL, baseParams, conds, serviceKey, atOpts);
    routes.push({ provider: "origin", date: dateIso, failed: alt.failed, error: alt.failure });
    if (!alt.failed) {
      // 다른 경로에서 정상 응답을 받았습니다(0건이어도 '응답을 받은' 것입니다).
      if (result.failed && mode !== "origin") degraded = true;
      result = alt;
      source = "origin";
    }
  }

  // 3) 위 두 경로가 모두 죽었거나 2차가 0건이면 마지막으로 농림축산식품
  //    공공데이터포털 오픈 API를 한 번 더 시도합니다(정식 키가 있을 때만).
  //    과거 날짜는 경매원천정보가 0건이어도 한 번 확인합니다 — 휴장일이면 그대로 '경락 없음'으로
  //    확정되고, 원천이 일부 시장을 빠뜨린 날이면 3차 경로가 그 빈 자리를 메웁니다.
  const pastEmpty = pastDate && !result.failed && !result.items.length;
  if (result.failed || ((degraded || pastEmpty) && !result.items.length)) {
    const mf = await fetchMafra(dateIso, market, item, mafraKey, {
      deadline,
      // 과거 날짜의 빈 자료는 대표 시장 두 곳만 확인하고 멈춥니다(휴장일 확인이 2~3초로 끝남).
      stopIfEmpty: !!quick || !!ctx.stopIfEmpty || pastDate,
      // '그날 경락이 있는지'만 빨리 보는 것이므로 대표 시장 2곳(서울가락·인천남촌)만 봅니다.
      // 8곳을 보면 그 중 느린 시장 하나가 확인 시간을 잡아먹어, 뒤이을 전국 조회 시간을 뺏겼습니다.
      probeCount: 2,
      // 원천 캐시 키를 같은 존 안에서 만들기 위한 오리진과, 저장을 미루기 위한 waitUntil.
      origin: cacheOrigin,
      waitUntil,
    });
    routes.push({ provider: "mafra", date: dateIso, failed: !!mf.error, error: mf.error || null, markets: mf.markets || null });
    if (!mf.error) {
      // 과거 날짜의 '경락 없음' 확인은 우회가 아니므로 degraded를 켜지 않습니다.
      if (!pastDate) degraded = true;
      result = { items: mf.items.map(mapMafraRow), total: mf.total, cond: "openapi codes", failed: false, failure: null, mapped: true };
      source = "mafra";
      mafraEmpty = !mf.items.length;
      mafraMarkets = mf.markets || null;
      mafraCache = mf.cache || "NONE";
      mafraStoppedEmpty = !!mf.stoppedEmpty;
    }
  }

  const mappedRows = result.mapped ? result.items : result.items.map(mapRow);
  const codeScoped = !!result.mapped || !!(result.cond && String(result.cond).startsWith("alias"));
  const itemRows = filterByItem(mappedRows, item, codeScoped)
    .sort((a, b) => String(b.sbidtime).localeCompare(String(a.sbidtime)));
  const rows = itemRows.filter((r) => !origin || r.sanname.includes(origin));

  // ── 장애·폴백 판별용 요약 (2026-12-19 추가) ────────────────────
  // 화면이 '정상 수집'과 '실시간 장애 때문에 다른 경로로 받은 자료'를 정확히 구분해
  // 장애 공지 팝업을 띄울 수 있게, 이 날짜 조회에서 실패한 경로를 따로 정리합니다.
  //   realtimeFailed : 1차 실시간 경매정보 경로가 실패(서비스 오류·통신 실패·타임아웃)
  //   originFailed   : 2차 경매원천정보 경로가 실패
  //   mafraPartial   : 3차(농식품 정산) 경로에서 일부 시장을 받지 못해 빠짐
  // mode=origin으로 건너뛴 것(skipped)은 실패로 보지 않습니다.
  const failedRoutes = routes.filter(
    (r) => r.date === dateIso && r.failed && !(r.error && r.error.kind === "skipped")
  );
  const realtimeFailed = failedRoutes.some((r) => r.provider === "realtime");
  const originFailed = failedRoutes.some((r) => r.provider === "origin");
  const mafraPartial = source === "mafra" && !!mafraMarkets && (
    Number(mafraMarkets.failed || 0) > 0 || (!mafraStoppedEmpty && Number(mafraMarkets.skipped || 0) > 0)
  );

  return { date: dateIso, result, source, degraded, failed: !!result.failed, itemRows, rows, mafraEmpty, mafraMarkets, mafraCache, mafraStoppedEmpty, realtimeFailed, originFailed, mafraPartial, routes };
}

// 화면이 장애·폴백 상태를 정확히 판별하도록 응답에 덧붙이는 요약(meta).
// 기존 필드(source·degraded·isFallbackDate·checkedDates)는 그대로 두고 덧붙이기만 합니다.
function metaOf(fields) {
  const f = fields || {};
  const realtimeFailed = !!f.realtimeFailed;
  const originFailed = !!f.originFailed;
  return {
    requestedDate: f.requestedDate || "",
    resolvedDate: f.resolvedDate || "",
    source: f.source || "none",
    dateFallback: !!f.dateFallback,
    degraded: !!f.degraded,
    realtimeFailed,
    originFailed,
    // 1·2차(실시간·경매원천)가 실패해 다른 경로로 우회했는지
    primaryFailed: realtimeFailed || originFailed,
    // 일부 시장 자료가 빠졌는지
    partial: !!f.partial,
    markets: f.markets || null,
    empty: !!f.empty,
    unavailable: !!f.unavailable,
  };
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const requestedDate = toIsoDate(url.searchParams.get("date"));
  const market = (url.searchParams.get("market") || "").trim();
  const item = (url.searchParams.get("item") || "").trim();
  const origin = (url.searchParams.get("origin") || "").trim();
  const mode = (url.searchParams.get("mode") || "auto").trim();

  const apiKey = env.DATA_GO_KR_SERVICE_KEY || env.MAFRA_API_KEY;
  const mafraKey = env.MAFRA_OPENAPI_KEY || "";
  if (!apiKey) {
    return jsonResponse({ demo: true, rows: [] });
  }
  const serviceKey = encodeURIComponent(decodeURIComponent(apiKey));

  // ── 직전 경락일 자동 조회 ──────────────────────────────────────
  // 오늘 날짜로 조회했는데 아직 경락이 없으면(아침 경매 전·휴장일·원천 장애) 빈 화면이나
  // 오류만 보여 주지 않고, 하루씩 거슬러 올라가 가장 최근 경락일 자료를 보여 줍니다.
  //   요청 날짜가 오늘(한국 시간) 이후면 자동으로 켜지고, 지난 날짜를 직접 고르면 그 날짜
  //   그대로 조회합니다(그 날 자료가 없으면 없다고 보여 주는 것이 맞습니다).
  //   fallbackLatest=1 / autoLatest=1 로 강제로 켜고, =0 으로 끌 수 있습니다.
  const flag = (url.searchParams.get("fallbackLatest") || url.searchParams.get("autoLatest") || "").trim();
  const todayIso = kstTodayIso();
  const wantFallback = flag ? !/^(0|false|no|off)$/i.test(flag) : requestedDate >= todayIso;

  const dates = [requestedDate];
  if (wantFallback) {
    for (let i = 1; i <= FALLBACK_DAYS; i += 1) dates.push(shiftIsoDate(requestedDate, -i));
  }

  // ── 엣지 캐시 조회 ────────────────────────────────────────────
  // 같은 조건(날짜·품목·시장·산지·모드·자동최근일)의 응답이 엣지에 있으면 원천을 부르지 않고
  // 바로 돌려줍니다(X-Cache: HIT). 저장은 waitUntil로 미뤄 응답 시간을 늘리지 않습니다.
  const cache = edgeCache();
  const keyRequest = cache && request.method === "GET"
    ? cacheKeyRequest(url.origin, "auction", {
        // 캐시 키 판올림(2026-12-15 품목 표기 변형 매칭 → 2026-12-19 meta 추가).
        // meta가 없는 예전 응답을 물려받지 않게 판을 올립니다.
        v: "3",
        date: requestedDate,
        item,
        market,
        origin,
        mode,
        fb: wantFallback ? "1" : "0",
      })
    : null;

  const waitUntil = typeof context.waitUntil === "function"
    ? (p) => {
        try {
          context.waitUntil(p);
        } catch (_) {}
      }
    : null;

  let mafraCacheState = "NONE";

  if (keyRequest) {
    try {
      const hit = await cache.match(keyRequest);
      if (hit) {
        const headers = new Headers(hit.headers);
        headers.set("X-Cache", "HIT");
        return new Response(hit.body, { status: hit.status, headers });
      }
    } catch (_) {}
  }

  // 응답을 만들고, 캐시해도 되는 성공 응답이면 엣지 캐시에 저장합니다.
  // 503·502 같은 오류 응답은 Cache-Control: no-store이고 저장하지 않습니다.
  const respond = (payload, status) => {
    const code = status || 200;
    const ttl = code === 200 ? cacheTtlFor(payload, requestedDate) : 0;
    const cacheControl = cacheControlFor(ttl);
    const body = JSON.stringify(payload);
    if (keyRequest && ttl > 0) {
      const toStore = new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": cacheControl,
          "X-Cache-TTL": String(ttl),
        },
      });
      const p = cache.put(keyRequest, toStore).catch(() => {});
      if (waitUntil) waitUntil(p);
    }
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheControl,
      "X-Cache": "MISS",
      "X-Mafra-Cache": mafraCacheState,
    };
    if (ttl > 0) headers["X-Cache-TTL"] = String(ttl);
    return new Response(body, { status: code, headers });
  };

  const routes = [];
  const checkedDates = [];
  const startedAt = Date.now();
  const deadline = startedAt + WALL_BUDGET_MS;
  let chosen = null;
  let lastAttempt = null;
  let anyAnswered = false;

  try {
    for (let i = 0; i < dates.length; i += 1) {
      // 남은 시간이 한 날짜를 더 볼 만큼 없으면 여기서 멈춥니다(화면은 18초에 끊습니다).
      if (i > 0 && Date.now() > deadline - 2500) break;

      const got = await collectDate(dates[i], {
        item,
        market,
        origin,
        conds: buildConditions(item),
        serviceKey,
        mafraKey,
        mode,
        deadline,
        quick: i > 0,
        // 오늘 날짜는 '경락이 아직 없는 날'일 가능성이 커서, 대표 시장 묶음에서 0건이면
        // 나머지 시장을 다 돌지 않고 곧바로 어제로 넘어갑니다.
        stopIfEmpty: wantFallback && i === 0 && mode !== "origin",
        // 3차 경로 원천 캐시 키를 같은 존 안에서 만들기 위한 값들.
        cacheOrigin: url.origin,
        waitUntil,
      });

      if (got.mafraCache && got.mafraCache !== "NONE") mafraCacheState = got.mafraCache;

      lastAttempt = got;
      routes.push(...got.routes);
      checkedDates.push({
        date: dates[i],
        source: got.source,
        failed: got.failed,
        rows: got.itemRows.length,
        markets: got.mafraMarkets,
        realtimeFailed: got.realtimeFailed,
        originFailed: got.originFailed,
        partial: got.mafraPartial,
      });
      if (!got.failed) anyAnswered = true;

      // 그 날짜에 그 품목 경락이 있으면 그 날짜로 확정합니다.
      if (!got.failed && got.itemRows.length) {
        chosen = got;
        break;
      }
    }
  } catch (err) {
    return respond(
      {
        error: "upstream_failed",
        retryable: true,
        detail: String(err),
        meta: metaOf({ requestedDate, source: "none", realtimeFailed: true, originFailed: true, degraded: true, empty: true, unavailable: true }),
        rows: [],
      },
      502
    );
  }

  const unavailable = () => {
    const failedRoutes = routes.filter((r) => r.failed && !(r.error && r.error.kind === "skipped"));
    return respond(
      {
        error: "source_unavailable",
        retryable: true,
        date: requestedDate,
        requestedDate,
        item,
        market,
        origin,
        meta: metaOf({
          requestedDate,
          source: "none",
          degraded: true,
          realtimeFailed: failedRoutes.some((r) => r.provider === "realtime"),
          originFailed: failedRoutes.some((r) => r.provider === "origin"),
          empty: true,
          unavailable: true,
        }),
        routes,
        checkedDates,
        rows: [],
      },
      503
    );
  };

  // 조회한 날짜가 모두 '원천 장애'였을 때만 지금처럼 장애로 알립니다.
  if (!chosen) {
    if (!anyAnswered) return unavailable();
    // 원천은 정상으로 답했지만 그 기간에 경락이 없었던 경우(휴장 등).
    // 이때는 장애가 아니라 '내역 없음'이 맞으므로 200 + 빈 결과로 돌려줍니다.
    const la = lastAttempt || {};
    return respond({
      demo: false,
      source: lastAttempt ? lastAttempt.source : "none",
      degraded: true,
      date: requestedDate,
      resolvedDate: requestedDate,
      requestedDate,
      isFallbackDate: false,
      item,
      market,
      matched: null,
      total: 0,
      truncated: false,
      partial: !!la.mafraPartial,
      markets: la.mafraMarkets || null,
      meta: metaOf({
        requestedDate,
        resolvedDate: requestedDate,
        source: la.source || "none",
        degraded: true,
        realtimeFailed: la.realtimeFailed,
        originFailed: la.originFailed,
        partial: la.mafraPartial,
        markets: la.mafraMarkets || null,
        empty: true,
      }),
      checkedDates,
      rows: [],
    });
  }

  const rows = chosen.rows.slice();
  for (const r of rows) delete r.haystack;

  const isFallbackDate = chosen.date !== requestedDate;
  return respond({
    demo: false,
    source: chosen.source,
    degraded: chosen.degraded,
    date: chosen.date,
    resolvedDate: chosen.date,
    requestedDate,
    isFallbackDate,
    item,
    market,
    matched: chosen.result.cond,
    total: chosen.result.total,
    truncated: chosen.result.total > rows.length,
    partial: chosen.mafraPartial,
    markets: chosen.mafraMarkets || null,
    meta: metaOf({
      requestedDate,
      resolvedDate: chosen.date,
      source: chosen.source,
      dateFallback: isFallbackDate,
      degraded: chosen.degraded,
      realtimeFailed: chosen.realtimeFailed,
      originFailed: chosen.originFailed,
      partial: chosen.mafraPartial,
      markets: chosen.mafraMarkets || null,
    }),
    checkedDates,
    rows,
  });
}
