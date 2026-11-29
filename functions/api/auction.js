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

const REALTIME_URL = "https://apis.data.go.kr/B552845/katRealTime2/trades2";
const ORIGIN_URL = "https://apis.data.go.kr/B552845/katOrigin/trades";
const PAGE_ROWS = 1000;

// 별칭 → 원천 API의 중분류명(item) + 소분류코드(sclsf)
const ITEM_ALIASES = [
  { keywords: ["쥬키니", "주키니"], item: "호박", sclsf: "02" },
  { keywords: ["애호박"], item: "호박", sclsf: "01" },
  { keywords: ["단호박"], item: "호박", sclsf: "05" },
  { keywords: ["늙은호박"], item: "호박", sclsf: "03" },
  { keywords: ["풋호박"], item: "호박", sclsf: "04" },
];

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

async function queryUpstream(baseUrl, baseParams, conds, serviceKey) {
  for (const cond of conds) {
    const params = new URLSearchParams(baseParams);
    for (const [k, v] of Object.entries(cond.extra)) {
      if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
    }
    const url = `${baseUrl}?serviceKey=${serviceKey}&${params.toString()}`;
    let body;
    try {
      const res = await fetch(url);
      const data = await res.json();
      body = data?.response?.body;
    } catch (_) {
      continue;
    }
    if (!body) continue;
    let items = body?.items?.item ?? [];
    if (!Array.isArray(items)) items = items ? [items] : [];
    if (items.length) {
      return { items, total: Number(body?.totalCount || items.length), cond: cond.label };
    }
  }
  return { items: [], total: 0, cond: null };
}

function jsonResponse(payload, status) {
  return new Response(JSON.stringify(payload), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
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

  try {
    // 1) 실시간 경매정보: 오늘과 최근 며칠을 전 시장 대상으로 줍니다.
    let result = { items: [], total: 0, cond: null };
    let source = "realtime";
    if (mode !== "origin") {
      result = await queryUpstream(REALTIME_URL, baseParams, conds, serviceKey);
    }

    // 2) 비어 있으면 경매원천정보(마감 후 확정 데이터). 이 API는 시장 코드가 있어야 응답합니다.
    if (!result.items.length && market) {
      result = await queryUpstream(ORIGIN_URL, baseParams, conds, serviceKey);
      source = "origin";
    }

    const needle = item.toLowerCase();
    const rows = result.items
      .map(mapRow)
      .filter((r) => !needle || r.haystack.toLowerCase().includes(needle))
      .filter((r) => !origin || r.sanname.includes(origin))
      .sort((a, b) => String(b.sbidtime).localeCompare(String(a.sbidtime)));

    for (const r of rows) delete r.haystack;

    return jsonResponse({
      demo: false,
      source,
      date: dateIso,
      item,
      market,
      matched: result.cond,
      total: result.total,
      truncated: result.total > rows.length,
      rows,
    });
  } catch (err) {
    return jsonResponse({ error: "upstream_failed", detail: String(err) }, 502);
  }
}
