// 품목 검색(표기 변형) 점검용 로컬 테스트 (2026-12-15)
// ------------------------------------------------------------------
// 배포 전에 functions/api/auction.js·history.js를 실제로 불러(원천 API는 실서버)
// 여러 표기로 검색해 보고, 건수·매칭 조건·실제 품목명을 표로 찍습니다.
//   사용: node scripts/test-item-search.mjs [날짜 YYYY-MM-DD]
// .env의 DATA_GO_KR_SERVICE_KEY·MAFRA_OPENAPI_KEY를 읽어 씁니다(커밋하지 않는 파일).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

function loadEnv() {
  const out = {};
  try {
    for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m) out[m[1]] = m[2].trim();
    }
  } catch (_) {}
  return out;
}

const env = loadEnv();
const auction = await import(join(root, "functions/api/auction.js"));
const history = await import(join(root, "functions/api/history.js"));

const date = process.argv[2] || new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

async function callAuction(item, extra) {
  const qs = new URLSearchParams({ date, item, fallbackLatest: "0", ...(extra || {}) });
  const req = new Request(`https://example.test/api/auction?${qs}`);
  const res = await auction.onRequest({ request: req, env, waitUntil: () => {} });
  const json = await res.json();
  const names = [...new Set((json.rows || []).map((r) => r.smallname))].sort();
  return { rows: (json.rows || []).length, total: json.total, matched: json.matched, names, error: json.error };
}

async function callHistory(item) {
  const qs = new URLSearchParams({ date, item });
  const req = new Request(`https://example.test/api/history?${qs}`);
  const res = await history.onRequest({ request: req, env, waitUntil: () => {} });
  const json = await res.json();
  return { rows: (json.rows || []).length, unsupported: !!json.unsupported, code: json.code, error: json.error };
}

const terms = [
  "주키니", "쥬키니", "쥬키니호박", "주키니호박", "주 키니",
  "애호박", "단호박", "호박",
  "샤인머스캣", "샤인머스켓", "샤인마스캇", "머스캣", "포도",
  "메론", "멜론",
  "알배추", "알배기", "얼갈이배추", "배추",
  "콜리플라워", "칼리플라워",
  "딸기", "방울토마토", "토마토", "대파", "쪽파", "깐마늘", "케일", "로메인",
];

console.log(`날짜 ${date}`);
for (const t of terms) {
  const a = await callAuction(t);
  const h = await callHistory(t);
  console.log(
    `${t.padEnd(8)} | auction rows=${String(a.rows).padStart(5)} total=${String(a.total).padStart(6)} ` +
      `matched=${String(a.matched).padEnd(22)} names=${a.names.slice(0, 3).join(",") || "-"}` +
      ` || history rows=${String(h.rows).padStart(4)} ${h.unsupported ? "unsupported" : JSON.stringify(h.code || {})}`
  );
}
