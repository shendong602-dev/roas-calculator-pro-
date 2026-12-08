const allowedOrigin = "https://shendong602-dev.github.io";
const siteCurrencies: Record<string, string> = {
  MLM: "MXN", MLB: "BRL", MLC: "CLP", MCO: "COP", MLA: "ARS", MLU: "UYU"
};
const corsHeaders = {
  "Access-Control-Allow-Origin": allowedOrigin,
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-meli-session",
  "Vary": "Origin",
  "Cache-Control": "no-store"
};
const refreshJobs = new Map<string, Promise<any>>();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const fail = (code: string, status = 400) => json({ ok: false, error: code }, status);
const nowIso = () => new Date().toISOString();
const hex = (bytes: Uint8Array) => Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
const randomHex = (size: number) => {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  return hex(bytes);
};
const sha256 = async (value: string) =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));

const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "");
const clientId = Deno.env.get("MELI_CLIENT_ID") || "";
const clientSecret = Deno.env.get("MELI_CLIENT_SECRET") || "";
const redirectUri = Deno.env.get("MELI_REDIRECT_URI") || (supabaseUrl + "/functions/v1/meli-account");

function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  const secrets = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secrets) {
    try {
      const parsed = JSON.parse(secrets);
      if (typeof parsed.default === "string") return parsed.default;
    } catch { /* invalid project secret configuration */ }
  }
  throw new Error("supabase_service_key_missing");
}

async function db(path: string, init: RequestInit = {}): Promise<any> {
  const headers = new Headers(init.headers || {});
  const key = serviceKey();
  headers.set("apikey", key);
  if (!key.startsWith("sb_secret_")) headers.set("Authorization", "Bearer " + key);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(supabaseUrl + "/rest/v1/" + path, { ...init, headers });
  const raw = await response.text();
  if (!response.ok) throw new Error("database_http_" + response.status);
  return raw ? JSON.parse(raw) : null;
}

function decodeEncryptionKey(): Uint8Array {
  const value = Deno.env.get("MELI_TOKEN_ENCRYPTION_KEY") || "";
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return new Uint8Array(value.match(/.{2}/g)!.map(part => parseInt(part, 16)));
  }
  try {
    const binary = atob(value);
    return Uint8Array.from(binary, character => character.charCodeAt(0));
  } catch {
    throw new Error("meli_encryption_key_invalid");
  }
}

let cryptoKeyPromise: Promise<CryptoKey> | undefined;
async function encryptionKey(): Promise<CryptoKey> {
  if (!cryptoKeyPromise) {
    cryptoKeyPromise = crypto.subtle.importKey("raw", decodeEncryptionKey(), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  }
  return cryptoKeyPromise;
}
function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const value of bytes) binary += String.fromCharCode(value);
  return btoa(binary);
}
function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}
async function encryptSecret(value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await encryptionKey(), new TextEncoder().encode(value));
  const combined = new Uint8Array(iv.length + cipher.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(cipher), iv.length);
  return toBase64(combined);
}
async function decryptSecret(value: string): Promise<string> {
  const combined = fromBase64(value);
  const iv = combined.slice(0, 12);
  const cipher = combined.slice(12);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await encryptionKey(), cipher);
  return new TextDecoder().decode(plain);
}

function validItemId(value: unknown): value is string {
  return typeof value === "string" && /^(MLM|MLB|MLC|MCO|MLA|MLU)\d{5,20}$/.test(value);
}
function siteFromItemId(itemId: string): string {
  return itemId.slice(0, 3);
}
function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function promotionDates(start: unknown, finish: unknown): { start: string; finish: string } {
  if (!validDate(start) || !validDate(finish)) throw new Error("promotion_dates_invalid");
  const from = Date.parse(start + "T00:00:00Z");
  const to = Date.parse(finish + "T00:00:00Z");
  if (to < from || to - from > 13 * 86400000) throw new Error("promotion_max_14_days");
  return { start: start + "T00:00:00", finish: finish + "T23:59:59" };
}

