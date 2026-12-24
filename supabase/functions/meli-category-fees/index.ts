// Official Mercado Libre 5-country API adapter using OAuth client_credentials:
// 1) action=rates    -> Official Mercado Libre USD -> MXN/BRL/CLP/COP/ARS exchange rates
// 2) action=shipping -> Official Mercado Libre live shipping cost (/users/{mp_uid}/shipping_options/free)
// 3) default         -> Official category commission (%), live fixed_fee, and /categories/{id} rules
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
const shippingSiteMeta: Record<string, { currency: string; gate: number; lowProbe: number; highProbe: number }> = {
  MLB: { currency: "BRL", gate: 79, lowProbe: 45, highProbe: 150 },
  MLM: { currency: "MXN", gate: 299, lowProbe: 150, highProbe: 400 },
  MLC: { currency: "CLP", gate: 19990, lowProbe: 10000, highProbe: 30000 },
  MCO: { currency: "COP", gate: 60000, lowProbe: 35000, highProbe: 100000 },
  MLA: { currency: "ARS", gate: 33000, lowProbe: 20000, highProbe: 60000 },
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

type ShippingPayload = {
  result: "success" | "error";
  site: string;
  currency_id?: string;
  fx_ratio?: number;
  gate_local?: number;
  billable_weight?: number | null;
  low_local?: number | null;
  low_usd?: number | null;
  high_local?: number | null;
  high_usd?: number | null;
  dimensions?: string;
  source?: string;
  error?: string;
};

const cache = new Map<string, { until: number; quote: Quote }>();
const shipCache = new Map<string, { until: number; payload: ShippingPayload }>();
let ratesCache: { until: number; payload: RatesPayload } | null = null;
let tokenCache: { token: string; userId: number | null; until: number } | null = null;
let mpUsersCache: { until: number; map: Record<string, number> } | null = null;

const reply = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers });

async function getAccessSession(): Promise<{ token: string; userId: number | null } | null> {
  if (tokenCache && tokenCache.until > Date.now()) {
    return { token: tokenCache.token, userId: tokenCache.userId };
  }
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
  const userId = Number.isFinite(data?.user_id) ? Number(data.user_id) : null;
  const expiresIn = Number.isFinite(data?.expires_in) ? Number(data.expires_in) : 3600;
  if (!token) return null;
  tokenCache = {
    token,
    userId,
    until: Date.now() + Math.max(60, expiresIn - 300) * 1000,
  };
  return { token, userId };
}

async function getAccessToken(): Promise<string | null> {
  const s = await getAccessSession();
  return s ? s.token : null;
}

