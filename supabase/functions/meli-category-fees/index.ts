// Official Mercado Libre 5-country category commission adapter using OAuth client_credentials.
// Reads MELI_CLIENT_ID and MELI_CLIENT_SECRET strictly from Supabase Edge Function secrets.
// Only queries public domain discovery and /sites/{site}/listing_prices (never reads seller items).
const webOrigin = "https://shendong602-dev.github.io";
const publicSites = new Set(["MLM", "MLB", "MLC", "MCO", "MLA"]);
const probePrices: Record<string, number> = {
  MLM: 500,
  MLB: 100,
  MLC: 20000,
  MCO: 100000,
  MLA: 50000,
};
const headers = {
  "access-control-allow-origin": webOrigin,
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "authorization, apikey",
  "content-type": "application/json; charset=utf-8",
  "vary": "Origin",
};

type Quote = {
  rate: number | null;
  source: string;
  category_id?: string | null;
  domain_id?: string | null;
  error?: string;
};

const cache = new Map<string, { until: number; quote: Quote }>();
let tokenCache: { token: string; until: number } | null = null;

const reply = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers });

async function getAccessToken(): Promise<string | null> {
  if (tokenCache && tokenCache.until > Date.now()) return tokenCache.token;
  const clientId = Deno.env.get("MELI_CLIENT_ID")?.trim();
  const clientSecret = Deno.env.get("MELI_CLIENT_SECRET")?.trim();
  if (!clientId || !clientSecret) return null;

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
  });
  const res = await fetch("https://api.mercadolibre.com/oauth/token", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body,
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return null;
  const data = await res.json();
  const token = typeof data?.access_token === "string" ? data.access_token : null;
  const expiresIn = Number.isFinite(data?.expires_in) ? Number(data.expires_in) : 3600;
  if (!token) return null;
  tokenCache = {
    token,
    until: Date.now() + Math.max(60, expiresIn - 300) * 1000,
  };
  return token;
}

async function resolveLocalCategory(
  site: string,
  cbtDomain: string,
  token: string,
): Promise<{ categoryId: string; domainId: string } | null> {
  const suffix = cbtDomain.replace(/^CBT-/i, "").toUpperCase();
  const query = suffix.replace(/_/g, " ").toLowerCase();
  const url =
    `https://api.mercadolibre.com/sites/${site}/domain_discovery/search?q=${encodeURIComponent(query)}&limit=5`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return null;
  const arr = await res.json();
  if (!Array.isArray(arr) || !arr.length) return null;
  const targetDomain = `${site}-${suffix}`;
  const exact = arr.find((x) => x?.domain_id === targetDomain) ?? arr[0];
  if (!exact?.category_id) return null;
  return { categoryId: String(exact.category_id), domainId: String(exact.domain_id ?? targetDomain) };
}

Deno.serve(async (req) => {
  if (req.headers.get("origin") !== webOrigin) return reply({ error: "origin" }, 403);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "GET") return reply({ error: "method" }, 405);

  const args = new URL(req.url).searchParams;
  const site = args.get("site") ?? "";
  const id = args.get("id") ?? "";
  const domain = args.get("domain") ?? "";
  const plan = args.get("plan") ?? "";

  if (
    !publicSites.has(site) ||
    !/^CBT\d{2,9}$/.test(id) ||
    !/^CBT-[A-Z0-9_]{1,100}$/.test(domain) ||
    !["classic", "premium"].includes(plan) ||
    (site === "MLA" && plan === "premium")
  ) {
    return reply({ error: "parameters" }, 400);
  }

  const key = [site, id, domain, plan].join("|");
  const entry = cache.get(key);
  if (entry && entry.until > Date.now()) return reply(entry.quote);

  const source = `https://api.mercadolibre.com/sites/${site}/listing_prices`;
  let quote: Quote = { rate: null, source };

  try {
    const token = await getAccessToken();
    if (!token) {
      quote = { rate: null, source, error: "oauth_not_configured" };
    } else {
      const localCat = await resolveLocalCategory(site, domain, token);
      if (localCat) {
        const price = probePrices[site] ?? 100;
        const priceUrl =
          `https://api.mercadolibre.com/sites/${site}/listing_prices?price=${price}&category_id=${encodeURIComponent(localCat.categoryId)}`;
        const res = await fetch(priceUrl, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
          signal: AbortSignal.timeout(6000),
        });
        if (res.ok) {
          const items = await res.json();
          const listingType = plan === "premium" ? "gold_pro" : "gold_special";
          const hit = Array.isArray(items)
            ? items.find((x) => x?.listing_type_id === listingType)
            : null;
          const raw = hit?.sale_fee_details?.percentage_fee;
          const parsed = typeof raw === "number" ? raw : Number(raw);
          if (Number.isFinite(parsed) && parsed >= 0 && parsed < 100) {
            quote = {
              rate: parsed,
              source,
              category_id: localCat.categoryId,
              domain_id: localCat.domainId,
            };
          }
        }
      }
    }
  } catch {
    // Keep rate: null so caller explicitly shows estimated rate.
  }

  if (cache.size >= 1200) cache.delete(cache.keys().next().value!);
  cache.set(key, { until: Date.now() + (quote.rate === null ? 300000 : 21600000), quote });
  return reply(quote);
});