async function createSession(connectionId: string): Promise<string> {
  const token = randomHex(32);
  await db("meli_sessions", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      token_hash: await sha256(token),
      connection_id: connectionId,
      expires_at: new Date(Date.now() + 30 * 86400000).toISOString()
    })
  });
  return token;
}

async function consumeState(state: string): Promise<void> {
  const stateHash = await sha256(state);
  const query = "meli_oauth_states?state_hash=eq." + encodeURIComponent(stateHash) +
    "&consumed_at=is.null&expires_at=gt." + encodeURIComponent(nowIso());
  const rows = await db(query, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ consumed_at: nowIso() })
  });
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error("oauth_state_invalid_or_expired");
}

async function saveConnection(token: any): Promise<{ connectionId: string; sessionToken: string }> {
  if (!Number.isSafeInteger(token.user_id) || token.user_id <= 0 ||
      typeof token.access_token !== "string" || typeof token.refresh_token !== "string" ||
      !Number.isFinite(token.expires_in) || token.expires_in <= 0) {
    throw new Error("oauth_token_response_invalid");
  }
  const row = {
    meli_user_id: token.user_id,
    access_token_ciphertext: await encryptSecret(token.access_token),
    refresh_token_ciphertext: await encryptSecret(token.refresh_token),
    token_expires_at: new Date(Date.now() + token.expires_in * 1000).toISOString(),
    scope: typeof token.scope === "string" ? token.scope : null,
    updated_at: nowIso()
  };
  const saved = await db("meli_connections?on_conflict=meli_user_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(row)
  });
  if (!Array.isArray(saved) || !saved[0]?.id) throw new Error("oauth_connection_save_failed");
  return { connectionId: saved[0].id, sessionToken: await createSession(saved[0].id) };
}

async function getConnection(sessionToken: string): Promise<any> {
  if (!/^[a-f0-9]{64}$/.test(sessionToken)) throw new Error("meli_session_invalid");
  const tokenHash = await sha256(sessionToken);
  const sessions = await db("meli_sessions?token_hash=eq." + tokenHash +
    "&expires_at=gt." + encodeURIComponent(nowIso()) + "&select=connection_id");
  if (!Array.isArray(sessions) || sessions.length !== 1) throw new Error("meli_session_expired");
  const rows = await db("meli_connections?id=eq." + encodeURIComponent(sessions[0].connection_id) + "&select=*");
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error("meli_connection_missing");
  return rows[0];
}

async function refreshConnection(connection: any): Promise<any> {
  const existing = refreshJobs.get(connection.id);
  if (existing) return await existing;
  const job = (async () => {
    if (!clientId || !clientSecret) throw new Error("meli_app_credentials_missing");
    const refreshToken = await decryptSecret(connection.refresh_token_ciphertext);
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken
    });
    const response = await fetch("https://api.mercadolibre.com/oauth/token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body
    });
    const token = await response.json();
    if (!response.ok || typeof token.access_token !== "string" || typeof token.refresh_token !== "string") {
      throw new Error("meli_refresh_failed");
    }
    const updated = {
      access_token_ciphertext: await encryptSecret(token.access_token),
      refresh_token_ciphertext: await encryptSecret(token.refresh_token),
      token_expires_at: new Date(Date.now() + token.expires_in * 1000).toISOString(),
      scope: typeof token.scope === "string" ? token.scope : connection.scope,
      updated_at: nowIso()
    };
    const rows = await db("meli_connections?id=eq." + encodeURIComponent(connection.id), {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(updated)
    });
    if (!Array.isArray(rows) || rows.length !== 1) throw new Error("meli_refresh_save_failed");
    return rows[0];
  })();
  refreshJobs.set(connection.id, job);
  try {
    return await job;
  } finally {
    refreshJobs.delete(connection.id);
  }
}

