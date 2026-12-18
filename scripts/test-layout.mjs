// 화면 구조 회귀 테스트 (2026-12-19)
// ------------------------------------------------------------------
// index.html의 마크업·CSS·스크립트가 다음 약속을 지키는지 글자 단위로 확인합니다.
//   1) '전국 공영도매시장 실시간 시세'는 가락시장 등급별 시세와 같은 카드 틀(#statsCard) 안에 있고,
//      두 제목은 같은 녹색 세로 막대(.stats-title::before · .garak-title-row::before)를 씁니다.
//   2) 통신 실패 안내(#staleNotice)와 '다시 시도'(#retryBar)는 검색창 아래가 아니라
//      전국 시세 카드 안쪽(#statsPanel)에 있습니다.
//   3) 첫 접속 대기에서는 카드를 숨기고(마크업 class="stats-card hide"),
//      조회를 시작하면(beginLoading) 카드를 보이되 값이 없으면 안쪽만 접습니다.
//   4) 조회가 실패해도(showSourceDown) 카드·제목을 숨기지 않습니다.
//   사용: node scripts/test-layout.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "index.html"), "utf8");

let pass = 0;
function test(name, fn) {
  fn();
  pass += 1;
  console.log(`ok ${pass} - ${name}`);
}

const at = (needle) => {
  const i = html.indexOf(needle);
  assert.ok(i >= 0, `index.html에 ${needle}가 없습니다`);
  return i;
};

// ── 1) 카드 틀·제목 ────────────────────────────────────────────────
test("전국 시세는 카드(#statsCard) 안의 제목(#statsTitle)을 쓴다", () => {
  const card = at('<section class="stats-card hide" id="statsCard" aria-labelledby="statsTitle">');
  const title = at('<h2 class="stats-title" id="statsTitle">전국 공영도매시장 실시간 시세</h2>');
  const panel = at('<div class="stats-panel" id="statsPanel">');
  const stats = at('<section class="stats">');
  assert.ok(card < title && title < panel && panel < stats, "카드 안에 제목·안쪽·요약 카드가 이 순서로 있어야 합니다");
});

test("두 시세 제목이 같은 녹색 막대 규칙을 함께 쓴다", () => {
  assert.match(html, /\.stats-title::before,\s*\n\s*\.garak-title-row::before\s*\{[^}]*width:\s*4px;[^}]*height:\s*18px;/);
  const garak = at('<span class="garak-title-row"><span id="garakTitle">가락시장 등급별 시세</span></span>');
  assert.ok(garak > 0);
});

test("가락시장 카드는 기본이 접힘이다", () => {
  at('<section class="garak-card hide" id="garakCard"');
  assert.match(html, /<button type="button" class="garak-toggle" id="garakToggle" aria-expanded="false"/);
  assert.match(html, /<div class="garak-panel hide" id="garakPanel">/);
});

// ── 2) 오류 안내·다시 시도 위치 ────────────────────────────────────
test("통신 실패 안내와 '다시 시도'가 전국 시세 카드 안쪽에 있다", () => {
  const panel = at('<div class="stats-panel" id="statsPanel">');
  const stale = at('<p class="stale-note" id="staleNotice"');
  const retry = at('<div class="retry-bar" id="retryBar">');
  const cardEnd = at('</section>\n\n    <!-- 가락시장 등급별 시세');
  assert.ok(panel < stale && stale < retry && retry < cardEnd, "안내·버튼은 #statsPanel 안, 가락 카드 앞에 있어야 합니다");
  // 검색 영역(검색창·필터) 뒤, 규격 선택 바 앞 — 검색창 밑에 뜨던 예전 자리가 아님
  assert.ok(at('id="specBar"') < panel);
});

// ── 3) 상태 처리 ──────────────────────────────────────────────────
test("대기 화면은 카드를 숨기고, 조회 시작은 카드를 보이되 값이 없으면 안쪽만 접는다", () => {
  const idle = html.slice(at("function showIdleState()"), at("function showIdleState()") + 1400);
  assert.match(idle, /hideStatsCard\(\)/);
  const begin = html.slice(at("function beginLoading()"), at("function beginLoading()") + 1800);
  assert.match(begin, /showStatsCard\(\);/);
  assert.match(begin, /hideStatsPanel\(\);/);
  assert.doesNotMatch(begin, /hideStatsCard\(\)/);
});

test("조회 실패는 카드·제목을 남기고 안내·버튼을 펼친다", () => {
  const fn = html.slice(at("function showSourceDown()"), at("function showSourceDown()") + 900);
  assert.match(fn, /showStatsCard\(\);/);
  assert.match(fn, /showStatsPanel\(\);/);
  assert.match(fn, /showStaleNotice\(MSG_FAILED\);/);
  assert.match(fn, /showRetry\(\);/);
  assert.doesNotMatch(fn, /hideStatsCard/);
  // 제목 Element를 따로 숨기던 예전 코드가 되살아나지 않았는지
  assert.doesNotMatch(html, /getElementById\("statsTitle"\)/);
});

test("정상 결과는 카드·안쪽을 모두 펼친다", () => {
  const fn = html.slice(at("function render(rows, item) {"), at("function render(rows, item) {") + 700);
  assert.match(fn, /showStatsCard\(\);/);
  assert.match(fn, /showStatsPanel\(\);/);
});

test("요약 카드가 든 상태(.stats-card.open)에서만 머리글 아래 선을 긋는다", () => {
  assert.match(html, /\.stats-card\.open \.stats-head \{ border-bottom: 1px solid var\(--border\); \}/);
});

console.log(`\n${pass}개 테스트 통과`);
