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

// 별칭 → 원천 API의 중분류명(item) + 소분류코드(sclsf)
const ITEM_ALIASES = [
  { keywords: ["쥬키니", "주키니"], item: "호박", sclsf: "02" },
  { keywords: ["애호박"], item: "호박", sclsf: "01" },
  { keywords: ["단호박"], item: "호박", sclsf: "05" },
  { keywords: ["늙은호박"], item: "호박", sclsf: "03" },
  { keywords: ["풋호박"], item: "호박", sclsf: "04" },
];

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
const MAFRA_BUDGET_MS = 12000; // 3차 경로 전체에 걸어 두는 시간(화면은 18초에 끊습니다)
const MAFRA_CONCURRENCY = 6; // Cloudflare 동시 연결 한도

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
//   { items, total, partial, markets }   정상 응답(0건 포함)
//   { error: { kind, ... } }             키 없음·품목 코드 없음·전부 실패
async function fetchMafra(dateIso, market, item, apiKey) {
  if (!apiKey) return { error: { kind: "no_key" } };
  const code = findItemCode(item);
  if (!code) return { error: { kind: "no_item_code" } };

  const targets = market ? [market] : MAFRA_MARKETS.slice();
  const started = Date.now();
  const items = [];
  let total = 0;
  let ok = 0;
  let failed = 0;
  let lastError = null;
  let skipped = 0;

  for (let i = 0; i < targets.length; i += MAFRA_CONCURRENCY) {
    if (Date.now() - started > MAFRA_BUDGET_MS) {
      skipped = targets.length - i;
      break;
    }
    const chunk = targets.slice(i, i + MAFRA_CONCURRENCY);
    const out = await Promise.all(
      chunk.map((m) => fetchMafraMarket(dateIso, m, code, apiKey, Math.max(3000, MAFRA_BUDGET_MS - (Date.now() - started))))
    );
    for (const o of out) {
      if (o.error) {
        failed += 1;
        lastError = o.error;
      } else {
        ok += 1;
        total += o.total;
        for (const it of o.items) items.push(it);
        // 1,000건 한도를 넘겨 쌓이지 않게 합니다.
        if (items.length >= MAFRA_PAGE_ROWS * 4) break;
      }
    }
    if (items.length >= MAFRA_PAGE_ROWS * 4) break;
  }

  const markets = { tried: targets.length, ok, failed, skipped };
  if (!ok) return { error: lastError || { kind: "network" }, markets };
  return { items, total: Math.max(total, items.length), partial: failed + skipped > 0, markets };
}