async function accessContext(sessionToken: string): Promise<{ connection: any; accessToken: string }> {
  let connection = await getConnection(sessionToken);
  if (Date.parse(connection.token_expires_at) <= Date.now() + 90000) {
    connection = await refreshConnection(connection);
  }
  return { connection, accessToken: await decryptSecret(connection.access_token_ciphertext) };
}

async function meliRequest(ctx: { connection: any; accessToken: string }, path: string, init: RequestInit = {}): Promise<any> {
  const perform = (accessToken: string) => {
    const headers = new Headers(init.headers || {});
    headers.set("Authorization", "Bearer " + accessToken);
    headers.set("Accept", "application/json");
    return fetch("https://api.mercadolibre.com" + path, { ...init, headers });
  };
  let response = await perform(ctx.accessToken);
  if (response.status === 401) {
    const refreshed = await refreshConnection(ctx.connection);
    ctx.connection = refreshed;
    ctx.accessToken = await decryptSecret(refreshed.access_token_ciphertext);
    response = await perform(ctx.accessToken);
  }
  const raw = await response.text();
  let payload: any = null;
  try { payload = raw ? JSON.parse(raw) : null; } catch { payload = { message: raw.slice(0, 500) }; }
  if (!response.ok) {
    const error = new Error("meli_api_http_" + response.status);
    (error as any).status = response.status;
    (error as any).payload = payload;
    throw error;
  }
  return payload;
}

async function itemSnapshot(ctx: { connection: any; accessToken: string }, itemId: string): Promise<any> {
  if (!validItemId(itemId)) throw new Error("item_id_invalid");
  const detail = await meliRequest(ctx, "/marketplace/items/" + encodeURIComponent(itemId), {
    headers: { "x-format-new": "true" }
  });
  let shipping: any = null;
  let shippingError: string | null = null;
  try {
    shipping = await meliRequest(ctx, "/marketplace/items/" + encodeURIComponent(itemId) + "/shipping_options/cost");
  } catch (error) {
    shippingError = error instanceof Error ? error.message : "shipping_cost_unavailable";
  }

  const attributes = Array.isArray(detail?.attributes) ? detail.attributes : [];
  const packageAttribute = (id: string) => {
    const row = attributes.find((attribute: any) => attribute?.id === id);
    return row?.value_name ?? row?.value_id ?? null;
  };
  const packageAttributes = {
    weight: packageAttribute("PACKAGE_WEIGHT"),
    length: packageAttribute("PACKAGE_LENGTH"),
    width: packageAttribute("PACKAGE_WIDTH"),
    height: packageAttribute("PACKAGE_HEIGHT")
  };

  // Mercado Libre exposes declared-vs-validated package measurements for free-shipping items.
  // This endpoint is supplementary; shipping_options/cost remains the source for current billable_weight.
  let packageValidation: any = null;
  let packageValidationError: string | null = null;
  const freeShipping = shipping?.free_shipping === true || detail?.shipping?.free_shipping === true;
  if (freeShipping) {
    try {
      packageValidation = await meliRequest(ctx,
        "/marketplace/items/" + encodeURIComponent(itemId) +
        "/shipping_compensation?weight_unit=g&dimensions_unit=cm"
      );
    } catch (error) {
      packageValidationError = error instanceof Error ? error.message : "package_validation_unavailable";
    }
  }

  const concepts = Array.isArray(detail?.net_proceeds?.additional_concepts) ? detail.net_proceeds.additional_concepts : [];
  const amountFor = (id: string) => {
    const row = concepts.find((concept: any) => concept?.id === id);
    return Number.isFinite(row?.amount) ? row.amount : null;
  };
  const saleFee = amountFor("sale_fee");
  const netShipping = amountFor("shipping_cost");
  const otherConcepts = concepts.filter((concept: any) => concept?.id !== "sale_fee" && concept?.id !== "shipping_cost");
  const otherFee = otherConcepts.reduce((sum: number, concept: any) =>
    sum + (Number.isFinite(concept?.amount) ? concept.amount : 0), 0);
  const netCurrency = detail?.net_proceeds?.currency_id ?? detail?.currency_id ?? "USD";
  const optionsShipping = Number.isFinite(shipping?.shipping_fee) ? shipping.shipping_fee : null;
  const optionsCurrency = shipping?.currency_id ?? null;

  return {
    source: "Mercado Libre official API",
    fetched_at: nowIso(),
    item: {
      id: detail.id,
      site_id: detail.site_id,
      title: detail.title,
      status: detail.status,
      price: detail.price,
      original_price: detail.original_price ?? null,
      currency_id: detail.currency_id,
      seller_id: detail.seller_id,
      listing_type_id: detail.listing_type_id,
      package_attributes: packageAttributes
    },
    net_proceeds: detail.net_proceeds ?? null,
    sale_fee: saleFee,
    shipping_cost_net_proceeds: netShipping,
    other_concepts: otherConcepts,
    other_fee_total: otherFee,
    shipping_api: shipping ? {
      shipping_fee: shipping.shipping_fee,
      currency_id: shipping.currency_id,
      site_id: shipping.site_id,
      billable_weight: shipping.billable_weight ?? null,
      free_shipping: shipping.free_shipping ?? null
    } : null,
    shipping_error: shippingError,
    package_validation: packageValidation,
    package_validation_error: packageValidationError,
    billable_weight: shipping?.billable_weight ?? null,
    shipping_options_cost: optionsShipping,
    shipping_options_currency: optionsCurrency,
    // Prefer the seller-side Net Proceeds shipping_cost. Keep the item shipping-options
    // result separate because it is a different API view and may not equal seller net cost.
    shipping_fee: netShipping != null ? netShipping : optionsShipping,
    shipping_cost_source: netShipping != null
      ? "net_proceeds.additional_concepts.shipping_cost"
      : optionsShipping != null ? "shipping_options/cost fallback (not Net Proceeds shipping_cost)" : "unavailable",
    shipping_currency: netShipping != null ? netCurrency : (optionsCurrency ?? detail?.currency_id ?? "USD"),
    net_currency: netCurrency
  };
}

