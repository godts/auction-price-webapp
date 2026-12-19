// Cloudflare Pages Function — /api/history
//
// '가격 분석 ③ 날짜별 시세 추이'의 **최근 5개년** 비교용 하루치 자료를 돌려줍니다.
//
// 왜 따로 만들었나 (2026-12-07)
// ------------------------------------------------------------------
// data.go.kr의 실시간 경매정보(katRealTime2)는 최근 약 30일만 보관하고,
// 경매원천정보는 빈 응답만 돌려줍니다. 그래서 7일·1개월은 지금처럼 1차·2차·3차
// 경로를 쓰되, **1년 단위(최근 5개년)** 비교에는 농림축산식품 공공데이터포털의
// 「도매시장 정산 가격 정보」(Grid_20240625000000000653_1)를 씁니다.
//   · 2020-01-01부터 어제(정산 완료)까지, 날짜·시장·법인·품목·품종·규격·등급·산지별로
//     이미 집계된 행(거래량 TOTQTY·총금액 TOTAMT·최저 MINAMT·최고 MAXAMT·평균 AVGAMT)을 줍니다.
//   · 한 요청에 시장 코드(WHSALCD)가 필수라, 하루치를 32개 시장에 나눠 부릅니다.
//     Cloudflare Workers의 요청당 서브요청 한도(50) 안입니다(32개 + 여유).
//   · 과거 연도 정산 자료는 바뀌지 않으므로 엣지 캐시에 7일 담아 둡니다(당일·어제는 10분).
//
// 응답 행은 /api/auction의 행과 비슷한 모양으로 돌려줍니다(화면이 같은 계산을 쓰도록).
//   { sanname, whsalcd, whsalname, cmpname, std, qty, cost, costMax, costMin }
//   cost = 그 묶음의 평균 경락가(원/상자), **qty = kg**(원천 TOTQTY, 2026-12-17 확인).
//   예: `10kg 상자` 10상자짜리 묶음이 qty 100으로 내려옵니다. 실시간 /api/auction의 qty는 상자 수이므로,
//   화면이 ①·③에서 둘을 함께 쓰려면 단위를 맞춰야 합니다 — index.html의 historyBoxesOf가
//   규격에서 읽은 무게로 나눠 상자 수로 바꿔 씁니다(이 응답 자체는 원천 값을 그대로 돌려줍니다).
//   cmpname = 법인명(2026-12-15 추가). 화면의 ③ 날짜별 시세 추이에서 법인별로 거를 때 씁니다.
// 여러 묶음을 합칠 때는 **물량 가중평균**을 내야 하므로 qty를 함께 씁니다.

const MAFRA_BASE = "http://data.mafra.go.kr:7080/openapi";
const SETTLE_GRID = "Grid_20240625000000000653_1"; // 도매시장 정산 가격 정보
const PAGE_ROWS = 1000;
const CONCURRENCY = 8;
const BUDGET_MS = 18000; // 한 요청 전체에 걸어 두는 시간(화면은 25초에 끊습니다)
const CACHE_PATH = "__hist_cache";
const TTL_SETTLED = 7 * 24 * 3600; // 지난 연도 정산 자료 — 바뀌지 않음
const TTL_RECENT = 600; // 올해·어제 자료

// 화면의 도매시장 선택지와 같은 32개 공영도매시장 코드.
const MAFRA_MARKETS = [
  "110001", "110008", "230001", "230003", "310101", "310401", "310901", "311201",
  "250001", "250003", "330101", "330201", "340101", "240001", "240004", "350101",
  "350301", "350402", "360301", "210001", "210009", "220001", "380201", "370101",
  "370401", "371501", "380101", "380303", "380401", "320101", "320201", "320301",
];

// 검색어 → 오픈 API 품목 코드(LARGE·MID·SMALL). auction.js와 같은 표입니다.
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

function findItemCode(term) {
  const t = (term || "").trim();
  if (!t) return null;
  const exact = ITEM_CODES.find((c) => c.keywords.includes(t));
  if (exact) return exact;
  const cands = ITEM_CODES.filter((c) => c.keywords.some((k) => k.length >= 2 && (t.startsWith(k) || k.startsWith(t))));
  if (!cands.length) return null;
  const longest = (c) => Math.max(...c.keywords.map((k) => k.length));
  cands.sort((a, b) => longest(b) - longest(a));
  return cands[0];
}

