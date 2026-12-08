// Official Mercado Libre 5-country API adapter using OAuth client_credentials:
// 1) action=rates -> Official Mercado Libre USD -> MXN/BRL/CLP/COP/ARS exchange rates
// 2) default      -> Official category commission (%), live fixed_fee, and /categories/{id} rules
// Reads MELI_CLIENT_ID and MELI_CLIENT_SECRET strictly from Supabase Edge Function secrets.
// Never reads seller items or private store orders.
const webOrigin = "https://shendong602-dev.github.io";
const publicSites = new Set(["MLM", "MLB", "MLC", "MCO", "MLA"]);
const latamCurrencies = ["MXN", "BRL", "CLP", "COP", "ARS"] as const;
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
  fixed_fee?: number | null;
  currency_id?: string | null;
  source: string;
  category_id?: string | null;
  domain_id?: string | null;
  category_name?: string | null;
  category_path?: string | null;
  min_price?: number | null;
  shipping_modes?: string[] | null;
  error?: string;
};

type RatesPayload = {
  result: "success" | "error";
  base_code: "USD";
  source: string;
  rates: Record<string, number>;
  updated_at: string;
  valid_until?: string | null;
};

const cache = new Map<string, { until: number; quote: Quote }>();
let ratesCache: { until: number; payload: RatesPayload } | null = null;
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

async function fetchOfficialRates(token: string): Promise<RatesPayload> {
  if (ratesCache && ratesCache.until > Date.now()) return ratesCache.payload;
  const rates: Record<string, number> = {};
  let validUntil: string | null = null;
  await Promise.all(
    latamCurrencies.map(async (code) => {
      try {
        const res = await fetch(
          `https://api.mercadolibre.com/currency_conversions/search?from=USD&to=${code}`,
          {
            headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
            signal: AbortSignal.timeout(6000),
          },
        );
        if (!res.ok) return;
        const d = await res.json();
        const r = Number(d?.ratio ?? d?.rate);
        if (Number.isFinite(r) && r > 0) {
          rates[code] = r;
          if (!validUntil && typeof d?.valid_until === "string") validUntil = d.valid_until;
        }
      } catch {
        // skip failed currency
      }
    }),
  );
  const ok = Object.keys(rates).length > 0;
  const payload: RatesPayload = {
    result: ok ? "success" : "error",
    base_code: "USD",
    source: "https://api.mercadolibre.com/currency_conversions/search",
    rates,
    updated_at: new Date().toISOString(),
    valid_until: validUntil,
  };
  ratesCache = {
    until: Date.now() + (ok ? 7200000 : 300000),
    payload,
  };
  return payload;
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
  const action = args.get("action") ?? "category";

  // 1) Official Mercado Libre 5-country exchange rates
  if (action === "rates") {
    try {
      const token = await getAccessToken();
      if (!token) return reply({ result: "error", error: "oauth_not_configured" }, 503);
      const payload = await fetchOfficialRates(token);
      return reply(payload, payload.result === "success" ? 200 : 502);
    } catch {
      return reply({ result: "error", error: "upstream_failed" }, 502);
    }
  }

  // 2) Category commission + live fixed_fee + category rules (/categories/{id})
  const site = args.get("site") ?? "";
  const id = args.get("id") ?? "";
  const domain = args.get("domain") ?? "";
  const plan = args.get("plan") ?? "";
  const priceArg = Number(args.get("price"));
  const customPrice = Number.isFinite(priceArg) && priceArg > 0 ? Math.round(priceArg * 100) / 100 : null;

  if (
    !publicSites.has(site) ||
    !/^CBT\d{2,9}$/.test(id) ||
    !/^CBT-[A-Z0-9_]{1,100}$/.test(domain) ||
    !["classic", "premium"].includes(plan) ||
    (site === "MLA" && plan === "premium")
  ) {
    return reply({ error: "parameters" }, 400);
  }

  const priceForQuery = customPrice ?? (probePrices[site] ?? 100);
  const key = [site, id, domain, plan, customPrice ?? "probe"].join("|");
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
        const authH = { Authorization: `Bearer ${token}`, Accept: "application/json" };
        const priceUrl =
          `https://api.mercadolibre.com/sites/${site}/listing_prices?price=${priceForQuery}&category_id=${encodeURIComponent(localCat.categoryId)}`;
        const catUrl = `https://api.mercadolibre.com/categories/${encodeURIComponent(localCat.categoryId)}`;

        const [priceRes, catRes] = await Promise.all([
          fetch(priceUrl, { headers: authH, signal: AbortSignal.timeout(6000) }),
          fetch(catUrl, { headers: authH, signal: AbortSignal.timeout(6000) }).catch(() => null),
        ]);

        let categoryName: string | null = null;
        let categoryPath: string | null = null;
        let minPrice: number | null = null;
        let shippingModes: string[] | null = null;
        if (catRes && catRes.ok) {
          try {
            const catData = await catRes.json();
            categoryName = typeof catData?.name === "string" ? catData.name : null;
            if (Array.isArray(catData?.path_from_root)) {
              categoryPath = catData.path_from_root.map((n: { name?: string }) => n?.name).filter(Boolean).join(" › ");
            }
            const mp = Number(catData?.settings?.minimum_price);
            if (Number.isFinite(mp) && mp > 0) minPrice = mp;
            if (Array.isArray(catData?.settings?.shipping_modes)) {
              shippingModes = catData.settings.shipping_modes.map(String);
            }
          } catch {
            // optional metadata
          }
        }

        if (priceRes.ok) {
          const items = await priceRes.json();
          const listingType = plan === "premium" ? "gold_pro" : "gold_special";
          const hit = Array.isArray(items)
            ? items.find((x) => x?.listing_type_id === listingType)
            : null;
          const rawPct = hit?.sale_fee_details?.percentage_fee;
          const parsedPct = typeof rawPct === "number" ? rawPct : Number(rawPct);
          const rawFixed = hit?.sale_fee_details?.fixed_fee;
          const parsedFixed = typeof rawFixed === "number" ? rawFixed : Number(rawFixed);
          if (Number.isFinite(parsedPct) && parsedPct >= 0 && parsedPct < 100) {
            quote = {
              rate: parsedPct,
              fixed_fee: Number.isFinite(parsedFixed) && parsedFixed >= 0 ? parsedFixed : 0,
              currency_id: typeof hit?.currency_id === "string" ? hit.currency_id : null,
              source,
              category_id: localCat.categoryId,
              domain_id: localCat.domainId,
              category_name: categoryName,
              category_path: categoryPath,
              min_price: minPrice,
              shipping_modes: shippingModes,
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
