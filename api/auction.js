// Serverless proxy for Korean wholesale agricultural auction prices
// Works on Vercel (/api/auction) or Cloudflare Pages Functions / Node.js
// Requires env.MAFRA_API_KEY (from data.mafra.go.kr / data.go.kr 15140549)

export default async function handler(req, res) {
  const url = new URL(req.url, "http://localhost");
  const date = url.searchParams.get("date") || new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const market = url.searchParams.get("market") || "110001";
  const item = (url.searchParams.get("item") || "").trim();
  const origin = (url.searchParams.get("origin") || "").trim();

  const apiKey = process.env.MAFRA_API_KEY;
  if (!apiKey) {
    return res.status(200).json({ demo: true, rows: [] });
  }

  const endpoint = `http://211.237.50.150:7080/openapi/${encodeURIComponent(apiKey)}/json/Grid_20240625000000000654_1/1/500?SALEDATE=${encodeURIComponent(date)}&WHSALCD=${encodeURIComponent(market)}`;

  try {
    const upstream = await fetch(endpoint);
    const data = await upstream.json();
    const rawRows = data?.Grid_20240625000000000654_1?.row || [];
    const rows = rawRows
      .filter((r) => (!item || (r.SMALLNAME || "").includes(item) || (r.MIDNAME || "").includes(item)))
      .filter((r) => (!origin || (r.SANNAME || "").includes(origin)))
      .map((r) => ({
        sbidtime: r.SBIDTIME || "",
        whsalcd: r.WHSALCD || "",
        whsalname: r.WHSALNAME || "",
        cmpname: r.CMPNAME || "",
        smallname: r.SMALLNAME || r.MIDNAME || "",
        sanname: r.SANNAME || "",
        std: r.STD || "",
        qty: Number(r.QTY || 0),
        cost: Number(r.COST || 0),
      }));

    return res.status(200).json({ demo: false, rows });
  } catch (err) {
    return res.status(502).json({ error: "upstream_failed", detail: String(err) });
  }
}
