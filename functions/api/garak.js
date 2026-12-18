// Cloudflare Pages Function — /api/garak
//
// 서울시농수산식품공사(가락시장) 공공데이터 「(신)유통정보 - 품목별등급별가격(도매시장법인거래)」
// 오픈API를 불러 **가락시장 등급별(특·상·보통·하) 시세**를 돌려줍니다(2026-12-18 추가).
//
// · 승인 정보와 호출 규격: work/garak-openapi-계정.md (id=16335, JSON dataJsonOpen.do, dataid=data36)
// · 인증값: 환경변수 GARAK_API_PASSWD (금고의 같은 이름 비밀값), GARAK_API_ID(기본 16335)
// · 한글 품목명(s_pummok)은 UTF-8로 URL 인코딩해서 보냅니다.
//   2026-12-18 실측: UTF-8 인코딩은 정상 응답, EUC-KR 인코딩은 0건("데이터가 없습니다")이었습니다.
//   브라우저 표준 encodeURIComponent가 UTF-8 퍼센트 인코딩이라 Workers에서도 그대로 씁니다.
// · 응답 모양: {"resultData":[{ PUM_NM, G_NAME, U_NAME, MI_P, MA_P, AV_P, FLUC, D_MARK_P, D_MARK_R, ... }]}
//   값에 앞뒤 공백·쉼표가 붙고(예: "   39,000", "-2,137", "95.0"), 자료가 없으면 JSON 대신
//   HTML 안에 `{ LIST_COUNT: 0, ApiErrorMsg:데이터가 없습니다.}`를 200으로 돌려줍니다.
//   잘못된 인증번호는 HTTP 500, 인증번호 누락은 XML `<success>false</success>`가 옵니다.
// · 하루 호출 한도 10,000회 — 엣지 캐시(caches.default)에 담아 두고 다시 씁니다.
//   당일 120초(실시간 갱신), 지난 날짜 600초, 당일 빈 결과 30초(오전에 굳지 않게).
// · 값이 없거나 미지원 품목·휴장일이면 200 + 빈 rows로 조용히 답합니다(화면은 카드를 숨김).
//   원천 통신 실패만 503 source_unavailable(캐시 안 함). 내부 이름은 응답 문구에 쓰지 않습니다.

const GARAK_BASE = "https://www.garak.co.kr/homepage/publicdata/dataJsonOpen.do";
const DEFAULT_API_ID = "16335";
const DATA_ID = "data36";
const PAGE_SIZE = 500;
const MAX_PAGES = 4;
const CACHE_PATH = "__garak_cache";
const CACHE_VERSION = "1";
const TTL_TODAY = 120;
const TTL_PAST = 600;
const TTL_EMPTY = 30;
const FETCH_TIMEOUT_MS = 8000;
const TOTAL_BUDGET_MS = 15000;

// 품목 표기 변형 사전 — functions/api/auction.js의 ITEM_VARIANTS와 같은 표입니다.
// (Pages Functions 파일은 서로 따로 번들되어 import하지 않고 복사해 둡니다. scripts/test-garak.mjs가
//  두 표가 같은지 확인합니다.) 배열의 첫 값이 가락시장 원천이 실제로 쓰는 표기입니다.
const ITEM_VARIANTS = [
  ["쥬키니", "주키니"],
  ["쥬키니호박", "주키니호박"],
  ["샤인", "샤인머스캣", "샤인머스켓", "샤인마스캇", "샤인마스켓"],
  ["마스캇", "머스캣", "머스켓"],
  ["멜론", "메론"],
  ["알배기", "알배추", "알배기배추"],
  ["칼리플라워", "콜리플라워", "꽃양배추"],
];

function squash(s) {
  return String(s == null ? "" : s).replace(/\s+/g, "").toLowerCase();
}

// 검색어 → 가락시장 API에 시도할 품목명 목록(앞에서부터 시도해 처음 나온 결과를 씁니다).
//   1) 표기 변형이면 원천 표기(묶음의 첫 값)를 먼저(예: 주키니 → 쥬키니, 메론 → 멜론)
//   2) 사용자가 적은 표기 그대로
//   3) 띄어 쓴 표기는 빈칸을 지운 표기도 한 번 더(예: "쥬키니 호박" → "쥬키니호박")
export function garakQueriesOf(term) {
  const t = String(term == null ? "" : term).trim();
  if (!t) return [];
  const out = [];
  const add = (q) => {
    const v = String(q == null ? "" : q).trim();
    if (v && !out.includes(v)) out.push(v);
  };
  const st = squash(t);
  for (const group of ITEM_VARIANTS) {
    const hit = group.some((k) => {
      const sk = squash(k);
      return sk && (st === sk || st.includes(sk));
    });
    if (!hit) continue;
    add(group[0]);
    add(t);
  }
  add(t);
  if (/\s/.test(t)) add(t.replace(/\s+/g, ""));
  return out;
}

