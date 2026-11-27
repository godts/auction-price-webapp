// Serverless proxy for Korean wholesale agricultural auction prices
// Works on Vercel (/api/auction) or Cloudflare Pages Functions / Node.js
// Requires env.DATA_GO_KR_SERVICE_KEY (or MAFRA_API_KEY) from data.go.kr (15141808 / 15141810)

const ITEM_CODE_MAP = [
  { keywords: ["쥬키니", "주키니"], mclsf: "02", sclsf: "02" },
  { keywords: ["애호박"], mclsf: "02", sclsf: "01" },
  { keywords: ["단호박"], mclsf: "02", sclsf: "03" },
  { keywords: ["호박"], mclsf: "02", sclsf: "" },
  { keywords: ["오이"], mclsf: "01", sclsf: "" },
  { keywords: ["딸기"], mclsf: "08", sclsf: "04" },
  { keywords: ["토마토"], mclsf: "08", sclsf: "01" },
  { keywords: ["배추"], mclsf: "10", sclsf: "01" },
  { keywords: ["무"], mclsf: "11", sclsf: "01" },
  { keywords: ["양파"], mclsf: "12", sclsf: "01" },
  { keywords: ["대파"], mclsf: "12", sclsf: "02" },
  { keywords: ["사과"], mclsf: "06", sclsf: "01" },
  { keywords: ["감귤"], mclsf: "06", sclsf: "04" },
];

function toIsoDate(raw) {
  const s = (raw || "").replace(/[^0-9]/g, "");
  if (s.length === 8) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  const now = new Date(Date.now() + 9 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

function matchItemCode(item) {
  if (!item) return null;
  for (const entry of ITEM_CODE_MAP) {
    if (entry.keywords.some((k) => item.includes(k))) {
      return entry;
    }
  }
  return null;
}

function mapRow(r) {
  const qty = Number(r.qty || 0);
  const cost = Number(r.scsbd_prc || 0);
  const unit = [r.unit_qty, r.unit_nm].filter(Boolean).join("");
  const pkg = r.pkg_nm || "";
  const grd = r.grd_nm ? ` (${r.grd_nm})` : "";
  return {
    sbidtime: r.scsbd_dt || "",
    whsalcd: r.whsl_mrkt_cd || "",
    whsalname: r.whsl_mrkt_nm || "",
    cmpname: r.corp_nm || "",
    smallname: r.gds_sclsf_nm || r.corp_gds_item_nm || r.gds_mclsf_nm || "",
    sanname: r.plor_nm || "",
    std: `${unit} ${pkg}${grd}`.trim(),
    qty,
    cost,
  };
}

export default async function handler(req, res) {
  const url = new URL(req.url, "http://localhost");
  const dateIso = toIsoDate(url.searchParams.get("date"));
  const market = (url.searchParams.get("market") || "").trim();
  const item = (url.searchParams.get("item") || "").trim();
  const origin = (url.searchParams.get("origin") || "").trim();
  const mode = (url.searchParams.get("mode") || "auto").trim();

  const apiKey = process.env.DATA_GO_KR_SERVICE_KEY || process.env.MAFRA_API_KEY;
  if (!apiKey) {
    return res.status(200).json({ demo: true, rows: [] });
  }

  const encodedKey = encodeURIComponent(decodeURIComponent(apiKey));
  const codeHint = matchItemCode(item);

  const buildParams = (useOrigin) => {
    const p = new URLSearchParams({
      returnType: "json",
      pageNo: "1",
      numOfRows: "500",
    });
    p.set("cond[trd_clcln_ymd::EQ]", dateIso);
    if (market) {
      p.set("cond[whsl_mrkt_cd::EQ]", market);
    } else if (useOrigin) {
      p.set("cond[whsl_mrkt_cd::EQ]", "110001");
    }
    if (codeHint?.mclsf) p.set("cond[gds_mclsf_cd::EQ]", codeHint.mclsf);
    if (codeHint?.sclsf) p.set("cond[gds_sclsf_cd::EQ]", codeHint.sclsf);
    return `serviceKey=${encodedKey}&${p.toString()}`;
  };

  try {
    let rawRows = [];
    let source = "realtime";

    if (mode !== "origin") {
      const rtUrl = `https://apis.data.go.kr/B552845/katRealTime2/trades2?${buildParams(false)}`;
      const rtRes = await fetch(rtUrl);
      const rtData = await rtRes.json();
      rawRows = rtData?.response?.body?.items?.item || [];
      if (!Array.isArray(rawRows)) rawRows = rawRows ? [rawRows] : [];
    }

    if (mode === "origin" || rawRows.length === 0) {
      const origUrl = `https://apis.data.go.kr/B552845/katOrigin/trades?${buildParams(true)}`;
      const origRes = await fetch(origUrl);
      const origData = await origRes.json();
      const origRows = origData?.response?.body?.items?.item || [];
      const arr = Array.isArray(origRows) ? origRows : origRows ? [origRows] : [];
      if (arr.length > 0) {
        rawRows = arr;
        source = "origin";
      }
    }

    const rows = rawRows
      .map(mapRow)
      .filter((r) => !item || r.smallname.includes(item))
      .filter((r) => !origin || r.sanname.includes(origin));

    return res.status(200).json({ demo: false, source, date: dateIso, rows });
  } catch (err) {
    return res.status(502).json({ error: "upstream_failed", detail: String(err) });
  }
}
