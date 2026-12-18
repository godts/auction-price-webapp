// 장애·폴백 공지 팝업 단위 테스트 (2026-12-19)
// ------------------------------------------------------------------
// 1) functions/api/auction.js — 응답 meta(장애·폴백 판별 요약)를 확인합니다.
//    fetch를 가짜로 바꿔 원천(aT 실시간·경매원천, 농식품 정산)을 흉내 냅니다(외부 호출 없음).
//      · 정상 실시간 수집 → meta 없음/정상, 팝업 없음
//      · 실시간 실패 → 경매원천(origin) 성공 → realtimeFailed
//      · 실시간·원천 실패 → 농식품(mafra) 우회·날짜 폴백·일부 시장 누락
//      · 과거 날짜: 실시간 정상 0건 → 3차 경로 부분 수집(partial)
//      · 과거 날짜: 모두 정상 0건(휴장일) → partial 아님, 팝업 없음
//      · 모든 경로 실패 → 503 source_unavailable + meta.unavailable
// 2) index.html 안 // [NOTICE-PURE:START] … END 사이의 순수 함수
//      · noticeIncidentOf  : 응답 → 장애·폴백 공지(정상이면 null)
//      · noticeSuppressed·noticeWithSeen·noticeWithMute : 세션/하루 중복 방지
//   사용: node scripts/test-notice.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const auction = await import(join(root, "functions/api/auction.js"));

const html = readFileSync(join(root, "index.html"), "utf8");
const m = html.match(/\/\/ \[NOTICE-PURE:START\]([\s\S]*?)\/\/ \[NOTICE-PURE:END\]/);
assert.ok(m, "index.html에서 [NOTICE-PURE] 블록을 찾지 못했습니다");
const front = new Function(
  `${m[1]}; return { noticeDateText, noticeIncidentOf, noticeSuppressed, noticeWithSeen, noticeWithMute };`
)();

let pass = 0;
function test(name, fn) {
  const out = fn();
  if (out && typeof out.then === "function") {
    return out.then(() => {
      pass += 1;
      console.log(`ok ${pass} - ${name}`);
    });
  }
  pass += 1;
  console.log(`ok ${pass} - ${name}`);
  return Promise.resolve();
}

// ── 날짜 (실행 시각과 상관없이 오늘·어제를 구합니다) ─────────────────
function kstTodayIso() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}
function shiftIso(iso, delta) {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + delta * 86400000).toISOString().slice(0, 10);
}
function ymd(iso) {
  return iso.replace(/-/g, "");
}
const TODAY = kstTodayIso();
const YESTERDAY = shiftIso(TODAY, -1);

// ── 가짜 원천 응답 ───────────────────────────────────────────────────
const realFetch = globalThis.fetch;
function jsonRes(body, status) {
  return new Response(JSON.stringify(body), { status: status || 200, headers: { "Content-Type": "application/json" } });
}
function serviceError() {
  return jsonRes({
    OpenAPI_ServiceResponse: {
      cmmMsgHeader: { errMsg: "SERVICE ERROR", returnAuthMsg: "SERVICE ERROR", returnReasonCode: "30" },
    },
  });
}
function atRow(over) {
  return {
    scsbd_dt: `${TODAY} 03:10:00`,
    whsl_mrkt_cd: "110001",
    whsl_mrkt_nm: "서울가락",
    corp_nm: "한국청과(주)",
    plor_nm: "충청남도 논산시",
    gds_mclsf_nm: "호박",
    gds_sclsf_nm: "쥬키니호박",
    corp_gds_item_nm: "쥬키니호박",
    corp_gds_vrty_nm: "",
    unit_qty: "10.000",
    unit_nm: "kg",
    pkg_nm: "상자",
    grd_nm: "",
    qty: "12",
    scsbd_prc: "35000",
    ...over,
  };
}
function atBody(rows) {
  return {
    response: {
      header: { resultCode: "0", resultMsg: "정상" },
      body: { totalCount: rows.length, items: rows.length ? { item: rows } : "" },
    },
  };
}
function mafraXml(rows) {
  const items = rows
    .map((r) => `<row>${Object.entries(r).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}</row>`)
    .join("");
  return `<response><header><code>INFO-000</code><message>정상</message></header><body><items>${items}</items><totalCnt>${rows.length}</totalCnt></body></response>`;
}
function mafraErrXml(code) {
  return `<response><header><code>${code || "SERVICETIME"}</code><message>service time error</message></header><body><items></items><totalCnt>0</totalCnt></body></response>`;
}
function mafraRow(salecode, market) {
  return {
    SALEDATE: salecode,
    WHSALCD: market,
    WHSALNAME: market === "110001" ? "서울가락" : "인천남촌",
    CMPNAME: "인천농산물㈜",
    LARGENAME: "호박",
    MIDNAME: "호박",
    SMALLNAME: "쥬키니호박",
    SANNAME: "충남 논산시",
    COST: "48000",
    QTY: "3",
    STD: "10.000kg상자",
    SBIDTIME: `${TODAY} 03:53:16`,
  };
}

function mockFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("apis.data.go.kr/B552845/katRealTime2")) return handler.realtime(u);
    if (u.includes("apis.data.go.kr/B552845/katOrigin")) return handler.origin(u);
    if (u.includes("data.mafra.go.kr")) return handler.mafra(u);
    throw new Error(`예상하지 못한 호출: ${u}`);
  };
  return calls;
}
function dateOf(u) {
  return new URL(u).searchParams.get("cond[trd_clcln_ymd::EQ]");
}
function mafraDate(u) {
  return new URL(u).searchParams.get("SALEDATE");
}
function mafraMarket(u) {
  return new URL(u).searchParams.get("WHSALCD");
}

const ENV = { DATA_GO_KR_SERVICE_KEY: "testkey", MAFRA_OPENAPI_KEY: "testmafra" };

async function callApi(qs, env) {
  const req = new Request(`https://example.test/api/auction?${qs}`);
  const res = await auction.onRequest({ request: req, env: env || ENV, waitUntil: () => {} });
  return { status: res.status, body: await res.json() };
}

// ══ 1. 서버 meta ═════════════════════════════════════════════════════
await test("정상 실시간 수집 — meta는 모두 false(장애 아님), 기존 필드 그대로", async () => {
  mockFetch({
    realtime: () => jsonRes(atBody([atRow({})])),
    origin: () => { throw new Error("정상 실시간이면 원천을 부르지 않습니다"); },
    mafra: () => { throw new Error("정상 실시간이면 3차 경로를 부르지 않습니다"); },
  });
  const r = await callApi(`item=${encodeURIComponent("쥬키니")}&date=${ymd(TODAY)}`);
  globalThis.fetch = realFetch;
  assert.equal(r.status, 200);
  assert.equal(r.body.source, "realtime");
  assert.equal(r.body.isFallbackDate, false);
  assert.equal(r.body.partial, false);
  assert.deepEqual(r.body.meta, {
    requestedDate: TODAY,
    resolvedDate: TODAY,
    source: "realtime",
    dateFallback: false,
    degraded: false,
    realtimeFailed: false,
    originFailed: false,
    primaryFailed: false,
    partial: false,
    markets: null,
    empty: false,
    unavailable: false,
  });
  // 정상 응답에는 공지 팝업이 뜨지 않습니다.
  assert.equal(front.noticeIncidentOf({ httpStatus: 200, json: r.body, today: TODAY }), null);
});