// 요청의 l·m·s 파라미터로 품목 코드를 직접 넘길 수 있게 합니다(2026-12-19).
//   /api/history?date=2026-12-10&item=고들빼기&l=10&m=05&s=03
// ITEM_CODES에 없는 품목도 코드를 알면 조회할 수 있어, 코드표를 늘리기 전 확인과
// 앞으로 새 품목이 생겼을 때 재배포 없이 쓸 수 있습니다.
function codeFromParams(params) {
  const large = (params.get("l") || "").trim();
  const mid = (params.get("m") || "").trim();
  const small = (params.get("s") || "").trim();
  if (!/^\d{1,3}$/.test(large) || !/^\d{1,3}$/.test(mid)) return null;
  if (small && !/^\d{1,3}$/.test(small)) return null;
  return { keywords: [], large, mid, small };
}

// 품목 코드표 조회(2026-12-19) — 코드표 확장과 점검용.
// 마지막에 확인한 실제 코드와 이름을 정산 자료(653)에서 모읍니다 — 품목 코드 API(668)는 이 키로
// 조회되지 않아(INFO-100), 이미 승인된 정산 자료의 LARGE·MID·SMALL·이름 열을 그대로 씁니다.
//   /api/history?catalog=1&date=2026-12-10[&large=10][&mkt=110001,110008][&page=1]
// → { date, markets, totalRows, items: [{ l, m, s, largeName, midName, smallName, rows }] }
// 규격 문자열에서 상자 무게(kg)를 읽습니다(aggregate_zucchini.py의 box_kg와 같은 규칙).
function boxKg(std) {
  const m = String(std || "").match(/(\d+(?:\.\d+)?)\s*(kg|g)\b/i);
  if (!m) return null;
  const v = parseFloat(m[1]);
  return m[2].toLowerCase() === "g" ? v / 1000 : v;
}

// 빠른 태그 읽기(정규식 없이 indexOf/slice) — 무료 Workers의 10ms CPU 한도 안에 들어가게.
function fastTag(block, tag) {
  const open = "<" + tag + ">";
  const i = block.indexOf(open);
  if (i < 0) return "";
  const s = i + open.length;
  const e = block.indexOf("</" + tag + ">", s);
  if (e < 0) return "";
  let v = block.slice(s, e);
  if (v.indexOf("&lt;") >= 0 || v.indexOf("&amp;") >= 0 || v.indexOf("&quot;") >= 0 || v.indexOf("&apos;") >= 0 || v.indexOf("&gt;") >= 0) {
    v = v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  }
  return v.trim();
}

