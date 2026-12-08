// Public read-only adapter for the fee shown in the Global Selling category selector.
const webOrigin = "https://shendong602-dev.github.io";
const publicSites = new Set(["MLM", "MLB", "MLC", "MCO", "MLA"]);
const headers = {
  "access-control-allow-origin": webOrigin,
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "authorization, apikey",
  "content-type": "application/json; charset=utf-8",
  "vary": "Origin",
};
type Quote = { rate: number | null; source: string };
const cache = new Map<string, { until: number; quote: Quote }>();
const reply = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers });

Deno.serve(async req => {
  if (req.headers.get("origin") !== webOrigin) return reply({ error: "origin" }, 403);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "GET") return reply({ error: "method" }, 405);
  const args = new URL(req.url).searchParams;
  const site = args.get("site") ?? "", id = args.get("id") ?? "";
  const domain = args.get("domain") ?? "", plan = args.get("plan") ?? "";
  if (!publicSites.has(site) || !/^CBT\d{2,9}$/.test(id) ||
      !/^CBT-[A-Z0-9_]{1,100}$/.test(domain) ||
      !["classic", "premium"].includes(plan) || (site === "MLA" && plan === "premium")) {
    return reply({ error: "parameters" }, 400);
  }
  const key = [site,id,domain,plan].join("|");
  const entry = cache.get(key);
  if (entry && entry.until > Date.now()) return reply(entry.quote);
  const source = "https://global-selling.mercadolibre.com/landing/selling-fee";
  const url = "https://global-selling.mercadolibre.com/landing/api/categories/price/" + id + "/" + domain + "?sites=" + site;
  let rate: number | null = null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "error", headers: { Accept: "application/json" } });
    if (res.ok && (res.headers.get("content-type") ?? "").includes("json")) {
      const records = await res.json();
      const value = Array.isArray(records) ? records.find(r => r.site_id === site)?.[plan] : null;
      const raw = value?.sale_fee_amount ?? value?.sale_fee_details?.percentage_fee;
      const parsed = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
      if (value && !value.error && parsed > 0 && parsed < 100) rate = parsed;
    }
  } catch { /* Unavailable quotes are explicit so callers can request an account rate. */ }
  const quote = { rate, source };
  if (cache.size >= 1200) cache.delete(cache.keys().next().value!);
  cache.set(key, { until: Date.now() + (rate === null ? 300000 : 21600000), quote });
  return reply(quote);
});