await test("실시간 실패 → 경매원천(origin) 성공 — realtimeFailed·primaryFailed, 날짜 폴백 아님", async () => {
  mockFetch({
    realtime: () => serviceError(),
    origin: () => jsonRes(atBody([atRow({ scsbd_dt: `${YESTERDAY} 03:10:00` })])),
    mafra: () => { throw new Error("원천이 성공하면 3차 경로를 부르지 않습니다"); },
  });
  const r = await callApi(`item=${encodeURIComponent("쥬키니")}&date=${ymd(TODAY)}&fallbackLatest=0`);
  globalThis.fetch = realFetch;
  assert.equal(r.status, 200);
  assert.equal(r.body.source, "origin");
  assert.equal(r.body.degraded, true); // 기존 필드 유지
  assert.equal(r.body.meta.realtimeFailed, true);
  assert.equal(r.body.meta.originFailed, false);
  assert.equal(r.body.meta.primaryFailed, true);
  assert.equal(r.body.meta.dateFallback, false);
  assert.equal(r.body.meta.partial, false);
  const inc = front.noticeIncidentOf({ httpStatus: 200, json: r.body, today: TODAY });
  assert.equal(inc.kind, "source");
  assert.equal(inc.sig, `source:${TODAY}`);
  assert.equal(inc.info, false);
  assert.ok(inc.lines.some((l) => l.includes("마감 후 확정된 자료")));
});

await test("실시간·원천 실패 → 3차 경로로 어제 자료(날짜 폴백 + 일부 시장 누락)", async () => {
  let mafraCalls = 0;
  mockFetch({
    realtime: () => serviceError(),
    origin: () => serviceError(),
    mafra: (u) => {
      mafraCalls += 1;
      const d = mafraDate(u);
      const mk = mafraMarket(u);
      if (d === ymd(TODAY)) return new Response(mafraXml([]), { status: 200 });
      // 어제: 대표 시장(110001)에 자료, 나머지 시장 중 2곳은 시간 초과 오류
      if (mk === "110001") return new Response(mafraXml([mafraRow(ymd(YESTERDAY), "110001")]), { status: 200 });
      if (mk === "230001" || mk === "240001") return new Response(mafraErrXml("SERVICETIME"), { status: 200 });
      return new Response(mafraXml([]), { status: 200 });
    },
  });
  const r = await callApi(`item=${encodeURIComponent("쥬키니")}&date=${ymd(TODAY)}`);
  globalThis.fetch = realFetch;
  assert.equal(r.status, 200);
  assert.ok(mafraCalls > 2);
  assert.equal(r.body.source, "mafra");
  assert.equal(r.body.isFallbackDate, true);
  assert.equal(r.body.date, YESTERDAY);
  assert.equal(r.body.requestedDate, TODAY);
  assert.equal(r.body.resolvedDate, YESTERDAY);
  assert.equal(r.body.rows.length, 1);
  // 날짜 폴백 + 1·2차 실패 + 일부 시장 실패(2곳)
  assert.equal(r.body.meta.dateFallback, true);
  assert.equal(r.body.meta.realtimeFailed, true);
  assert.equal(r.body.meta.originFailed, true);
  assert.equal(r.body.meta.primaryFailed, true);
  assert.equal(r.body.partial, true);
  assert.equal(r.body.meta.partial, true);
  assert.equal(r.body.meta.markets.failed, 2);
  // 날짜별 점검 기록에도 같은 정보가 붙습니다
  const last = r.body.checkedDates[r.body.checkedDates.length - 1];
  assert.equal(last.date, YESTERDAY);
  assert.equal(last.realtimeFailed, true);
  assert.equal(last.partial, true);

  const inc = front.noticeIncidentOf({ httpStatus: 200, json: r.body, today: TODAY });
  assert.equal(inc.kind, "source");
  assert.equal(inc.sig, `source:${YESTERDAY}`);
  assert.equal(inc.title, "실시간 시세 서버 장애 안내");
  assert.ok(inc.lines[0].includes(`오늘(${front.noticeDateText(TODAY)})`));
  assert.ok(inc.lines[0].includes(front.noticeDateText(YESTERDAY)));
  assert.ok(inc.lines[1].includes("일부 시장"));
});