// "   39,000" · "-2,137" · "95.0" → 숫자(쉼표·공백 제거, 부호·소수 보존). 빈 값·"-"는 null.
export function parsePrice(raw) {
  if (raw == null) return null;
  const s = String(raw).replace(/[,\s]/g, "");
  if (!s || s === "-" || s === "null" || s === "undefined") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// 거래단위 표기 다듬기 — "10 kg상자" → "10kg 상자", "8 Kg그물망" → "8kg 그물망", "50 개" → "50개"
export function cleanUnit(raw) {
  const s = String(raw == null ? "" : raw).replace(/\s+/g, " ").trim();
  if (!s) return "";
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(kg|g)(?:\s*(.*))?$/i);
  if (m) {
    const rest = (m[3] || "").trim();
    return `${m[1]}${m[2].toLowerCase()}${rest ? ` ${rest}` : ""}`;
  }
  const m2 = s.match(/^(\d+(?:\.\d+)?)\s*(.+)$/);
  if (m2 && /^(개|개입|포기|단|봉|박스|상자|그물망|망|통|병|팩|묶음)$/.test(m2[2].trim())) {
    return `${m2[1]}${m2[2].trim()}`;
  }
  return s;
}

// 가락시장 JSON 응답 본문 풀기.
//   {"resultData":[...]}                          → rows
//   HTML 안 `{ LIST_COUNT: 0, ApiErrorMsg:... }`   → 빈 결과
//   그 밖의 모양(인증 오류 XML 등)                 → invalid
export function parseGarakBody(text) {
  const t = String(text == null ? "" : text).trim();
  if (!t) return { rows: [], empty: true };
  if (t.startsWith("{")) {
    try {
      const j = JSON.parse(t);
      if (Array.isArray(j.resultData)) return { rows: j.resultData, empty: j.resultData.length === 0 };
      if (Array.isArray(j.list)) return { rows: j.list, empty: j.list.length === 0 };
      if (Number(j.LIST_COUNT || 0) === 0) return { rows: [], empty: true };
    } catch (_) {
      /* JSON이 아니면 아래 빈 결과 꼴을 확인합니다. */
    }
  }
  if (/LIST_COUNT\s*:\s*0\b/.test(t)) return { rows: [], empty: true };
  return { rows: [], empty: true, invalid: true };
}

// 원천 행 → 화면이 쓰는 값만 담은 행
export function normalizeGarakRows(rawRows) {
  const out = [];
  for (const r of rawRows || []) {
    if (!r) continue;
    const name = String(r.PUM_NM == null ? "" : r.PUM_NM).replace(/\s+/g, " ").trim();
    const grade = String(r.G_NAME == null ? "" : r.G_NAME).trim();
    const unit = cleanUnit(r.U_NAME);
    const avg = parsePrice(r.AV_P);
    if (!name || avg == null) continue;
    const min = parsePrice(r.MI_P);
    const max = parsePrice(r.MA_P);
    out.push({
      name,
      grade,
      unit,
      avg,
      min: min == null ? avg : min,
      max: max == null ? avg : max,
      fluc: parsePrice(r.FLUC),
      prevAvg: parsePrice(r.D_MARK_P),
      prevRate: parsePrice(r.D_MARK_R),
      weekAvg: parsePrice(r.J_SAME_P),
      weekRate: parsePrice(r.J_SAME_R),
      yearAvg: parsePrice(r.J_SAME_MARK_P),
      yearRate: parsePrice(r.J_SAME_MARK_R),
      rowno: Number(r.ROWNO) || 0,
    });
  }
  return out;
}

export function kstTodayYmd() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, "");
}

export function toYmd(raw) {
  const s = String(raw == null ? "" : raw).replace(/[^0-9]/g, "");
  if (s.length === 8) return s;
  return kstTodayYmd();
}

// 기준일에서 days일 전(YYYYMMDD). 그날이 일요일이면 하루 더 앞(토요일)으로 당깁니다.
export function prevYmd(ymd, days) {
  const t = Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)));
  let d = new Date(t - (days || 1) * 86400000);
  if (d.getUTCDay() === 0) d = new Date(d.getTime() - 86400000);
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

export function isoOfYmd(ymd) {
  return ymd && ymd.length === 8 ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : "";
}

export function cacheTtlFor(ymd, hasRows) {
  const today = kstTodayYmd();
  if (ymd === today) return hasRows ? TTL_TODAY : TTL_EMPTY;
  if (ymd > today) return TTL_EMPTY;
  return hasRows ? TTL_PAST : TTL_PAST;
}

function edgeCache() {
  try {
    if (typeof caches !== "undefined" && caches && caches.default) return caches.default;
  } catch (_) {}
  return null;
}