// 하루치 전체 정산 자료를 시장마다 한 쪽(1000행)씩 받아, 지정한 품목 코드만 모아 집계합니다(2026-12-19 추가).
// 5개년 표본을 여러 작물에 대해 모을 때, 작물×날짜마다 32개 시장을 다시 부르지 않고
// 날짜×쪽마다 한 번씩만 불러 서버 부담을 줄이려는 모드입니다.
//   /api/history?bulk=1&date=2026-11-25&page=1&codes=09/02/02,10/22,10/52&mkt=110001,110008,...
// 응답: { date, page, markets: [{ code, total, got }], stats: { "l/m/s": { kg, amt, boxes, boxamt, unknownKg, rows } } }
//   kg은 원천 TOTQTY(kg), amt는 규격 무게로 환산한 원/kg 가중합(kg×원/kg), boxes는 상자 환산 수,
//   boxamt는 상자×원/상자 합계입니다. 원/kg = amt / (kg - unknownKg).
async function fetchBulkDay(dateIso, opts) {
  const o = opts || {};
  const apiKey = o.apiKey;
  if (!apiKey) return { error: { kind: "no_key" } };
  const page = Math.max(1, Number(o.page || 1) || 1);
  const targets = (o.codes || "").split(",").map((s) => s.trim()).filter(Boolean);
  const matchAll = !targets.length;
  const exact = new Set();
  const mids = new Set();
  for (const t of targets) {
    const p = t.split("/");
    if (p.length >= 3) exact.add(`${p[0]}/${p[1]}/${p[2]}`);
    else if (p.length === 2) mids.add(`${p[0]}/${p[1]}`);
  }
  const wanted = (l, m, s) => matchAll || exact.has(`${l}/${m}/${s}`) || mids.has(`${l}/${m}`);
  const mktFilter = (o.markets || "").split(",").map((s) => s.trim()).filter(Boolean);
  const markets = mktFilter.length ? mktFilter : MAFRA_MARKETS;
  const cache = edgeCache();
  const key = cache && o.origin
    ? cacheKeyRequest(o.origin, "bulk", { v: "2", date: dateIso, page: String(page), mkt: markets.join(","), codes: targets.join(",") })
    : null;
  if (key) {
    try {
      const hit = await cache.match(key);
      if (hit) return await hit.json();
    } catch (_) {}
  }
  const stats = {};
  const marketInfo = [];
  let next = 0;
  let failed = 0;
  let lastError = null;
  const deadline = Date.now() + BUDGET_MS;
  const runOne = async (mc) => {
    const params = [`SALEDATE=${dateIso.replace(/-/g, "")}`, `WHSALCD=${encodeURIComponent(mc)}`];
    // 이 원천의 경로 숫자는 쪽 번호/쪽 크기가 아니라 **행 번호 범위(START_INDEX/END_INDEX)**입니다.
    //   /1/1000 → 1~1000행, /1001/2000 → 1001~2000행 (2026-12-19 확인)
    const startRow = (page - 1) * PAGE_ROWS + 1;
    const endRow = page * PAGE_ROWS;
    const url = `${MAFRA_BASE}/${encodeURIComponent(apiKey)}/xml/${SETTLE_GRID}/${startRow}/${endRow}?${params.join("&")}`;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timer = 0;
    if (controller) timer = setTimeout(() => { try { controller.abort(); } catch (_) {} }, Math.max(2500, Math.min(8000, deadline - Date.now())));
    try {
      const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
      const text = await res.text();
      const errCode = mafraText(text, "code");
      if (errCode && errCode !== "INFO-000") {
        failed += 1; lastError = { kind: "service", code: errCode, message: mafraText(text, "message") };
        marketInfo.push({ code: mc, error: errCode });
        return;
      }
      const blocks = text.split("<row>");
      let total = Number(fastTag(text, "totalCnt") || 0);
      let got = 0;
      for (let bi = 1; bi < blocks.length; bi += 1) {
        const endIdx = blocks[bi].indexOf("</row>");
        const b = endIdx >= 0 ? blocks[bi].slice(0, endIdx) : blocks[bi];
        got += 1;
        const l = fastTag(b, "LARGE"); const m = fastTag(b, "MID"); const s = fastTag(b, "SMALL");
        if (!l || !m || !wanted(l, m, s)) continue;
        const qty = Number(fastTag(b, "TOTQTY") || 0);
        const cost = Number(fastTag(b, "AVGAMT") || 0);
        if (!(qty > 0) || !(cost > 0)) continue;
        const k = `${l}/${m}/${s}`;
        let st = stats[k];
        if (!st) { st = { kg: 0, amt: 0, boxes: 0, boxamt: 0, unknownKg: 0, rows: 0 }; stats[k] = st; }
        st.rows += 1;
        st.kg += qty;
        const bk = boxKg(fastTag(b, "STD"));
        if (bk) {
          st.amt += qty * (cost / bk);
          st.boxes += qty / bk;
          st.boxamt += (qty / bk) * cost;
        } else {
          st.unknownKg += qty;
        }
      }
      marketInfo.push({ code: mc, total, got });
    } catch (_) {
      failed += 1; lastError = { kind: "network" };
      marketInfo.push({ code: mc, error: "network" });
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const running = new Set();
  const launch = () => {
    if (next >= markets.length) return;
    if (Date.now() > deadline - 2500) { next = markets.length; return; }
    const mc = markets[next]; next += 1;
    const p = runOne(mc).finally(() => running.delete(p));
    running.add(p);
  };
  for (let k = 0; k < Math.min(CONCURRENCY, markets.length); k += 1) launch();
  while (running.size) {
    await Promise.race(running);
    while (running.size < CONCURRENCY && next < markets.length) launch();
  }
  const attempted = marketInfo.length;
  if (!attempted) return { error: lastError || { kind: "network" } };
  const payload = { date: dateIso, page, markets: marketInfo, partial: failed > 0 || attempted < markets.length, stats };
  if (key && !payload.partial) {
    const toStore = new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, s-maxage=${TTL_SETTLED}` } });
    const p = cache.put(key, toStore).catch(() => {});
    if (typeof o.waitUntil === "function") o.waitUntil(p);
  }
  return payload;
}

async function fetchCatalog(dateIso, opts) {
  const o = opts || {};
  const apiKey = o.apiKey;
  if (!apiKey) return { error: { kind: "no_key" } };
  const cache = edgeCache();
  const large = (o.large || "").trim();
  const page = Math.max(1, Number(o.page || 1) || 1);
  const mktFilter = (o.markets || "").split(",").map((s) => s.trim()).filter(Boolean);
  const targets = mktFilter.length ? mktFilter : MAFRA_MARKETS;
  const key = cache && o.origin
    ? cacheKeyRequest(o.origin, "catalog", { v: "1", date: dateIso, large: large || "all", page: String(page), mkt: targets.join(",") })
    : null;
  if (key) {
    try {
      const hit = await cache.match(key);
      if (hit) return await hit.json();
    } catch (_) {}
  }
  const map = new Map();
  let totalRows = 0;
  let totalAll = 0;
  let ok = 0;
  let failed = 0;
  let next = 0;
  let lastError = null;
  const started = Date.now();
  const deadline = started + BUDGET_MS;
  const runOne = async (m) => {
    const params = [`SALEDATE=${dateIso.replace(/-/g, "")}`, `WHSALCD=${encodeURIComponent(m)}`];
    if (large) params.push(`LARGE=${encodeURIComponent(large)}`);
    const url = `${MAFRA_BASE}/${encodeURIComponent(apiKey)}/xml/${SETTLE_GRID}/${page}/${PAGE_ROWS}?${params.join("&")}`;
    try {
      const res = await fetch(url);
      const text = await res.text();
      const errCode = mafraText(text, "code");
      if (errCode && errCode !== "INFO-000") { failed += 1; lastError = { kind: "service", code: errCode }; return; }
      ok += 1;
      totalAll += Number(mafraText(text, "totalCnt") || 0);
      for (const b of text.match(/<row>[\s\S]*?<\/row>/g) || []) {
        const l = mafraText(b, "LARGE"); const mid = mafraText(b, "MID"); const s = mafraText(b, "SMALL");
        if (!l || !mid) continue;
        totalRows += 1;
        const k = `${l}:${mid}:${s}`;
        let it = map.get(k);
        if (!it) {
          it = { l, m: mid, s, largeName: mafraText(b, "LARGENAME"), midName: mafraText(b, "MIDNAME"), smallName: mafraText(b, "SMALLNAME"), rows: 0 };
          map.set(k, it);
        }
        it.rows += 1;
      }
    } catch (_) {
      failed += 1; lastError = { kind: "network" };
    }
  };
  const running = new Set();
  const launch = () => {
    if (next >= targets.length) return;
    if (Date.now() > deadline - 2500) { next = targets.length; return; }
    const m = targets[next]; next += 1;
    const p = runOne(m).finally(() => running.delete(p));
    running.add(p);
  };
  for (let k = 0; k < Math.min(CONCURRENCY, targets.length); k += 1) launch();
  while (running.size) {
    await Promise.race(running);
    while (running.size < CONCURRENCY && next < targets.length) launch();
  }
  if (!ok) return { error: lastError || { kind: "network" }, markets: { tried: targets.length, ok, failed } };
  const items = Array.from(map.values()).sort((a, b) => a.l.localeCompare(b.l) || a.m.localeCompare(b.m) || a.s.localeCompare(b.s));
  const payload = { date: dateIso, page, large: large || null, markets: { tried: targets.length, ok, failed }, totalRows, totalAll, items };
  if (key && !failed) {
    const toStore = new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, s-maxage=${TTL_SETTLED}` } });
    const p = cache.put(key, toStore).catch(() => {});
    if (typeof o.waitUntil === "function") o.waitUntil(p);
  }
  return payload;
}