await test("날짜 폴백만(실시간 정상, 오늘은 아직 0건 → 어제 자료) — kind date, 폴백 아님 위치 표시", async () => {
  mockFetch({
    realtime: (u) => (dateOf(u) === TODAY
      ? jsonRes(atBody([]))
      : jsonRes(atBody([atRow({ scsbd_dt: `${YESTERDAY} 03:10:00` })]))),
    origin: () => { throw new Error("오늘 전체 시장 0건이면 원천을 부르지 않습니다"); },
    mafra: () => { throw new Error("장애가 아니면 3차 경로를 부르지 않습니다"); },
  });
  const r = await callApi(`item=${encodeURIComponent("쥬키니")}&date=${ymd(TODAY)}`);
  globalThis.fetch = realFetch;
  assert.equal(r.status, 200);
  assert.equal(r.body.source, "realtime");
  assert.equal(r.body.isFallbackDate, true);
  assert.equal(r.body.date, YESTERDAY);
  assert.equal(r.body.meta.dateFallback, true);
  assert.equal(r.body.meta.primaryFailed, false);
  assert.equal(r.body.meta.partial, false);

  const inc = front.noticeIncidentOf({ httpStatus: 200, json: r.body, today: TODAY });
  assert.equal(inc.kind, "date");
  assert.equal(inc.sig, `date:${YESTERDAY}`);
  assert.equal(inc.info, true);
  assert.ok(inc.lines[0].includes(`오늘(${front.noticeDateText(TODAY)})`));
  assert.ok(inc.lines[0].includes(front.noticeDateText(YESTERDAY)));
  assert.ok(inc.lines.some((l) => l.includes("휴장일")));
});

await test("과거 날짜 — 실시간·원천은 정상 0건, 3차 경로가 일부 시장만 받음(partial)", async () => {
  mockFetch({
    realtime: () => jsonRes(atBody([])),
    origin: () => jsonRes(atBody([])),
    mafra: (u) => {
      const mk = mafraMarket(u);
      if (mk === "110001") return new Response(mafraXml([mafraRow(ymd(YESTERDAY), "110001")]), { status: 200 });
      if (mk === "230001") return new Response(mafraErrXml("SERVICETIME"), { status: 200 });
      return new Response(mafraXml([]), { status: 200 });
    },
  });
  const r = await callApi(`item=${encodeURIComponent("쥬키니")}&date=${ymd(YESTERDAY)}`);
  globalThis.fetch = realFetch;
  assert.equal(r.status, 200);
  assert.equal(r.body.source, "mafra");
  assert.equal(r.body.isFallbackDate, false);
  assert.equal(r.body.meta.realtimeFailed, false);
  assert.equal(r.body.meta.originFailed, false);
  assert.equal(r.body.meta.primaryFailed, false);
  assert.equal(r.body.meta.partial, true);
  assert.equal(r.body.partial, true);

  const inc = front.noticeIncidentOf({ httpStatus: 200, json: r.body, today: TODAY });
  assert.equal(inc.kind, "partial");
  assert.equal(inc.sig, `partial:${YESTERDAY}`);
  assert.ok(inc.lines[0].includes(front.noticeDateText(YESTERDAY)));
});

await test("과거 날짜 — 아무 자료도 없는 휴장일(대표 시장만 보고 조기 종료)은 partial 아님·팝업 없음", async () => {
  mockFetch({
    realtime: () => jsonRes(atBody([])),
    origin: () => jsonRes(atBody([])),
    mafra: () => new Response(mafraXml([]), { status: 200 }),
  });
  const r = await callApi(`item=${encodeURIComponent("쥬키니")}&date=${ymd(YESTERDAY)}`);
  globalThis.fetch = realFetch;
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.rows, []);
  assert.equal(r.body.meta.empty, true);
  assert.equal(r.body.meta.partial, false);
  assert.equal(r.body.meta.dateFallback, false);
  assert.equal(r.body.meta.primaryFailed, false);
  assert.equal(front.noticeIncidentOf({ httpStatus: 200, json: r.body, today: TODAY }), null);
});