function garakUrl(query, dates, apiId, passwd, pageIdx) {
  const params = [
    ["id", apiId],
    ["passwd", passwd],
    ["dataid", DATA_ID],
    ["pagesize", String(PAGE_SIZE)],
    ["pageidx", String(pageIdx)],
    ["portal.templet", "false"],
    ["s_date", dates.ymd],
    ["s_date_p", dates.ymdP],
    ["s_date_p7", dates.ymdP7],
    ["p_pos_gubun", "1"],
    ["s_pum_nm", "2"],
    ["s_pummok", query],
  ];
  return `${GARAK_BASE}?${params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
}

async function fetchGarakPage(query, dates, cfg, pageIdx, timeoutMs) {
  const url = garakUrl(query, dates, cfg.apiId, cfg.passwd, pageIdx);
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer = 0;
  if (controller) {
    timer = setTimeout(() => {
      try { controller.abort(); } catch (_) {}
    }, timeoutMs);
  }
  try {
    const res = await fetch(url, {
      ...(controller ? { signal: controller.signal } : {}),
      headers: {
        Accept: "application/json, text/javascript, */*; q=0.01",
        "User-Agent": "Mozilla/5.0 (compatible; auction-price-webapp/1.0)",
      },
    });
    if (!res.ok) {
      // 잘못된 인증번호는 500 — 어떤 경우든 '자료 없음'이 아니라 오류로 봅니다.
      return { error: { kind: "http", status: res.status } };
    }
    const text = await res.text();
    const parsed = parseGarakBody(text);
    if (parsed.invalid) return { error: { kind: "bad_response" } };
    return parsed;
  } catch (_) {
    return { error: { kind: "network" } };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// 품목명 하나로 전체 쪽을 모읍니다. 쪽 크기(PAGE_SIZE)보다 적게 오면 마지막 쪽입니다.
async function fetchGarakAll(query, dates, cfg, deadline) {
  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const left = deadline - Date.now();
    if (left < 1500) break;
    const got = await fetchGarakPage(query, dates, cfg, page, Math.min(FETCH_TIMEOUT_MS, left));
    if (got.error) return { error: got.error, rows };
    if (!got.rows.length) break;
    rows.push(...got.rows);
    if (got.rows.length < PAGE_SIZE) break;
  }
  return { rows };
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const item = (url.searchParams.get("item") || "").trim();
  const ymd = toYmd(url.searchParams.get("date"));
  const dateIso = isoOfYmd(ymd);
  const apiId = String((env && env.GARAK_API_ID) || DEFAULT_API_ID);
  const passwd = (env && env.GARAK_API_PASSWD) || "";

  const json = (payload, status, ttl) =>
    new Response(JSON.stringify(payload), {
      status: status || 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": ttl ? `public, max-age=30, s-maxage=${ttl}` : "no-store",
      },
    });

  // 인증값이 없으면 이 경로는 조용히 비어 있습니다(앱은 카드를 숨김).
  if (!passwd) return json({ date: dateIso, item, rows: [], noKey: true }, 200);

  const queries = garakQueriesOf(item);
  if (!queries.length) return json({ date: dateIso, item, rows: [], query: "" }, 200, TTL_EMPTY);

  // 엣지 캐시 — 같은 날짜·검색어 묶음이면 원천을 다시 부르지 않습니다(하루 한도 10,000회 보호).
  const cache = edgeCache();
  const key = cache
    ? new Request(
        `${url.origin}/${CACHE_PATH}?v=${CACHE_VERSION}&date=${ymd}&q=${encodeURIComponent(queries.join("|"))}`,
        { method: "GET" }
      )
    : null;
  if (key) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const data = await hit.json();
        return new Response(JSON.stringify(data), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": `public, max-age=30, s-maxage=${cacheTtlFor(ymd, data.rows && data.rows.length > 0)}`,
            "X-Cache": "HIT",
          },
        });
      }
    } catch (_) {}
  }

  const dates = { ymd, ymdP: prevYmd(ymd, 1), ymdP7: prevYmd(ymd, 7) };
  const cfg = { apiId, passwd };
  const deadline = Date.now() + TOTAL_BUDGET_MS;
  let raw = [];
  let hitQuery = "";
  let error = null;
  for (const q of queries) {
    const got = await fetchGarakAll(q, dates, cfg, deadline);
    if (got.error) {
      error = got.error;
      break;
    }
    if (got.rows.length) {
      raw = got.rows;
      hitQuery = q;
      break;
    }
    hitQuery = hitQuery || q;
  }

  if (error) {
    return json({ date: dateIso, item, rows: [], error: "source_unavailable", retryable: true }, 503);
  }

  const rows = normalizeGarakRows(raw);
  const payload = { date: dateIso, item, query: hitQuery || queries[0], source: "garak", rows };

  if (key) {
    const ttl = cacheTtlFor(ymd, rows.length > 0);
    const toStore = new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, s-maxage=${ttl}` },
    });
    const p = cache.put(key, toStore).catch(() => {});
    if (typeof context.waitUntil === "function") {
      try { context.waitUntil(p); } catch (_) {}
    }
  }

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=30, s-maxage=${cacheTtlFor(ymd, rows.length > 0)}`,
      "X-Cache": "MISS",
    },
  });
}