async function getMarketplaceUserMap(token: string, cbtUserId: number | null): Promise<Record<string, number>> {
  if (mpUsersCache && mpUsersCache.until > Date.now()) return mpUsersCache.map;
  let uid = cbtUserId;
  if (!uid) {
    const meRes = await fetch("https://api.mercadolibre.com/users/me", {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (meRes.ok) {
      const me = await meRes.json();
      if (Number.isFinite(me?.id)) uid = Number(me.id);
    }
  }
  if (!uid) return {};
  const mpRes = await fetch(`https://api.mercadolibre.com/marketplace/users/${uid}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(6000),
  });
  if (!mpRes.ok) return {};
  const mpData = await mpRes.json();
  const map: Record<string, number> = {};
  if (Array.isArray(mpData?.marketplaces)) {
    for (const m of mpData.marketplaces) {
      if (typeof m?.site_id === "string" && Number.isFinite(m?.user_id) && !map[m.site_id]) {
        map[m.site_id] = Number(m.user_id);
      }
    }
  }
  if (Object.keys(map).length > 0) {
    mpUsersCache = { until: Date.now() + 86400000, map };
  }
  return map;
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
      } catch {}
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
  ratesCache = { until: Date.now() + (ok ? 7200000 : 300000), payload };
  return payload;
}

async function fetchLiveShipping(
  site: string, grams: number, length: number, width: number, height: number, plan: string,
): Promise<ShippingPayload> {
  const meta = shippingSiteMeta[site];
  if (!meta) return { result: "error", site, error: "unsupported_site" };
  const h = Math.max(3, Math.ceil(height > 0 ? height : 10));
  const w = Math.max(3, Math.ceil(width > 0 ? width : 10));
  const l = Math.max(3, Math.ceil(length > 0 ? length : 10));
  const g = Math.max(50, Math.ceil(grams));
  const dims = `${h}x${w}x${l},${g}`;
  const listingType = plan === "premium" && site !== "MLA" ? "gold_pro" : "gold_special";
  const cacheKey = `${site}|${dims}|${listingType}`;
  const hit = shipCache.get(cacheKey);
  if (hit && hit.until > Date.now()) return hit.payload;

  const session = await getAccessSession();
  if (!session) return { result: "error", site, error: "oauth_not_configured" };

  const [mpMap, ratesPayload] = await Promise.all([
    getMarketplaceUserMap(session.token, session.userId),
    fetchOfficialRates(session.token),
  ]);
  const mpUid = mpMap[site];
  const fxRatio = ratesPayload.rates?.[meta.currency];
  if (!mpUid) return { result: "error", site, error: "marketplace_user_not_found" };
  if (!(fxRatio > 0)) return { result: "error", site, error: "fx_unavailable" };

  const authH = { Authorization: `Bearer ${session.token}`, Accept: "application/json" };
  const queryBand = async (itemPrice: number) => {
    const url =
      `https://api.mercadolibre.com/users/${mpUid}/shipping_options/free?dimensions=${encodeURIComponent(dims)}&item_price=${itemPrice}&listing_type_id=${listingType}&mode=me2&condition=new&verbose=true`;
    const res = await fetch(url, { headers: authH, signal: AbortSignal.timeout(7000) });
    if (!res.ok) return null;
    const d = await res.json();
    const ac = d?.coverage?.all_country;
    const listCost = Number(ac?.list_cost);
    const bw = Number(ac?.billable_weight);
    return Number.isFinite(listCost) && listCost >= 0
      ? { listCost, billableWeight: Number.isFinite(bw) && bw > 0 ? bw : null }
      : null;
  };

  const [lowRes, highRes] = await Promise.all([queryBand(meta.lowProbe), queryBand(meta.highProbe)]);
  if (!lowRes && !highRes) {
    return { result: "error", site, dimensions: dims, error: "shipping_quote_failed" };
  }
  const lowLocal = lowRes ? lowRes.listCost : highRes!.listCost;
  const highLocal = highRes ? highRes.listCost : lowRes!.listCost;
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const payload: ShippingPayload = {
    result: "success",
    site,
    currency_id: meta.currency,
    fx_ratio: fxRatio,
    gate_local: meta.gate,
    billable_weight: highRes?.billableWeight ?? lowRes?.billableWeight ?? g,
    low_local: round2(lowLocal),
    low_usd: round2(lowLocal / fxRatio),
    high_local: round2(highLocal),
    high_usd: round2(highLocal / fxRatio),
    dimensions: dims,
    source: `https://api.mercadolibre.com/users/${mpUid}/shipping_options/free`,
  };
  if (shipCache.size >= 1500) shipCache.delete(shipCache.keys().next().value!);
  shipCache.set(cacheKey, { until: Date.now() + 21600000, payload });
  return payload;
}

async function resolveLocalCategory(
  site: string, cbtDomain: string, token: string,
): Promise<{ categoryId: string; domainId: string } | null> {
  const suffix = cbtDomain.replace(/^CBT-/i, "").toUpperCase();
  const query = suffix.replace(/_/g, " ").toLowerCase();
  const url = `https://api.mercadolibre.com/sites/${site}/domain_discovery/search?q=${encodeURIComponent(query)}&limit=5`;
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

  if (action === "shipping") {
    const site = args.get("site") ?? "";
    const grams = Number(args.get("grams"));
    const length = Number(args.get("length"));
    const width = Number(args.get("width"));
    const height = Number(args.get("height"));
    const plan = (args.get("plan") ?? "classic").toLowerCase();
    if (!publicSites.has(site) || !Number.isFinite(grams) || grams <= 0 || grams > 50000) {
      return reply({ result: "error", site, error: "parameters" }, 400);
    }
    try {
      const payload = await fetchLiveShipping(
        site, grams,
        Number.isFinite(length) && length > 0 ? length : 10,
        Number.isFinite(width) && width > 0 ? width : 10,
        Number.isFinite(height) && height > 0 ? height : 10,
        plan === "premium" ? "premium" : "classic",
      );
      return reply(payload, payload.result === "success" ? 200 : 502);
    } catch {
      return reply({ result: "error", site, error: "upstream_failed" }, 502);
    }
  }

  const site = args.get("site") ?? "";
  const id = args.get("id") ?? "";
  const domain = args.get("domain") ?? "";
  const plan = args.get("plan") ?? "";
  const priceArg = Number(args.get("price"));
  const customPrice = Number.isFinite(priceArg) && priceArg > 0 ? Math.round(priceArg * 100) / 100 : null;

  if (
    !publicSites.has(site) || !/^CBT\d{2,9}$/.test(id) ||
    !/^CBT-[A-Z0-9_]{1,100}$/.test(domain) || !["classic", "premium"].includes(plan) ||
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
        const priceUrl = `https://api.mercadolibre.com/sites/${site}/listing_prices?price=${priceForQuery}&category_id=${encodeURIComponent(localCat.categoryId)}`;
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
          } catch {}
        }
        if (priceRes.ok) {
          const items = await priceRes.json();
          const listingType = plan === "premium" ? "gold_pro" : "gold_special";
          const hit = Array.isArray(items) ? items.find((x) => x?.listing_type_id === listingType) : null;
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
  } catch {}

  if (cache.size >= 1200) cache.delete(cache.keys().next().value!);
  cache.set(key, { until: Date.now() + (quote.rate === null ? 300000 : 21600000), quote });
  return reply(quote);
});