await test("모든 경로 실패 — 503 source_unavailable + meta.unavailable", async () => {
  mockFetch({
    realtime: () => serviceError(),
    origin: () => serviceError(),
    mafra: () => new Response(mafraErrXml("SERVICETIME"), { status: 200 }),
  });
  const r = await callApi(`item=${encodeURIComponent("쥬키니")}&date=${ymd(TODAY)}`);
  globalThis.fetch = realFetch;
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "source_unavailable");
  assert.equal(r.body.meta.unavailable, true);
  assert.equal(r.body.meta.primaryFailed, true);
  assert.equal(r.body.meta.realtimeFailed, true);
  assert.equal(r.body.meta.originFailed, true);

  const inc = front.noticeIncidentOf({ httpStatus: 503, json: r.body, today: TODAY });
  assert.equal(inc.kind, "failed");
  assert.equal(inc.sig, "failed");
  assert.equal(inc.title, "시세를 불러오지 못했어요");
});

await test("3차 키가 없으면 실시간·원천 실패 시 바로 503 + meta", async () => {
  mockFetch({
    realtime: () => serviceError(),
    origin: () => serviceError(),
    mafra: () => { throw new Error("키가 없으면 3차 경로를 부르지 않습니다"); },
  });
  const r = await callApi(`item=${encodeURIComponent("쥬키니")}&date=${ymd(TODAY)}&fallbackLatest=0`, { DATA_GO_KR_SERVICE_KEY: "testkey" });
  globalThis.fetch = realFetch;
  assert.equal(r.status, 503);
  assert.equal(r.body.meta.unavailable, true);
  assert.equal(r.body.meta.realtimeFailed, true);
  assert.equal(r.body.meta.originFailed, true);
  assert.equal(r.body.meta.partial, false);
});

await test("실시간·원천 실패 후 3차 경로도 빈 결과 — 200 빈 rows지만 meta.empty·primaryFailed로 장애 표시", async () => {
  mockFetch({
    realtime: () => serviceError(),
    origin: () => serviceError(),
    mafra: () => new Response(mafraXml([]), { status: 200 }),
  });
  const r = await callApi(`item=${encodeURIComponent("쥬키니")}&date=${ymd(TODAY)}&fallbackLatest=0`);
  globalThis.fetch = realFetch;
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.rows, []);
  assert.equal(r.body.meta.empty, true);
  assert.equal(r.body.meta.primaryFailed, true);
  assert.equal(r.body.meta.realtimeFailed, true);
  assert.equal(r.body.meta.partial, false);
  const inc = front.noticeIncidentOf({ httpStatus: 200, json: r.body, today: TODAY });
  assert.equal(inc.kind, "source");
  assert.equal(inc.title, "시세를 불러오지 못했어요");
  assert.ok(inc.lines[0].includes("불러오지 못하고 있어요"));
  assert.ok(!inc.lines.join(" ").includes("대신 마감 자료")); // 보여 줄 자료가 없는데 '보여드리고 있어요'라고 하지 않습니다
});

// ══ 2. 프론트 순수 함수 ══════════════════════════════════════════════
await test("noticeIncidentOf — 통신 오류(타임아웃·오프라인)와 5xx는 모두 failed", () => {
  const off = front.noticeIncidentOf({ httpStatus: null, networkError: true, json: null });
  assert.equal(off.kind, "failed");
  assert.ok(off.lines[0].includes("불러오지 못했습니다"));
  const stale = front.noticeIncidentOf({ httpStatus: 503, networkError: false, json: null, stale: true });
  assert.equal(stale.kind, "failed");
  assert.ok(stale.lines[0].includes("직전에 받은 값"));
  const demo = front.noticeIncidentOf({ httpStatus: 200, networkError: false, json: { demo: true, rows: [] } });
  assert.equal(demo, null);
  const okEmpty = front.noticeIncidentOf({
    httpStatus: 200, networkError: false,
    json: { requestedDate: "2026-12-18", resolvedDate: "2026-12-18", source: "realtime", isFallbackDate: false, meta: { requestedDate: "2026-12-18", resolvedDate: "2026-12-18", source: "realtime", dateFallback: false, realtimeFailed: false, originFailed: false, partial: false } },
  });
  assert.equal(okEmpty, null);
});