async function getAdMetrics(ctx: { connection: any; accessToken: string }, itemId: string, advertiserId: string | null, dateFrom: string, dateTo: string): Promise<any> {
  if (!validItemId(itemId)) throw new Error("item_id_invalid");
  if (!validDate(dateFrom) || !validDate(dateTo) || dateTo < dateFrom) throw new Error("ad_dates_invalid");
  const days = (Date.parse(dateTo + "T00:00:00Z") - Date.parse(dateFrom + "T00:00:00Z")) / 86400000;
  if (days > 89) throw new Error("ad_period_max_90_days");
  const site = siteFromItemId(itemId);
  const advertisersResponse = await meliRequest(ctx, "/advertising/advertisers?product_id=PADS");
  const advertisers = Array.isArray(advertisersResponse)
    ? advertisersResponse
    : Array.isArray(advertisersResponse?.advertisers) ? advertisersResponse.advertisers : [];
  const siteAdvertisers = advertisers.filter((entry: any) => entry.site_id === site);
  if (!advertiserId) return { needs_advertiser: true, advertisers: siteAdvertisers, site_id: site };
  if (!/^\d{1,20}$/.test(advertiserId) || !siteAdvertisers.some((entry: any) => String(entry.advertiser_id) === advertiserId)) {
    throw new Error("advertiser_not_available_for_site");
  }
  const searchQuery = new URLSearchParams();
  searchQuery.set("filters[item_ids]", itemId);
  searchQuery.set("limit", "50");
  const groupsResponse = await meliRequest(ctx,
    "/marketplace/advertising/" + site + "/advertisers/" + advertiserId + "/product_ads/ad_groups/search?" + searchQuery.toString(),
    { headers: { "api-version": "2" } }
  );
  const groups = Array.isArray(groupsResponse?.results) ? groupsResponse.results : [];
  const exactGroups = groups.filter((group: any) =>
    String(group.ad_group_type || "").toUpperCase() === "ITEM" &&
    String(group.ad_group_external_id || "") === itemId
  );
  if (!exactGroups.length) {
    return {
      source: "Mercado Libre Product Ads API",
      fetched_at: nowIso(),
      site_id: site,
      currency_id: siteCurrencies[site],
      advertiser_id: advertiserId,
      item_id: itemId,
      date_from: dateFrom,
      date_to: dateTo,
      exact_item_metrics: false,
      ad_group_count: 0,
      related_ad_groups: groups.map((group: any) => ({
        id: group.id,
        ad_group_type: group.ad_group_type,
        ad_group_external_id: group.ad_group_external_id,
        title: group.title
      })),
      metrics: null,
      note: "Only FAMILY/CATALOG or non-exact groups were found. Their metrics must not be assigned to a single item."
    };
  }
  const metricNames = "CLICKS,PRINTS,COST,CPC,CTR,DIRECT_AMOUNT,INDIRECT_AMOUNT,TOTAL_AMOUNT,DIRECT_UNITS_QUANTITY,INDIRECT_UNITS_QUANTITY,UNITS_QUANTITY,ADVERTISING_ITEMS_QUANTITY,ORGANIC_UNITS_QUANTITY,ORGANIC_UNITS_AMOUNT,ACOS,TACOS,ROAS";
  const details = await Promise.all(exactGroups.map(async (group: any) => {
    const query = new URLSearchParams({ date_from: dateFrom, date_to: dateTo, metrics: metricNames });
    const detail = await meliRequest(ctx,
      "/marketplace/advertising/" + site + "/product_ads/ad_groups/" + encodeURIComponent(String(group.id)) + "?" + query.toString(),
      { headers: { "api-version": "2" } }
    );
    return { group, detail };
  }));
  const sum = (key: string) => details.reduce((total, row) => {
    const value = row.detail?.metrics?.[key];
    return total + (Number.isFinite(value) ? value : 0);
  }, 0);
  const direct = sum("direct_amount");
  const indirect = sum("indirect_amount");
  const totalAmount = details.some(row => Number.isFinite(row.detail?.metrics?.total_amount)) ? sum("total_amount") : direct + indirect;
  return {
    source: "Mercado Libre Product Ads API",
    fetched_at: nowIso(),
    site_id: site,
    currency_id: siteCurrencies[site],
    advertiser_id: advertiserId,
    item_id: itemId,
    date_from: dateFrom,
    date_to: dateTo,
    exact_item_metrics: true,
    metrics_updated_note: "Product Ads metrics are updated around 10:00 AM GMT-3.",
    ad_group_count: details.length,
    metrics: {
      clicks: sum("clicks"),
      prints: sum("prints"),
      cost: sum("cost"),
      direct_amount: direct,
      indirect_amount: indirect,
      total_amount: totalAmount,
      units_quantity: details.some(row => Number.isFinite(row.detail?.metrics?.units_quantity))
        ? sum("units_quantity") : sum("direct_units_quantity") + sum("indirect_units_quantity"),
      organic_units_quantity: sum("organic_units_quantity"),
      organic_units_amount: sum("organic_units_amount")
    },
    ad_groups: details.map(row => ({
      id: row.group.id,
      campaign_id: row.group.campaign_id,
      title: row.group.title,
      ad_group_type: row.group.ad_group_type,
      status: row.group.status,
      metrics: row.detail?.metrics ?? {}
    }))
  };
}

