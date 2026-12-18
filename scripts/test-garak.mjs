// 가락시장 등급별 시세(/api/garak) 단위 테스트 (2026-12-18)
// ------------------------------------------------------------------
// 1) functions/api/garak.js의 순수 함수 — 값 파싱(쉼표·음수·소수), 거래단위 다듬기,
//    품목 표기 변형(주키니→쥬키니 등), 원천 응답 풀기, 날짜 계산, 캐시 유효시간
// 2) index.html 안 // [GARAK-PURE:START] … END 사이의 순수 함수 — 등급 묶음·정렬, 전일대비 표기
// 3) onRequest — fetch를 가짜로 바꿔 호출 URL·빈 결과·오류·인증값 누락을 검증(외부 호출 없음)
//   사용: node scripts/test-garak.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const garak = await import(join(root, "functions/api/garak.js"));

const html = readFileSync(join(root, "index.html"), "utf8");
const m = html.match(/\/\/ \[GARAK-PURE:START\]([\s\S]*?)\/\/ \[GARAK-PURE:END\]/);
assert.ok(m, "index.html에서 [GARAK-PURE] 블록을 찾지 못했습니다");
const front = new Function(
  `${m[1]}; return { GARAK_GRADE_ORDER, garakGradeIndex, garakMatchRank, garakGroupsOf, garakDeltaOf, garakDeltaText };`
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

// ── 값 파싱 ──────────────────────────────────────────────────────────
await test("parsePrice — 쉼표·앞뒤 공백·음수·소수 보존", () => {
  assert.equal(garak.parsePrice("   39,000"), 39000);
  assert.equal(garak.parsePrice("      32,000"), 32000);
  assert.equal(garak.parsePrice("      -6,125"), -6125);
  assert.equal(garak.parsePrice("95.0"), 95);
  assert.equal(garak.parsePrice("  0"), 0);
  assert.equal(garak.parsePrice(""), null);
  assert.equal(garak.parsePrice("   "), null);
  assert.equal(garak.parsePrice("-"), null);
  assert.equal(garak.parsePrice(null), null);
  assert.equal(garak.parsePrice(undefined), null);
});

await test("cleanUnit — '10 kg상자' → '10kg 상자', '8 Kg그물망' → '8kg 그물망', '50 개' → '50개'", () => {
  assert.equal(garak.cleanUnit("10 kg상자"), "10kg 상자");
  assert.equal(garak.cleanUnit("2 kg상자"), "2kg 상자");
  assert.equal(garak.cleanUnit("1 kg상자"), "1kg 상자");
  assert.equal(garak.cleanUnit("8 Kg그물망"), "8kg 그물망");
  assert.equal(garak.cleanUnit("10 Kg그물망"), "10kg 그물망");
  assert.equal(garak.cleanUnit("50 개"), "50개");
  assert.equal(garak.cleanUnit("  "), "");
  assert.equal(garak.cleanUnit("특상자"), "특상자");
});

// ── 품목 표기 변형 ────────────────────────────────────────────────────
await test("garakQueriesOf — 원천 표기를 먼저, 사용자가 적은 표기를 그다음", () => {
  assert.deepEqual(garak.garakQueriesOf("주키니"), ["쥬키니", "주키니"]);
  assert.deepEqual(garak.garakQueriesOf("쥬키니"), ["쥬키니"]);
  assert.deepEqual(garak.garakQueriesOf("주키니호박"), ["쥬키니", "주키니호박", "쥬키니호박"]);
  assert.deepEqual(garak.garakQueriesOf("메론"), ["멜론", "메론"]);
  assert.deepEqual(garak.garakQueriesOf("알배추"), ["알배기", "알배추"]);
  assert.deepEqual(garak.garakQueriesOf("콜리플라워"), ["칼리플라워", "콜리플라워"]);
  // '샤인머스캣'은 '머스캣' 묶음에도 걸려 '마스캇' 후보가 하나 더 붙지만, 맨 앞 '샤인'에서 바로 나온다.
  assert.deepEqual(garak.garakQueriesOf("샤인머스캣"), ["샤인", "샤인머스캣", "마스캇"]);
  assert.deepEqual(garak.garakQueriesOf("머스캣"), ["마스캇", "머스캣"]);
  assert.deepEqual(garak.garakQueriesOf("딸기 설향"), ["딸기 설향", "딸기설향"]);
  assert.deepEqual(garak.garakQueriesOf("쥬키니 호박"), ["쥬키니", "쥬키니 호박", "쥬키니호박"]);
  assert.deepEqual(garak.garakQueriesOf("배추"), ["배추"]);
  assert.deepEqual(garak.garakQueriesOf(""), []);
  assert.deepEqual(garak.garakQueriesOf("   "), []);
});

await test("ITEM_VARIANTS — auction.js와 garak.js의 표가 같다", () => {
  const a = readFileSync(join(root, "functions/api/auction.js"), "utf8").match(/const ITEM_VARIANTS = (\[[\s\S]*?\]);/);
  const g = readFileSync(join(root, "functions/api/garak.js"), "utf8").match(/const ITEM_VARIANTS = (\[[\s\S]*?\]);/);
  assert.ok(a && g, "ITEM_VARIANTS 배열을 찾지 못했습니다");
  // 원본 배열에는 끝 쉼표가 있을 수 있어 자바스크립트 식으로 읽는다.
  const parseList = (src) => new Function(`return ${src.replace(/,(\s*\])/g, "$1")};`)();
  assert.deepEqual(parseList(g[1]), parseList(a[1]));
});

// ── 원천 응답 풀기 ────────────────────────────────────────────────────
await test("parseGarakBody — resultData 배열을 꺼낸다", () => {
  const out = garak.parseGarakBody('{"resultData":[{"PUM_NM":"쥬키니호박","G_NAME":"특"}]}');
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].PUM_NM, "쥬키니호박");
  assert.equal(out.empty, false);
});