await test("noticeIncidentOf — 예전 응답(meta 없음)도 기존 필드로 판별", () => {
  const oldDegraded = { requestedDate: TODAY, resolvedDate: TODAY, source: "origin", degraded: true, isFallbackDate: false, total: 5, rows: [{}] };
  const a = front.noticeIncidentOf({ httpStatus: 200, json: oldDegraded, today: TODAY });
  assert.equal(a.kind, "source");
  assert.ok(a.lines[0].includes("마감 후 확정된 자료"));

  const oldFallback = { requestedDate: TODAY, resolvedDate: YESTERDAY, source: "realtime", degraded: false, isFallbackDate: true, total: 5, rows: [{}] };
  const b = front.noticeIncidentOf({ httpStatus: 200, json: oldFallback, today: TODAY });
  assert.equal(b.kind, "date");

  const oldPartial = {
    requestedDate: YESTERDAY, resolvedDate: YESTERDAY, source: "mafra", degraded: false, isFallbackDate: false, total: 152, rows: [{}],
    checkedDates: [{ date: YESTERDAY, source: "mafra", rows: 152, markets: { tried: 32, ok: 8, failed: 2, skipped: 22 } }],
  };
  const c = front.noticeIncidentOf({ httpStatus: 200, json: oldPartial, today: TODAY });
  assert.equal(c.kind, "partial");
  assert.ok(c.lines[0].includes("일부 시장"));
});

await test("noticeIncidentOf — meta가 있으면 예전 degraded/source보다 meta를 믿는다", () => {
  // 과거 날짜 3차 경로(정상 0건 확인)는 degraded가 켜지지 않고, meta도 장애 아님
  const normalPast = {
    requestedDate: YESTERDAY, resolvedDate: YESTERDAY, source: "mafra", degraded: false, isFallbackDate: false,
    meta: { requestedDate: YESTERDAY, resolvedDate: YESTERDAY, source: "mafra", dateFallback: false, realtimeFailed: false, originFailed: false, primaryFailed: false, partial: false },
  };
  assert.equal(front.noticeIncidentOf({ httpStatus: 200, json: normalPast, today: TODAY }), null);
  // 날짜 폴백 + 실패인데 예전 degraded는 false인 실제 사례(2026-12-19 아침)
  const realCase = {
    source: "mafra", degraded: false, date: YESTERDAY, resolvedDate: YESTERDAY, requestedDate: TODAY, isFallbackDate: true, total: 10, rows: [{}],
    meta: { requestedDate: TODAY, resolvedDate: YESTERDAY, source: "mafra", dateFallback: true, realtimeFailed: true, originFailed: true, primaryFailed: true, partial: true, markets: { tried: 32, ok: 8, failed: 2, skipped: 22 } },
  };
  const inc = front.noticeIncidentOf({ httpStatus: 200, json: realCase, today: TODAY });
  assert.equal(inc.kind, "source");
  assert.equal(inc.sig, `source:${YESTERDAY}`);
  assert.ok(inc.lines[1].includes("일부 시장"));
});