async function applyPriceDiscount(ctx: { connection: any; accessToken: string }, input: any): Promise<any> {
  const itemId = input.itemId;
  if (!validItemId(itemId)) throw new Error("item_id_invalid");
  const dates = promotionDates(input.startDate, input.finishDate);
  const item = await meliRequest(ctx, "/marketplace/items/" + encodeURIComponent(itemId), {
    headers: { "x-format-new": "true" }
  });
  if (item.status !== "active" || item.condition !== "new" || item.listing_type_id === "free") {
    throw new Error("item_not_eligible_for_price_discount");
  }
  if (!Number.isFinite(item.seller_id) || item.seller_id <= 0) throw new Error("child_seller_id_missing");
  const callerId = String(ctx.connection.meli_user_id);
  const model = await meliRequest(ctx,
    "/marketplace/seller-promotions/users/" + item.seller_id + "/pricing-model",
    { headers: { version: "v2", "X-Client-Id": clientId, "X-Caller-Id": callerId } }
  );
  const url = "/marketplace/seller-promotions/items/" + encodeURIComponent(itemId) + "?user_id=" + encodeURIComponent(String(item.seller_id));
  let body: Record<string, unknown>;
  if (model?.pricing_model === "net_proceeds") {
    const target = Number(input.netProceedsAfterPromotion);
    if (!(target > 0) || !Number.isFinite(target)) throw new Error("net_proceeds_after_promotion_required");
    body = {
      net_proceed_after_promotion: target,
      promotion_type: "PRICE_DISCOUNT",
      start_date: dates.start,
      finish_date: dates.finish
    };
  } else if (model?.pricing_model === "listing_price") {
    const discount = Number(input.discountPct);
    if (!(discount >= 5 && discount <= 80) || !Number.isFinite(discount)) throw new Error("listing_price_discount_must_be_5_to_80");
    if (!(Number(item.price) > 0)) throw new Error("item_price_missing");
    body = {
      deal_price: Math.round(Number(item.price) * (1 - discount / 100) * 100) / 100,
      start_date: dates.start,
      finish_date: dates.finish,
      promotion_type: "PRICE_DISCOUNT"
    };
  } else {
    throw new Error("seller_pricing_model_unknown");
  }
  const result = await meliRequest(ctx, url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      version: "v2",
      "X-Client-Id": clientId,
      "X-Caller-Id": callerId
    },
    body: JSON.stringify(body)
  });
  return { pricing_model: model.pricing_model, item_id: itemId, request: body, result };
}

