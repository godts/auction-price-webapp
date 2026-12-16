// 가격 분석 평균·소량 판정 단위 테스트 (2026-12-16)
// ------------------------------------------------------------------
// index.html 안 // [PRICE-ANALYSIS-PURE:START] … END 사이의 순수 함수를 그대로 뽑아
// 물량 가중 평균과 소량 분리 규칙을 검증합니다. 외부 API·브라우저 없이 돕니다.
//   사용: node scripts/test-analysis-avg.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "index.html"), "utf8");
const m = html.match(/\/\/ \[PRICE-ANALYSIS-PURE:START\]([\s\S]*?)\/\/ \[PRICE-ANALYSIS-PURE:END\]/);
assert.ok(m, "index.html에서 [PRICE-ANALYSIS-PURE] 블록을 찾지 못했습니다");
const api = new Function(
  `${m[1]}; return { weightedAvgOf, markMinorGroups, minorViewOf, shareLabel, MINOR_MIN_COUNT, MINOR_MIN_SHARE, markQtyDeltas, periodQtyOf, sortPriceGroups, sortVolumeGroups, parseKgOf, historyBoxesOf };`
)();

let pass = 0;
function test(name, fn) {
  fn();
  pass += 1;
  console.log(`ok ${pass} - ${name}`);
}

test("물량 가중 평균 — 건수 단순 평균과 달라진다", () => {
  const rows = [
    { cost: 10000, qty: 10 },
    { cost: 20000, qty: 90 },
  ];
  assert.equal(api.weightedAvgOf(rows), 19000); // 단순 평균이면 15000
});

test("qty <= 0 인 건은 가중 계산에서 뺀다", () => {
  const rows = [
    { cost: 10000, qty: 0 },
    { cost: 90000, qty: -3 },
    { cost: 20000, qty: 10 },
  ];
  assert.equal(api.weightedAvgOf(rows), 20000);
});

test("qty > 0 인 건이 하나도 없으면 건수 단순 평균으로 안전 처리", () => {
  const rows = [
    { cost: 10000, qty: 0 },
    { cost: 20000, qty: -5 },
  ];
  assert.equal(api.weightedAvgOf(rows), 15000);
});

test("빈 목록은 null", () => {
  assert.equal(api.weightedAvgOf([]), null);
  assert.equal(api.weightedAvgOf(null), null);
});

test("반올림 — 소수 물량(0.5상자)도 가중에 반영", () => {
  // (30000*0.5 + 40000*1) / 1.5 = 36666.67 → 36667
  assert.equal(api.weightedAvgOf([{ cost: 30000, qty: 0.5 }, { cost: 40000, qty: 1 }]), 36667);
});

test("소량 판정 — 5건 미만은 소량", () => {
  const g = api.markMinorGroups([{ name: "A", count: 4, qty: 500 }, { name: "B", count: 5, qty: 500 }]);
  assert.equal(g[0].minor, true);
  assert.equal(g[1].minor, false);
});

test("소량 판정 — 전체 물량의 1% 미만은 소량", () => {
  const g = api.markMinorGroups([{ name: "A", count: 20, qty: 9 }, { name: "B", count: 20, qty: 991 }]);
  assert.equal(g[0].minor, true);
  assert.ok(Math.abs(g[0].share - 0.9) < 1e-9);
  assert.equal(g[1].minor, false);
  assert.equal(api.shareLabel(g[0].share), "전체의 0.9%");
});

test("물량 비중이 아주 작으면 0.0% 대신 '0.1% 미만'으로 표기", () => {
  assert.equal(api.shareLabel(0.018), "전체의 0.1% 미만");
  assert.equal(api.shareLabel(0.05), "전체의 0.1%");
  assert.equal(api.shareLabel(0), "전체의 0.0%");
});

test("물량 비중 합은 약 100% — 물량이 0인 묶음은 share 0, 물량이 전혀 없으면 null", () => {
  const g = api.markMinorGroups([
    { name: "A", count: 10, qty: 34.2 },
    { name: "B", count: 10, qty: 65.8 },
  ]);
  const sum = g.reduce((s, x) => s + x.share, 0);
  assert.ok(Math.abs(sum - 100) < 1e-9);
  const z = api.markMinorGroups([{ name: "A", count: 10, qty: 0 }, { name: "B", count: 10, qty: 0 }]);
  assert.equal(z[0].share, null);
  assert.equal(z[0].minor, false); // 물량 값이 없으면 건수 기준만 적용
  assert.equal(api.shareLabel(z[0].share), "");
});