const TAG_RE = new Map();
function mafraText(block, tag) {
  // 태그별 정규식을 한 번만 만들어 둡니다(행이 수천 개일 때 RegExp 생성 비용을 줄임, 2026-12-19).
  let re = TAG_RE.get(tag);
  if (!re) { re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`); TAG_RE.set(tag, re); }
  const m = re.exec(block);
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

// 규격 표기 다듬기 — "10.000kg상자" → "10kg 상자"
function cleanStd(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  return s
    .replace(/(\d)\.0+(?=\D|$)/g, "$1")
    .replace(/([a-zA-Z])([가-힣])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

function kstTodayIso() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

// 날짜에 따른 캐시 유지 시간(초).
//   7일 넘게 지난 정산 자료는 바뀌지 않으므로 길게(7일),
//   최근 7일 안의 날짜는 아직 정정·추가가 있을 수 있어 짧게(10분) 담습니다.
//   (2026-12-07 — 어제 정산분이 아침에 덜 올라온 상태로 7일 굳는 것을 막습니다.)
function ttlForDate(dateIso) {
  const t = Date.parse(`${dateIso}T00:00:00Z`);
  const today = Date.parse(`${kstTodayIso()}T00:00:00Z`);
  if (!Number.isFinite(t)) return TTL_RECENT;
  const ageDays = Math.round((today - t) / 86400000);
  return ageDays >= 7 ? TTL_SETTLED : TTL_RECENT;
}

function toIsoDate(raw) {
  const s = (raw || "").replace(/[^0-9]/g, "");
  if (s.length === 8) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return kstTodayIso();
}

function edgeCache() {
  try {
    if (typeof caches !== "undefined" && caches && caches.default) return caches.default;
  } catch (_) {}
  return null;
}

function cacheKeyRequest(origin, kind, params) {
  const qs = Object.keys(params)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k] == null ? "" : params[k])}`)
    .join("&");
  return new Request(`${origin}/${CACHE_PATH}/${kind}?${qs}`, { method: "GET" });
}