await test("noticeIncidentOf — 장애로 행이 하나도 없을 때(empty)는 '불러오지 못했어요' 문구", () => {
  const emptyFail = {
    requestedDate: TODAY, resolvedDate: TODAY, source: "realtime", degraded: true, isFallbackDate: false, total: 0, rows: [],
    meta: { requestedDate: TODAY, resolvedDate: TODAY, source: "realtime", dateFallback: false, realtimeFailed: true, originFailed: true, primaryFailed: true, partial: false, markets: null, empty: true },
  };
  const inc = front.noticeIncidentOf({ httpStatus: 200, json: emptyFail, today: TODAY });
  assert.equal(inc.kind, "source");
  assert.equal(inc.title, "시세를 불러오지 못했어요");
  assert.ok(inc.lines[0].includes("실시간 시세 서버에 장애"));
  assert.ok(inc.lines[0].includes("불러오지 못하고 있어요"));

  const emptyPartial = {
    requestedDate: YESTERDAY, resolvedDate: YESTERDAY, source: "mafra", isFallbackDate: false, total: 0, rows: [],
    meta: { requestedDate: YESTERDAY, resolvedDate: YESTERDAY, source: "mafra", dateFallback: false, realtimeFailed: false, originFailed: false, primaryFailed: false, partial: true, markets: { tried: 32, ok: 1, failed: 3, skipped: 28 }, empty: true },
  };
  const p = front.noticeIncidentOf({ httpStatus: 200, json: emptyPartial, today: TODAY });
  assert.equal(p.kind, "partial");
  assert.equal(p.title, "시세를 불러오지 못했어요");
  assert.ok(p.lines[0].includes("불러오지 못했어요"));
});

await test("noticeSuppressed — 세션(seen)과 하루(mute) 중복 방지", () => {
  assert.equal(front.noticeSuppressed("source:2026-12-18", ["source:2026-12-18"], null, TODAY), true);
  assert.equal(front.noticeSuppressed("source:2026-12-18", ["date:2026-12-18"], null, TODAY), false);
  assert.equal(front.noticeSuppressed("source:2026-12-18", [], { date: TODAY, sigs: ["source:2026-12-18"] }, TODAY), true);
  assert.equal(front.noticeSuppressed("source:2026-12-18", [], { date: YESTERDAY, sigs: ["source:2026-12-18"] }, TODAY), false); // 다른 날은 다시 띄웁니다
  assert.equal(front.noticeSuppressed("failed", [], { date: TODAY, sigs: ["source:2026-12-18"] }, TODAY), false); // 다른 장애는 띄웁니다
  assert.equal(front.noticeSuppressed("failed", null, null, TODAY), false);
});

await test("noticeWithSeen·noticeWithMute — 중복 없이 쌓고 최근 30개만 남긴다", () => {
  assert.deepEqual(front.noticeWithSeen([], "date:2026-12-18"), ["date:2026-12-18"]);
  assert.deepEqual(front.noticeWithSeen(["date:2026-12-18", "failed"], "failed"), ["date:2026-12-18", "failed"]);
  let seen = [];
  for (let i = 0; i < 40; i += 1) seen = front.noticeWithSeen(seen, `sig${i}`);
  assert.equal(seen.length, 30);
  assert.equal(seen[0], "sig10");
  assert.equal(seen[29], "sig39");

  const muted = front.noticeWithMute(null, "source:2026-12-18", TODAY);
  assert.deepEqual(muted, { date: TODAY, sigs: ["source:2026-12-18"] });
  // 다른 날이면 그날 것만 남기고 새로 시작
  assert.deepEqual(front.noticeWithMute(muted, "failed", shiftIso(TODAY, 1)), { date: shiftIso(TODAY, 1), sigs: ["failed"] });
  // 같은 날 같은 sig는 한 번만
  assert.deepEqual(front.noticeWithMute(muted, "source:2026-12-18", TODAY).sigs, ["source:2026-12-18"]);
});

await test("noticeDateText — 날짜 표기와 잘못된 값", () => {
  assert.equal(front.noticeDateText("2026-12-19"), "12월 19일");
  assert.equal(front.noticeDateText("2026-01-05T00:00:00Z"), "1월 5일");
  assert.equal(front.noticeDateText(""), "");
  assert.equal(front.noticeDateText(null), "");
  assert.equal(front.noticeDateText("abc"), "");
});

console.log(`\n${pass}개 테스트 통과`);
