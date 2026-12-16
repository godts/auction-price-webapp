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
  `${m[1]}; return { weightedAvgOf, markMinorGroups, minorViewOf, shareLabel, MINOR_MIN_COUNT, MINOR_MIN_SHARE };`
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
