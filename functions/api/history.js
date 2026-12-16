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
  { keywords: ["오이"], large: "09", mid: "01" },
  { keywords: ["배추"], large: "10", mid: "01" },
  { keywords: ["상추"], large: "10", mid: "05" },
  { keywords: ["무"], large: "11", mid: "01" },
  { keywords: ["양파"], large: "12", mid: "01" },
  { keywords: ["감자"], large: "05", mid: "01" },
  { keywords: ["고구마"], large: "05", mid: "02" },
  { keywords: ["사과"], large: "06", mid: "01" },
  { keywords: ["배"], large: "06", mid: "02" },
  { keywords: ["포도"], large: "06", mid: "03" },
  { keywords: ["가지"], large: "09", mid: "03" },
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

  const code = findItemCode(item);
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