function callbackPage(message: Record<string, unknown>, success: boolean): Response {
  const serialized = JSON.stringify(message).replace(/</g, "\\u003c");
  const html = "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"referrer\" content=\"no-referrer\"><title>Mercado Libre connection</title></head><body><p>" +
    (success ? "Mercado Libre authorization completed. You can close this window." : "Mercado Libre authorization failed. Return to the calculator.") +
    "</p><script>try{if(window.opener){window.opener.postMessage(" + serialized + "," + JSON.stringify(allowedOrigin) + ");}}catch(e){}window.close();</script></body></html>";
  return new Response(html, {
    status: success ? 200 : 400,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }
  });
}

async function oauthCallback(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const error = url.searchParams.get("error");
  if (error) return callbackPage({ type: "meli-oauth-error", error: "mercadolibre_authorization_denied" }, false);
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  if (!code || !state || code.length > 2048 || state.length !== 64 || !/^[a-f0-9]{64}$/.test(state)) {
    return callbackPage({ type: "meli-oauth-error", error: "oauth_callback_parameters_invalid" }, false);
  }
  try {
    if (!clientId || !clientSecret || !Deno.env.get("MELI_TOKEN_ENCRYPTION_KEY")) {
      throw new Error("meli_server_secrets_missing");
    }
    await consumeState(state);
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri
    });
    const response = await fetch("https://api.mercadolibre.com/oauth/token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body
    });
    const token = await response.json();
    if (!response.ok) throw new Error("oauth_exchange_failed");
    const saved = await saveConnection(token);
    return callbackPage({ type: "meli-oauth-success", sessionToken: saved.sessionToken, userId: token.user_id }, true);
  } catch (errorValue) {
    const codeValue = errorValue instanceof Error ? errorValue.message : "oauth_callback_failed";
    return callbackPage({ type: "meli-oauth-error", error: codeValue.slice(0, 100) }, false);
  }
}