test("소량 포함 토글 꺼짐 — 주력만 보이고 소량은 제외 수로 센다", () => {
  const groups = api.markMinorGroups([
    { name: "주력", count: 50, qty: 800 },
    { name: "소량1", count: 1, qty: 200 }, // 1건이라 소량
    { name: "소량2", count: 20, qty: 5 }, // 0.5%라 소량
  ]);
  const mv = api.minorViewOf(groups, false);
  assert.deepEqual(mv.visible.map((g) => g.name), ["주력"]);
  assert.equal(mv.excluded, 2);
  assert.equal(mv.allMinor, false);
});

test("소량 포함 토글 켜짐 — 전체를 그대로 비교·정렬", () => {
  const groups = api.markMinorGroups([
    { name: "주력", count: 50, qty: 800 },
    { name: "소량1", count: 1, qty: 20 },
  ]);
  const mv = api.minorViewOf(groups, true);
  assert.deepEqual(mv.visible.map((g) => g.name), ["주력", "소량1"]);
  assert.equal(mv.excluded, 0);
});

test("모두 소량이면 토글 꺼짐이어도 빈 화면 대신 전체를 보여 준다", () => {
  const groups = api.markMinorGroups([
    { name: "A", count: 1, qty: 3 },
    { name: "B", count: 2, qty: 2 },
  ]);
  const mv = api.minorViewOf(groups, false);
  assert.equal(mv.allMinor, true);
  assert.equal(mv.visible.length, 2);
  assert.equal(mv.excluded, 0);
});

// ── 물량 분석(2026-12-17) ──────────────────────────────────────────
test("① 물량순 정렬 — 물량 내림차순, 같으면 평균가·건수 순", () => {
  const groups = [
    { name: "적음", avg: 90000, qty: 10, count: 1 },
    { name: "많음", avg: 30000, qty: 900, count: 40 },
    { name: "비슷많음", avg: 50000, qty: 900, count: 10 },
  ];
  const out = api.sortVolumeGroups(groups);
  assert.deepEqual(out.map((g) => g.name), ["비슷많음", "많음", "적음"]);
  // 원본 배열은 건드리지 않는다
  assert.deepEqual(groups.map((g) => g.name), ["적음", "많음", "비슷많음"]);
});

test("① 가격순 정렬 — 평균가 내림차순, 같으면 건수 많은 쪽", () => {
  const groups = [
    { name: "B", avg: 30000, qty: 900, count: 5 },
    { name: "A", avg: 50000, qty: 10, count: 1 },
    { name: "C", avg: 50000, qty: 10, count: 7 },
  ];
  assert.deepEqual(api.sortPriceGroups(groups).map((g) => g.name), ["C", "A", "B"]);
});

test("① 정렬 — 값이 같으면 이름 순서로 고정(흔들리지 않게)", () => {
  const groups = [
    { name: "나", avg: 1000, qty: 5, count: 2 },
    { name: "가", avg: 1000, qty: 5, count: 2 },
  ];
  assert.deepEqual(api.sortVolumeGroups(groups).map((g) => g.name), ["가", "나"]);
  assert.deepEqual(api.sortPriceGroups(groups).map((g) => g.name), ["가", "나"]);
});

test("① 정렬 — 빈 목록·값 없음도 깨지지 않는다", () => {
  assert.deepEqual(api.sortVolumeGroups([]), []);
  assert.deepEqual(api.sortPriceGroups(null), []);
  const out = api.sortVolumeGroups([{ name: "A" }, { name: "B", qty: null, avg: null }]);
  assert.deepEqual(out.map((g) => g.name), ["A", "B"]);
});

test("③ 물량 증감 — 직전 점(거래일) 대비 %, 첫 점은 null", () => {
  const pts = api.markQtyDeltas([
    { ymd: "20261214", qty: 1000 },
    { ymd: "20261215", qty: 1200 },
    { ymd: "20261216", qty: 900 },
  ]);
  assert.equal(pts[0].qtyPrev, null);
  assert.equal(pts[0].qtyPct, null);
  assert.equal(pts[1].qtyPrev, 1000);
  assert.equal(pts[1].qtyPct, 20);
  assert.equal(pts[2].qtyPct, -25);
});