await test("parseGarakBody — HTML에 싸인 LIST_COUNT 0은 빈 결과(오류 아님)", () => {
  const body = "<html lang='ko'>\n<title>Data JSON Type</title>\n<body>\n{ LIST_COUNT: 0, ApiErrorMsg:데이터가 없습니다.}\n</html>\n</body>\n";
  const out = garak.parseGarakBody(body);
  assert.deepEqual(out.rows, []);
  assert.equal(out.empty, true);
  assert.ok(!out.invalid);
});

await test("parseGarakBody — 인증 오류 XML 등 JSON이 아닌 본문은 invalid", () => {
  const out = garak.parseGarakBody('<?xml version="1.0" encoding="UTF-8"?><response><success>false</success><message>잘못된 요청입니다.</message></response>');
  assert.deepEqual(out.rows, []);
  assert.equal(out.invalid, true);
  assert.equal(garak.parseGarakBody("").empty, true);
});

await test("normalizeGarakRows — 필드를 숫자로 바꾸고 빈 품목명·평균가 없는 행은 뺀다", () => {
  const rows = garak.normalizeGarakRows([
    {
      PUM_NM: "쥬키니호박", G_NAME: "특", U_NAME: "10 kg상자",
      MI_P: "     71,000", MA_P: "     73,000", AV_P: "     72,032", FLUC: "      1,896",
      D_MARK_P: "70,136", D_MARK_R: "102.7", J_SAME_P: " 65,915", J_SAME_R: "109.3",
      J_SAME_MARK_P: " 24,473", J_SAME_MARK_R: "294.3", ROWNO: 1,
    },
    { PUM_NM: "쥬키니호박", G_NAME: "상", U_NAME: "10 kg상자", AV_P: "", MI_P: "", MA_P: "", FLUC: "" },
    { PUM_NM: "", G_NAME: "특", U_NAME: "10 kg상자", AV_P: "1,000" },
  ]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    name: "쥬키니호박", grade: "특", unit: "10kg 상자",
    avg: 72032, min: 71000, max: 73000,
    fluc: 1896, prevAvg: 70136, prevRate: 102.7,
    weekAvg: 65915, weekRate: 109.3, yearAvg: 24473, yearRate: 294.3, rowno: 1,
  });
});