function toIsoDate(raw) {
  const s = (raw || "").replace(/[^0-9]/g, "");
  if (s.length === 8) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  const now = new Date(Date.now() + 9 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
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
function buildConditions(term) {
  const t = (term || "").trim();
  if (!t) return [{ label: "all", extra: {} }];

  const conds = [];
  const alias = ITEM_ALIASES.find((a) => a.keywords.some((k) => t.includes(k)));
  if (alias) {
    conds.push({
      label: `alias ${alias.item}/${alias.sclsf}`,
      extra: { "cond[gds_mclsf_nm::EQ]": alias.item, "cond[gds_sclsf_cd::EQ]": alias.sclsf },
    });
  }
  conds.push({ label: `item=${t}`, extra: { "cond[gds_mclsf_nm::EQ]": t } });
  conds.push({ label: `item~${t}`, extra: { "cond[gds_mclsf_nm::LIKE]": t } });
  conds.push({ label: `variety~${t}`, extra: { "cond[gds_sclsf_nm::LIKE]": t } });
  conds.push({ label: `corpitem~${t}`, extra: { "cond[corp_gds_item_nm::LIKE]": t } });
  return conds;
}

// 한 번의 원천 호출. 결과를 세 갈래로 구분해 돌려줍니다.
//   { items, total }            정상 응답(0건 포함)
//   { error: { kind, ... } }    서비스 오류·통신 실패 — 조건을 바꿔도 같은 결과입니다
async function fetchOnce(baseUrl, params, serviceKey) {
  const qs = new URLSearchParams(params).toString();
  const url = `${baseUrl}?serviceKey=${serviceKey}&${qs}`;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer = 0;
  if (controller) {
    timer = setTimeout(() => {
      try { controller.abort(); } catch (_) {}
    }, ATTEMPT_TIMEOUT_MS);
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
    const resultCode = data.response.header ? String(data.response.header.resultCode || "") : "00";
    if (resultCode && resultCode !== "00") {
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
async function queryUpstream(baseUrl, baseParams, conds, serviceKey) {
  const started = Date.now();
  for (const cond of conds) {
    // 조건을 넓혀 가며 여러 번 부를 때 전체 시간이 길어지지 않게 상한을 둡니다.
    if (Date.now() - started > WIDEN_BUDGET_MS) {
      return { items: [], total: 0, cond: null, failed: true, failure: { kind: "timeout" }, tried: cond.label };
    }
    const params = { ...baseParams };
    for (const [k, v] of Object.entries(cond.extra)) {
      if (v !== undefined && v !== null && v !== "") params[k] = String(v);
    }
    const out = await fetchOnce(baseUrl, params, serviceKey);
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
      "Cache-Control": status && status !== 200 ? "no-store" : "public, s-maxage=60, stale-while-revalidate=300",
    },
  });
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const dateIso = toIsoDate(url.searchParams.get("date"));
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

  const conds = buildConditions(item);

  const routes = [];
  const unavailable = () =>
    jsonResponse(
      {
        error: "source_unavailable",
        retryable: true,
        date: dateIso,
        item,
        market,
        origin,
        routes,
        rows: [],
      },
      503
    );

  try {
    // 1) 실시간 경매정보 (기본 경로)
    let result = { items: [], total: 0, cond: null, failed: false, failure: null };
    let source = "realtime";
    let degraded = false;

    if (mode !== "origin") {
      result = await queryUpstream(REALTIME_URL, baseParams, conds, serviceKey);
      routes.push({ provider: "realtime", failed: result.failed, error: result.failure });
    } else {
      result.failed = true; // mode=origin 이면 처음부터 경매원천정보만 씁니다
      result.failure = { kind: "skipped" };
    }

    // 2) 기본 경로가 죽었거나 결과가 비었으면 경매원천정보(마감 후 확정 데이터)로 넘어갑니다.
    //    이 API는 원래 시장 코드가 있어야 응답하지만, 시장을 고르지 않은 검색에서도
    //    한 번은 시도합니다(장애 때 다른 경로를 하나라도 더 거쳐 보기 위해서).
    if (result.failed || (!result.items.length && market)) {
      const alt = await queryUpstream(ORIGIN_URL, baseParams, conds, serviceKey);
      routes.push({ provider: "origin", failed: alt.failed, error: alt.failure });
      if (!alt.failed) {
        // 다른 경로에서 정상 응답을 받았습니다(0건이어도 '응답을 받은' 것입니다).
        degraded = result.failed && mode !== "origin" ? true : degraded;
        result = alt;
        source = "origin";
      }
    }

    // 3) 위 두 경로가 모두 죽었거나, 1차 장애 뒤 2차가 0건이면 마지막으로
    //    농림축산식품 공공데이터포털 오픈 API를 한 번 더 시도합니다.
    //    (정식 키 MAFRA_OPENAPI_KEY 가 있을 때만. 없으면 이 경로는 건너뜁니다.)
    if (result.failed || (degraded && !result.items.length)) {
      const mf = await fetchMafra(dateIso, market, item, mafraKey);
      routes.push({ provider: "mafra", failed: !!mf.error, error: mf.error || null, markets: mf.markets || null });
      if (!mf.error) {
        degraded = true;
        result = { items: mf.items.map(mapMafraRow), total: mf.total, cond: "openapi codes", failed: false, failure: null, mapped: true };
        source = "mafra";
      }
    }

    if (result.failed) {
      // 모든 경로가 죽었습니다. 200 + 빈 결과로 속이지 않고 장애를 그대로 알립니다.
      return unavailable();
    }

    const needle = item.toLowerCase();
    const rows = (result.mapped ? result.items : result.items.map(mapRow))
      .filter((r) => !needle || r.haystack.toLowerCase().includes(needle))
      .filter((r) => !origin || r.sanname.includes(origin))
      .sort((a, b) => String(b.sbidtime).localeCompare(String(a.sbidtime)));

    for (const r of rows) delete r.haystack;

    // 기본 경로가 죽어 다른 경로로 넘어왔는데 거기서도 0건이면, 그것이 '경매가 없었다'는
    // 뜻인지 '다른 경로가 답을 못 준 것'인지 구분할 수 없습니다. 이때는 빈 표 대신
    // 장애 안내를 띄웁니다(화면이 '-'만 보여 주지 않도록).
    if (degraded && !rows.length) {
      return unavailable();
    }

    return jsonResponse({
      demo: false,
      source,
      degraded,
      date: dateIso,
      item,
      market,
      matched: result.cond,
      total: result.total,
      truncated: result.total > rows.length,
      rows,
    });
  } catch (err) {
    return jsonResponse({ error: "upstream_failed", retryable: true, detail: String(err), rows: [] }, 502);
  }
}