// 한 시장의 하루치. XML을 정규식으로 풀어 씁니다(Worker에는 DOMParser가 없습니다).
async function fetchMarketDay(dateIso, marketCode, code, apiKey, timeoutMs) {
  const params = [
    `SALEDATE=${dateIso.replace(/-/g, "")}`,
    `WHSALCD=${encodeURIComponent(marketCode)}`,
    `LARGE=${code.large}`,
    `MID=${code.mid}`,
  ];
  if (code.small) params.push(`SMALL=${code.small}`);
  const url = `${MAFRA_BASE}/${encodeURIComponent(apiKey)}/xml/${SETTLE_GRID}/1/${PAGE_ROWS}?${params.join("&")}`;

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
    const count = Number(mafraText(text, "totalCnt") || 0);
    return { rows: text.match(/<row>[\s\S]*?<\/row>/g) || [], count };
  } catch (_) {
    return { error: { kind: "network" } };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// 하루치 → { rows, markets, partial, truncated }
// rows는 시장·법인·규격·등급·산지별 집계 행입니다.
async function fetchSettleDay(dateIso, marketCode, code, apiKey, opts) {
  const o = opts || {};
  if (!apiKey) return { error: { kind: "no_key" } };

  const cache = edgeCache();
  const key = cache && o.origin
    ? cacheKeyRequest(o.origin, "day", {
        v: "4", // 캐시 키 판올림(2026-12-15 cmpname 추가)
        date: dateIso,
        market: marketCode || "all",
        l: code.large,
        m: code.mid,
        s: code.small || "",
      })
    : null;
  if (key) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const data = await hit.json();
        return { ...data, cache: "HIT" };
      }
    } catch (_) {}
  }

  const targets = marketCode ? [marketCode] : MAFRA_MARKETS;
  const started = Date.now();
  const deadline = started + BUDGET_MS;
  const out = [];
  let ok = 0;
  let failed = 0;
  let next = 0;
  let lastError = null;

  const runOne = async (m) => {
    const left = Math.max(2500, Math.min(8000, deadline - Date.now()));
    const r = await fetchMarketDay(dateIso, m, code, apiKey, left);
    if (r.error) {
      failed += 1;
      lastError = r.error;
      return;
    }
    ok += 1;
    for (const block of r.rows) {
      const qty = Number(mafraText(block, "TOTQTY") || 0);
      const avg = Number(mafraText(block, "AVGAMT") || 0);
      if (!(qty > 0) || !(avg > 0)) continue;
      const max = Number(mafraText(block, "MAXAMT") || 0) || avg;
      const min = Number(mafraText(block, "MINAMT") || 0) || avg;
      // 화면이 쓰는 값만 담습니다(전국 하루치가 수천 행이라 응답을 가볍게 유지).
      out.push({
        sanname: mafraText(block, "SANNAME"),
        whsalcd: mafraText(block, "WHSALCD") || m,
        whsalname: mafraText(block, "WHSALNAME"),
        cmpname: mafraText(block, "CMPNAME"),
        std: cleanStd(mafraText(block, "STD")),
        qty,
        cost: avg,
        costMax: Math.max(max, avg),
        costMin: Math.min(min, avg),
      });
    }
  };

  const running = new Set();
  const launch = () => {
    if (next >= targets.length) return;
    if (Date.now() > deadline - 2500) {
      next = targets.length;
      return;
    }
    const m = targets[next];
    next += 1;
    const p = runOne(m).finally(() => running.delete(p));
    running.add(p);
  };

  for (let k = 0; k < Math.min(CONCURRENCY, targets.length); k += 1) launch();
  while (running.size) {
    await Promise.race(running);
    while (running.size < CONCURRENCY && next < targets.length) launch();
  }

  const skipped = Math.max(0, targets.length - (ok + failed));
  const markets = { tried: targets.length, ok, failed, skipped };
  if (!ok) return { error: lastError || { kind: "network" }, markets };

  const partial = failed + skipped > 0;
  const payload = { rows: out, markets, partial, cache: "MISS" };
  // 일부 시장만 돈 결과는 캐시하지 않습니다(빈 부분이 굳지 않게).
  if (key && !partial) {
    const ttl = ttlForDate(dateIso);
    const toStore = new Response(JSON.stringify({ rows: out, markets, partial }), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, s-maxage=${ttl}` },
    });
    const p = cache.put(key, toStore).catch(() => {});
    if (typeof o.waitUntil === "function") o.waitUntil(p);
  }
  return payload;
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const dateIso = toIsoDate(url.searchParams.get("date"));
  const item = (url.searchParams.get("item") || "").trim();
  const origin = (url.searchParams.get("origin") || "").trim();
  const market = (url.searchParams.get("market") || "").trim();
  const mafraKey = env.MAFRA_OPENAPI_KEY || "";

  const json = (payload, status, ttl) =>
    new Response(JSON.stringify(payload), {
      status: status || 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": ttl ? `public, max-age=60, s-maxage=${ttl}` : "no-store",
      },
    });

  if (!mafraKey) return json({ rows: [], noKey: true }, 200);

  // 날짜×쪽 단위로 전체 정산 자료를 받아 지정 품목만 집계하는 모드(2026-12-19).
  if (url.searchParams.get("bulk") === "1") {
    const waitUntil = typeof context.waitUntil === "function" ? (p) => { try { context.waitUntil(p); } catch (_) {} } : null;
    const bulk = await fetchBulkDay(dateIso, {
      apiKey: mafraKey, origin: url.origin, waitUntil,
      page: url.searchParams.get("page") || "1",
      markets: url.searchParams.get("mkt") || "",
      codes: url.searchParams.get("codes") || "",
    });
    if (bulk.error) return json({ error: "source_unavailable", retryable: true, detail: bulk.error }, 503);
    return json(bulk, 200, TTL_SETTLED);
  }

  // 실제 정산 자료에서 품목 코드·이름을 모으는 점검용 모드(2026-12-19).
  if (url.searchParams.get("catalog") === "1") {
    const waitUntil = typeof context.waitUntil === "function" ? (p) => { try { context.waitUntil(p); } catch (_) {} } : null;
    const cat = await fetchCatalog(dateIso, {
      apiKey: mafraKey, origin: url.origin, waitUntil,
      large: url.searchParams.get("large") || "",
      markets: url.searchParams.get("mkt") || "",
      page: url.searchParams.get("page") || "1",
    });
    if (cat.error) return json({ items: [], error: "source_unavailable", retryable: true, detail: cat.error }, 503);
    return json(cat, 200, TTL_SETTLED);
  }

  const override = codeFromParams(url.searchParams);
  const code = override || findItemCode(item);
  if (!code) {
    // 품목 코드가 없는 검색어(바코드·오타 등)는 '자료 없음'으로 답합니다.
    return json({ date: dateIso, item, rows: [], markets: null, unsupported: true }, 200, TTL_SETTLED);
  }

  const waitUntil = typeof context.waitUntil === "function" ? (p) => { try { context.waitUntil(p); } catch (_) {} } : null;
  const got = await fetchSettleDay(dateIso, market, code, mafraKey, { origin: url.origin, waitUntil });

  if (got.error) {
    return json({ date: dateIso, item, rows: [], error: "source_unavailable", retryable: true, markets: got.markets || null }, 503);
  }

  // 산지 거르기는 받은 뒤에 합니다(캐시는 산지를 뺀 키로 담아 두므로, 산지를 바꿔도 다시 부르지 않습니다).
  const rows = origin ? got.rows.filter((r) => String(r.sanname || "").includes(origin)) : got.rows;
  return json(
    {
      date: dateIso,
      item,
      code: { l: code.large, m: code.mid, s: code.small || "" },
      markets: got.markets,
      partial: !!got.partial,
      source: "settle",
      rows,
    },
    200,
    ttlForDate(dateIso)
  );
}