await test("normalizeGarakRows — 최저·최고가가 비면 평균가로 대신한다", () => {
  const rows = garak.normalizeGarakRows([{ PUM_NM: "딸기", G_NAME: "상", U_NAME: "2 kg상자", AV_P: "33,280", MI_P: "", MA_P: "   " }]);
  assert.equal(rows[0].min, 33280);
  assert.equal(rows[0].max, 33280);
});

// ── 날짜 · 캐시 ───────────────────────────────────────────────────────
await test("prevYmd — 전일(일요일이면 토요일로), 7일 전", () => {
  assert.equal(garak.prevYmd("20261218", 1), "20261217"); // 금 → 목
  assert.equal(garak.prevYmd("20261214", 1), "20261212"); // 월 → 일요일 건너뛰고 토요일
  assert.equal(garak.prevYmd("20261218", 7), "20261211");
});

await test("toYmd · isoOfYmd — '2026-12-18'·'20261218' 모두 YYYYMMDD로", () => {
  assert.equal(garak.toYmd("20261218"), "20261218");
  assert.equal(garak.toYmd("2026-12-18"), "20261218");
  assert.equal(garak.isoOfYmd("20261218"), "2026-12-18");
});

await test("cacheTtlFor — 오늘 자료 120초·오늘 빈 결과 30초·지난 날짜 600초", () => {
  const today = garak.kstTodayYmd();
  assert.equal(garak.cacheTtlFor(today, true), 120);
  assert.equal(garak.cacheTtlFor(today, false), 30);
  assert.equal(garak.cacheTtlFor("20240101", true), 600);
  assert.equal(garak.cacheTtlFor("20240101", false), 600);
});

// ── 프론트 순수 함수 ──────────────────────────────────────────────────
await test("garakGroupsOf — 품목명·규격별로 묶고 등급은 특·상·보통·하 순으로", () => {
  const rows = [
    { name: "딸기", unit: "2kg 상자", grade: "하", avg: 21993 },
    { name: "딸기", unit: "2kg 상자", grade: "특", avg: 47329 },
    { name: "딸기 금실", unit: "1kg 상자", grade: "특", avg: 40000 },
    { name: "딸기 설향", unit: "1kg 상자", grade: "보통", avg: 18919 },
    { name: "딸기 설향", unit: "1kg 상자", grade: "특", avg: 22045 },
    { name: "딸기 설향", unit: "2kg 상자", grade: "상", avg: 37120 },
  ];
  const groups = front.garakGroupsOf(rows, "딸기");
  // 똑같은 이름('딸기') → 검색어로 시작('딸기 금실'·'딸기 설향', 원천 순서대로)
  assert.deepEqual(groups.map((g) => `${g.name}|${g.unit}`), [
    "딸기|2kg 상자",
    "딸기 금실|1kg 상자",
    "딸기 설향|1kg 상자",
    "딸기 설향|2kg 상자",
  ]);
  assert.deepEqual(groups[0].rows.map((r) => r.grade), ["특", "하"]);
  assert.deepEqual(groups[2].rows.map((r) => r.grade), ["특", "보통"]);
});

await test("garakGroupsOf — 포함만 되는 품목명은 뒤로, 빈 입력은 빈 배열", () => {
  const rows = [
    { name: "양배추", unit: "8kg 그물망", grade: "상", avg: 1 },
    { name: "배추", unit: "10kg 그물망", grade: "상", avg: 2 },
    { name: "알배기배추", unit: "8kg 상자", grade: "상", avg: 3 },
  ];
  const groups = front.garakGroupsOf(rows, "배추");
  // 똑같은 '배추'가 먼저, 나머지는 '포함'끼리라 원천 순서(양배추 → 알배기배추)를 지킨다.
  assert.deepEqual(groups.map((g) => g.name), ["배추", "양배추", "알배기배추"]);
  assert.deepEqual(front.garakGroupsOf([], "배추"), []);
  assert.deepEqual(front.garakGroupsOf(null, "배추"), []);
});