test("③ 물량 증감 — 앞 점 물량이 0이면 %를 내지 않는다(0으로 나누지 않음)", () => {
  const pts = api.markQtyDeltas([
    { ymd: "20261215", qty: 0 },
    { ymd: "20261216", qty: 500 },
  ]);
  assert.equal(pts[1].qtyPrev, 0);
  assert.equal(pts[1].qtyPct, null);
});

test("③ 물량 증감 — 한 점뿐이면 증감 없음", () => {
  const pts = api.markQtyDeltas([{ ymd: "20261216", qty: 459 }]);
  assert.equal(pts[0].qtyPct, null);
});

test("③ 기간 일평균 물량 — 물량이 있는 거래일만 센다", () => {
  const q = api.periodQtyOf([
    { qty: 1000 },
    { qty: 0 },      // 빈 날은 평균에서 제외
    { qty: 2000 },
  ]);
  assert.equal(q.days, 2);
  assert.equal(q.sum, 3000);
  assert.equal(q.avg, 1500);
});

test("③ 기간 일평균 물량 — 자료가 없으면 0", () => {
  const q = api.periodQtyOf([]);
  assert.equal(q.days, 0);
  assert.equal(q.avg, 0);
});

// ── 정산 자료 물량 단위(kg → 상자) (2026-12-17) ────────────────────────
test("규격 무게 읽기 — 10kg 상자·500g 팩·무게 없는 규격", () => {
  assert.equal(api.parseKgOf("10kg 상자"), 10);
  assert.equal(api.parseKgOf("10kg 상자(특)"), 10);
  assert.equal(api.parseKgOf("500g 팩"), 0.5);
  assert.equal(api.parseKgOf("20개 상자"), null);
  assert.equal(api.parseKgOf(""), null);
});

test("정산 물량 kg → 상자 — 10kg 상자 100kg은 10상자", () => {
  const out = api.historyBoxesOf([
    { std: "10kg 상자", qty: 100, cost: 69000, cmpname: "경인농산" },
    { std: "10kg 상자", qty: 60, cost: 43000, cmpname: "경인농산" },
  ]);
  assert.equal(out[0].qty, 10);
  assert.equal(out[1].qty, 6);
  assert.equal(out[0].qtyRaw, 100);      // 원래 kg 값도 남겨 둔다
  assert.equal(out[0].cost, 69000);      // 다른 값은 그대로
  assert.equal(out[0].cmpname, "경인농산");
});

test("정산 물량 — 무게를 못 읽은 규격은 그날 가장 많이 쓰인 무게로 어림", () => {
  const out = api.historyBoxesOf([
    { std: "10kg 상자", qty: 100 },
    { std: "10kg 상자", qty: 50 },
    { std: "20개 상자", qty: 100 },   // 무게 없음 → 10kg로 보고 10상자
  ]);
  assert.equal(out[2].qty, 10);
});

test("정산 물량 — 무게를 하나도 못 읽으면 원래 값을 그대로 둔다", () => {
  const out = api.historyBoxesOf([{ std: "20개 상자", qty: 100 }]);
  assert.equal(out[0].qty, 100);
  assert.equal(out[0].qtyRaw, undefined);
});

test("정산 물량 — 물량이 0이거나 없는 행은 건드리지 않는다", () => {
  const out = api.historyBoxesOf([{ std: "10kg 상자", qty: 0 }, { std: "10kg 상자" }]);
  assert.equal(out[0].qty, 0);
  assert.ok(!("qty" in out[1]) || out[1].qty === undefined);
  assert.deepEqual(api.historyBoxesOf([]), []);
});

test("정산 물량 — 규격이 `10kgnull`처럼 글자가 붙어 와도 무게를 읽는다", () => {
  const out = api.historyBoxesOf([{ std: "10kgnull", qty: 65938 }, { std: "8kgnull", qty: 72 }]);
  assert.equal(Math.round(out[0].qty), 6594);
  assert.equal(out[1].qty, 9);
});