Deno.serve(async request => {
  if (request.method === "GET" && (new URL(request.url).searchParams.has("code") || new URL(request.url).searchParams.has("error"))) {
    return await oauthCallback(request);
  }
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (request.headers.get("origin") !== allowedOrigin) return fail("origin_not_allowed", 403);
  if (request.method !== "POST") return fail("method_not_allowed", 405);
  try {
    const input = await request.json();
    if (!input || typeof input.action !== "string") return fail("action_required");
    if (input.action === "authorize") {
      if (!clientId || !redirectUri || !supabaseUrl) return fail("meli_app_not_configured", 503);
      const state = randomHex(32);
      await db("meli_oauth_states", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ state_hash: await sha256(state), expires_at: new Date(Date.now() + 10 * 60000).toISOString() })
      });
      const auth = new URL("https://global-selling.mercadolibre.com/authorization");
      auth.searchParams.set("response_type", "code");
      auth.searchParams.set("client_id", clientId);
      auth.searchParams.set("redirect_uri", redirectUri);
      auth.searchParams.set("state", state);
      auth.searchParams.set("scope", "offline_access read write");
      return json({ ok: true, authorization_url: auth.toString() });
    }

    const sessionToken = request.headers.get("x-meli-session") || "";
    if (!sessionToken) return fail("meli_not_connected", 401);
    if (input.action === "disconnect") {
      const tokenHash = await sha256(sessionToken);
      const sessions = await db("meli_sessions?token_hash=eq." + tokenHash + "&select=connection_id");
      if (Array.isArray(sessions) && sessions[0]?.connection_id) {
        await db("meli_sessions?token_hash=eq." + tokenHash, { method: "DELETE" });
        const remaining = await db("meli_sessions?connection_id=eq." + encodeURIComponent(sessions[0].connection_id) + "&select=token_hash");
        if (!Array.isArray(remaining) || remaining.length === 0) {
          await db("meli_connections?id=eq." + encodeURIComponent(sessions[0].connection_id), { method: "DELETE" });
        }
      }
      return json({ ok: true, disconnected: true });
    }

    const ctx = await accessContext(sessionToken);
    if (input.action === "status") {
      return json({
        ok: true,
        connected: true,
        meli_user_id: ctx.connection.meli_user_id,
        token_expires_at: ctx.connection.token_expires_at,
        scope: ctx.connection.scope
      });
    }
    if (input.action === "item") {
      const result = await itemSnapshot(ctx, input.itemId);
      return json({ ok: true, ...result });
    }
    if (input.action === "ads") {
      const result = await getAdMetrics(
        ctx,
        input.itemId,
        typeof input.advertiserId === "string" && input.advertiserId ? input.advertiserId : null,
        input.dateFrom,
        input.dateTo
      );
      return json({ ok: true, ...result });
    }
    if (input.action === "promotion-apply") {
      const result = await applyPriceDiscount(ctx, input);
      return json({ ok: true, ...result });
    }
    return fail("unsupported_action");
  } catch (errorValue) {
    const message = errorValue instanceof Error ? errorValue.message : "internal_error";
    const status = message === "meli_session_invalid" || message === "meli_session_expired" ? 401 :
      message === "meli_server_secrets_missing" || message === "meli_app_credentials_missing" || message === "meli_encryption_key_invalid" ? 503 :
      (errorValue as any)?.status === 403 ? 403 : (errorValue as any)?.status === 404 ? 404 : 400;
    return fail(message.slice(0, 100), status);
  }
});