await test("garakDeltaOf · garakDeltaText — 상승·하락·변동 없음·값 없음", () => {
  const up = front.garakDeltaOf({ fluc: 1896, prevAvg: 70136 });
  assert.equal(up.dir, 1);
  assert.ok(Math.abs(up.rate - 2.703) < 0.01);
  assert.equal(front.garakDeltaText({ fluc: 1896, prevAvg: 70136 }), "▲ +1,896원 (+2.7%)");

  const down = front.garakDeltaOf({ fluc: -6125, prevAvg: 41898 });
  assert.equal(down.dir, -1);
  assert.equal(front.garakDeltaText({ fluc: -6125, prevAvg: 41898 }), "▼ -6,125원 (-14.6%)");

  assert.equal(front.garakDeltaOf({ fluc: 0, prevAvg: 100 }).dir, 0);
  assert.equal(front.garakDeltaText({ fluc: 0, prevAvg: 100 }), "변동 없음");
  assert.equal(front.garakDeltaOf({ fluc: null, prevAvg: 100 }).dir, null);
  assert.equal(front.garakDeltaText({ fluc: null, prevAvg: 100 }), "–");
  // 전일 평균가가 없으면 비율 없이 금액만
  assert.equal(front.garakDeltaText({ fluc: 500, prevAvg: null }), "▲ +500원");
});

await test("garakGradeIndex — 특<상<보통<중<하, 모르는 등급은 맨 뒤", () => {
  assert.deepEqual(["하", "특", "보통", "상", "중", "기타"].sort((a, b) => front.garakGradeIndex(a) - front.garakGradeIndex(b)), ["특", "상", "보통", "중", "하", "기타"]);
});

// ── onRequest (fetch 가짜로 바꿔 검증) ────────────────────────────────
const realFetch = globalThis.fetch;
function mockFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    return handler(String(url), init);
  };
  return calls;
}
function jsonRes(body, status) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: status || 200, headers: { "Content-Type": "application/json" } });
}
const ENV = { GARAK_API_PASSWD: "testpass1234", GARAK_API_ID: "16335" };

async function callApi(qs, env) {
  const req = new Request(`https://example.test/api/garak?${qs}`);
  const res = await garak.onRequest({ request: req, env: env || ENV, waitUntil: () => {} });
  return { status: res.status, body: await res.json(), cache: res.headers.get("X-Cache") };
}

await test("onRequest — 인증값이 없으면 원천을 부르지 않고 조용히 빈 결과", async () => {
  let called = 0;
  globalThis.fetch = async () => { called += 1; return jsonRes({ resultData: [] }); };
  const r = await callApi("item=쥬키니&date=20261218", {});
  globalThis.fetch = realFetch;
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.rows, []);
  assert.equal(r.body.noKey, true);
  assert.equal(called, 0);
});

await test("onRequest — 쥬키니 조회: UTF-8로 인코딩한 s_pummok과 규격 파라미터, 응답 정리", async () => {
  const calls = mockFetch(() => jsonRes({ resultData: [{ PUM_NM: "쥬키니호박", G_NAME: "특", U_NAME: "10 kg상자", MI_P: "71,000", MA_P: "73,000", AV_P: "72,032", FLUC: "1,896", D_MARK_P: "70,136", D_MARK_R: "102.7" }] }));
  const r = await callApi("item=쥬키니&date=20261218");
  globalThis.fetch = realFetch;
  assert.equal(r.status, 200);
  assert.equal(r.body.rows.length, 1);
  assert.equal(r.body.rows[0].avg, 72032);
  assert.equal(r.body.query, "쥬키니");
  assert.equal(calls.length, 1);
  const u = new URL(calls[0]);
  assert.equal(u.origin + u.pathname, "https://www.garak.co.kr/homepage/publicdata/dataJsonOpen.do");
  assert.equal(u.searchParams.get("id"), "16335");
  assert.equal(u.searchParams.get("dataid"), "data36");
  assert.equal(u.searchParams.get("portal.templet"), "false");
  assert.equal(u.searchParams.get("s_date"), "20261218");
  assert.equal(u.searchParams.get("s_date_p"), "20261217");
  assert.equal(u.searchParams.get("p_pos_gubun"), "1");
  assert.equal(u.searchParams.get("s_pum_nm"), "2");
  assert.equal(u.searchParams.get("s_pummok"), "쥬키니");
  // URL에 한글이 UTF-8 퍼센트 인코딩으로 들어갔는지(2026-12-18 실측: UTF-8만 응답)
  assert.ok(calls[0].includes("s_pummok=%EC%A5%AC%ED%82%A4%EB%8B%88"));
  // 응답에 인증번호가 실려 나가지 않는다
  assert.ok(!JSON.stringify(r.body).includes("testpass1234"));
});

await test("onRequest — '주키니'는 원천 표기 '쥬키니'로 먼저 부른다", async () => {
  const calls = mockFetch((url) => {
    const q = new URL(url).searchParams.get("s_pummok");
    return q === "쥬키니"
      ? jsonRes({ resultData: [{ PUM_NM: "쥬키니호박", G_NAME: "특", U_NAME: "10 kg상자", AV_P: "72,032" }] })
      : jsonRes("<html>{ LIST_COUNT: 0, ApiErrorMsg:데이터가 없습니다.}</html>");
  });
  const r = await callApi("item=주키니&date=20261218");
  globalThis.fetch = realFetch;
  assert.equal(r.body.rows.length, 1);
  assert.equal(r.body.query, "쥬키니");
  assert.equal(new URL(calls[0]).searchParams.get("s_pummok"), "쥬키니");
});

await test("onRequest — 첫 표기가 비면 다음 후보 표기로 다시 시도(메론 → 멜론 → 메론)", async () => {
  const calls = mockFetch((url) => {
    const q = new URL(url).searchParams.get("s_pummok");
    return q === "멜론"
      ? jsonRes("<html>{ LIST_COUNT: 0, ApiErrorMsg:데이터가 없습니다.}</html>")
      : jsonRes({ resultData: [{ PUM_NM: "멜론 머스크", G_NAME: "특", U_NAME: "8 kg상자", AV_P: "30,000" }] });
  });
  const r = await callApi("item=메론&date=20261218");
  globalThis.fetch = realFetch;
  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[0]).searchParams.get("s_pummok"), "멜론");
  assert.equal(new URL(calls[1]).searchParams.get("s_pummok"), "메론");
  assert.equal(r.body.rows.length, 1);
  assert.equal(r.body.query, "메론");
});

await test("onRequest — 휴장일·미지원 품목은 200 + 빈 rows(오류 아님)", async () => {
  mockFetch(() => jsonRes("<html>{ LIST_COUNT: 0, ApiErrorMsg:데이터가 없습니다.}</html>"));
  const r = await callApi("item=쥬키니&date=20261213");
  globalThis.fetch = realFetch;
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.rows, []);
  assert.equal(r.body.date, "2026-12-13");
});

await test("onRequest — 원천 HTTP 500(인증 오류 등)은 503 source_unavailable", async () => {
  mockFetch(() => new Response("error", { status: 500 }));
  const r = await callApi("item=쥬키니&date=20261218");
  globalThis.fetch = realFetch;
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "source_unavailable");
  assert.deepEqual(r.body.rows, []);
});

await test("onRequest — 결과가 한 쪽을 꽉 채우면 다음 쪽(pageidx=2)도 이어 받는다", async () => {
  const page1 = Array.from({ length: 500 }, (_, i) => ({ PUM_NM: "사과", G_NAME: "특", U_NAME: "10 kg상자", AV_P: String(10000 + i), ROWNO: i + 1 }));
  const page2 = [{ PUM_NM: "사과", G_NAME: "상", U_NAME: "10 kg상자", AV_P: "9000", ROWNO: 501 }];
  const calls = mockFetch((url) => jsonRes({ resultData: new URL(url).searchParams.get("pageidx") === "1" ? page1 : page2 }));
  const r = await callApi("item=사과&date=20261218");
  globalThis.fetch = realFetch;
  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[1]).searchParams.get("pageidx"), "2");
  assert.equal(r.body.rows.length, 501);
});

console.log(`\n${pass}개 테스트 통과`);
