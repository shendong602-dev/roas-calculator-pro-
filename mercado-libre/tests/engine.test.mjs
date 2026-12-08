import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const engineMatch = html.match(/\/\* MELI_ENGINE_START \*\/([\s\S]*?)\/\* MELI_ENGINE_END \*\//);
assert.ok(engineMatch, 'calculator engine markers must exist');
const sandbox = {};
vm.runInNewContext(`${engineMatch[1]}\nthis.__MeliCalcEngine = MeliCalcEngine;`, sandbox);
const engine = sandbox.__MeliCalcEngine;

test('all executable inline scripts parse without syntax errors', () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const executable = scripts.filter(([, attrs]) =>
    !/\btype\s*=\s*["']application\/(?:octet-stream|json)["']/i.test(attrs)
  );
  assert.ok(executable.length >= 2);
  for (const [, , source] of executable) new vm.Script(source);
});

test('all document.getElementById shorthand references resolve to unique IDs', () => {
  const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]);
  const unique = new Set(ids);
  assert.equal(unique.size, ids.length, 'duplicate HTML IDs found');
  const refs = [...new Set([...html.matchAll(/\$\(['"]([^'"]+)['"]\)/g)].map(match => match[1]))];
  assert.deepEqual(refs.filter(id => !unique.has(id)), []);
});

test('10% seller-funded campaign discount returns a cent-exact minimum listing price', () => {
  const quote = engine.reverseNetToListingPrice({
    netProceeds: 50, commissionPct: 16, discountPct: 10, localRate: 19.68,
    minUsd: 0, useOfficialFee: false, manualFixedUsd: 0,
    usePairedFreight: false, flatFreightUsd: 0, miscUsd: 0
  });
  assert.ok(quote);
  assert.equal(quote.listingPrice, 66.14);
  const forwardSale = Math.round(quote.listingPrice * 0.9 * 100 + 1e-9) / 100;
  assert.equal(quote.salePrice, forwardSale);
  assert.ok(quote.achievedNet >= 50);
  const previousListing = quote.listingPrice - 0.01;
  const previousSale = Math.round(previousListing * 0.9 * 100 + 1e-9) / 100;
  assert.ok(previousSale * 0.84 < 50, 'the previous listing cent must not meet the net target');
});

test('zero discount does not change the reverse price and 100% discount is rejected', () => {
  const quote = engine.reverseNetToListingPrice({
    netProceeds: 50, commissionPct: 16, discountPct: 0, localRate: 19.68,
    minUsd: 0, useOfficialFee: false, manualFixedUsd: 0,
    usePairedFreight: false, flatFreightUsd: 0, miscUsd: 0
  });
  assert.ok(quote);
  assert.equal(quote.listingPrice, 59.53);
  assert.equal(engine.reverseNetToListingPrice({
    netProceeds: 50, commissionPct: 16, discountPct: 100, localRate: 19.68,
    minUsd: 0, useOfficialFee: false, manualFixedUsd: 0,
    usePairedFreight: false, flatFreightUsd: 0, miscUsd: 0
  }), null);
});

test('reverse pricing switches correctly across fixed-fee and freight thresholds', () => {
  const shared = {
    commissionPct: 16, discountPct: 10, localRate: 19.68, minUsd: 0,
    useOfficialFee: true, feeThresholdLocal: 299, feeAmountLocal: 33,
    manualFixedUsd: 0, usePairedFreight: true, freightGateLocal: 299,
    lowFreightUsd: 2.05, highFreightUsd: 4.8, miscUsd: 0
  };
  const belowGate = engine.reverseNetToListingPrice({ ...shared, netProceeds: 5 });
  assert.ok(belowGate);
  assert.equal(belowGate.fixedFeeUsd, 33 / 19.68);
  assert.equal(belowGate.shippingUsd, 2.05);
  assert.equal(belowGate.salePrice, Math.round(belowGate.listingPrice * 0.9 * 100 + 1e-9) / 100);
  assert.ok(belowGate.achievedNet >= 5);

  const aboveGate = engine.reverseNetToListingPrice({ ...shared, netProceeds: 50 });
  assert.ok(aboveGate);
  assert.equal(aboveGate.fixedFeeUsd, 0);
  assert.equal(aboveGate.shippingUsd, 4.8);
  assert.equal(aboveGate.salePrice, Math.round(aboveGate.listingPrice * 0.9 * 100 + 1e-9) / 100);
  assert.ok(aboveGate.achievedNet >= 50);
});

test('a zero-percent commission remains a valid rate in the calculation engine', () => {
  const unit = engine.computeUnitEconomics({
    salePrice: 90, costUsd: 30, commissionPct: 0, fixedFeeUsd: 0,
    shippingUsd: 0, storageUsd: 0, taxRatePct: 0, withholdingUsd: 0,
    otherFixedUsd: 0, returnLossUsd: 0, nonAdVarPct: 0
  });
  assert.equal(unit.commissionUsd, 0);
  assert.equal(unit.preAdProfit, 60);
});

test('commission and profit are calculated from the discounted checkout price', () => {
  const unit = engine.computeUnitEconomics({
    salePrice: 90, costUsd: 30, commissionPct: 16, fixedFeeUsd: 0,
    shippingUsd: 0, storageUsd: 0, taxRatePct: 0, withholdingUsd: 0,
    otherFixedUsd: 0, returnLossUsd: 0, nonAdVarPct: 0
  });
  assert.equal(unit.commissionUsd, 14.4);
  assert.equal(unit.preAdProfit, 45.6);
});

test('ROAS calculations use the same discounted sale price and unit margin', () => {
  const unit = engine.computeUnitEconomics({
    salePrice: 90, costUsd: 30, commissionPct: 16, fixedFeeUsd: 0,
    shippingUsd: 0, storageUsd: 0, taxRatePct: 0, withholdingUsd: 0,
    otherFixedUsd: 0, returnLossUsd: 0, nonAdVarPct: 0
  });
  const ad = engine.computeAdMetrics(unit, { mode: 'budget', adSpend: 10, adRoas: 5, adSharePct: 100 });
  assert.equal(ad.adSales, 50);
  assert.equal(ad.adOrders, 50 / 90);
  assert.ok(Math.abs(ad.postAdUnitProfitAdOnly - (45.6 - 18)) < 1e-9);
});

test('campaign discount rate and amount are rendered in the breakdown', () => {
  assert.match(html, /id="discountRateOut"/);
  assert.match(html, /text\('discountRateOut',displayDiscountPct/);
  assert.match(html, /displayListingForDiscount = listPrice \?\? target/);
  assert.match(html, /Wire discount quick-select pills/);
});

test('checkbox checked states are saved and restored as booleans', () => {
  assert.match(html, /field\.type === 'checkbox' \|\| field\.type === 'radio'[\s\S]*?Boolean\(field\.checked\)/);
  assert.match(html, /field\.checked = typeof data\[field\.id\] === 'boolean'/);
  assert.match(html, /saveLocal\(prefKey, globalPreferences\)/);
});

test('Dongguan logistics volumetric weight uses the configured carrier divisor', () => {
  const result = engine.resolveHandoffWeight({
    actualGrams: 300,
    dimensionsCm: [20, 15, 10],
    divisor: 6000,
    rule: 'dim'
  });
  assert.equal(result.volumetricGrams, 500);
  assert.equal(result.weight, 500);
  assert.equal(result.basis, 'volumetric');
});

test('handoff weight rejects partial dimensions and missing carrier divisor', () => {
  assert.match(engine.resolveHandoffWeight({
    actualGrams: 300, dimensionsCm: [20, null, 10], divisor: 6000, rule: 'dim'
  }).error, /长、宽、高必须全部填写/);
  assert.match(engine.resolveHandoffWeight({
    actualGrams: 300, dimensionsCm: [20, 15, 10], divisor: null, rule: 'dim'
  }).error, /体积重除数/);
});

test('Dongguan weight bands use explicit inclusive/exclusive boundaries', () => {
  const rows = [[500, 3.5], [1000, 5.8], [2000, 8.0]];
  assert.equal(engine.resolveHandoffBand(rows, 500, 'inclusive').row[1], 3.5);
  assert.equal(engine.resolveHandoffBand(rows, 500, 'exclusive').row[1], 5.8);
  assert.equal(engine.resolveHandoffBand(rows, 1001, 'inclusive').row[1], 8.0);
  assert.equal(engine.resolveHandoffBand(rows, 2001, 'inclusive'), null);
});

test('official commission resolution distinguishes FTI, semi-managed and full-managed', () => {
  const fti = engine.resolveCategoryCommission({
    mode: 'fti', site: 'MX', fulfillment: 'direct', plan: 'Classic',
    customRate: null, liveRate: 16, ftiDiscountPct: 3
  });
  const semi = engine.resolveCategoryCommission({
    mode: 'semi', site: 'MX', fulfillment: 'direct', plan: 'Classic',
    customRate: null, liveRate: 16, ftiDiscountPct: 3
  });
  const full = engine.resolveCategoryCommission({
    mode: 'full', site: 'MX', fulfillment: 'direct', plan: 'Premium',
    customRate: 18, liveRate: 16, ftiDiscountPct: 3
  });
  assert.equal(fti.rate, 13);
  assert.equal(semi.rate, 16);
  assert.equal(full.rate, 0);
});

test('calculator exposes exactly four operating models and five requested sites', () => {
  for (const mode of ['standard', 'fti', 'semi', 'full']) assert.match(html, new RegExp('data-mode="' + mode + '"'));
  assert.doesNotMatch(html, /data-mode="local"/);
  assert.deepEqual(Object.keys(engine.SITE_RULES).sort(), ['AR', 'BR', 'CL', 'CO', 'MX']);
  assert.match(html, /id="firstLegCny"/);
  assert.match(html, /buyerShippingRateKey='meli-buyer-shipping-rate-cards-v1'/);
  assert.match(html, /国内交运运价表由普通跨境、FTI、半托管、全托管四种模式及五个站点共用/);
});

test('multi-site and batch tools no longer use consumer Cainiao last-mile rate tables', () => {
  const multi = html.match(/function computeMultiSiteComparison\(\) \{([\s\S]*?)\n\}\n\nfunction renderMultiSiteComparison/);
  const batch = html.match(/function runBatchSkuPricing\(\) \{([\s\S]*?)\n\}\n\nfunction exportBatchCsv/);
  assert.ok(multi && batch);
  assert.doesNotMatch(multi[1], /packageQuote\(/);
  assert.doesNotMatch(batch[1], /officialFreightData|resolveWeightTier/);
  assert.match(batch[1], /global_net_proceeds/);
});

test('net-proceeds result displays the seller discount amount and actual platform fee components', () => {
  assert.match(html, /text\('discountAmount',usd\(revDiscUsd\)\)/);
  assert.match(html, /text\('commissionOut',usd\(netReverse\.commissionUsd\)\)/);
  assert.match(html, /text\('fixedOut',usd\(netReverse\.fixedFeeUsd\)\)/);
  assert.match(html, /平台费用明细 shipping_cost/);
  assert.match(html, /卖家承担活动折扣\(/);
});

test('Dongguan domestic handoff rate card is shared by all four models and five sites', () => {
  assert.match(html, /return \{site, key:'domestic-shipping'\}/);
  assert.match(html, /weightRateCards\[ctx\.key\]/);
  assert.match(html, /国内交运运价表由普通跨境、FTI、半托管、全托管四种模式及五个站点共用/);
  assert.match(html, /const firstLegCny = optNumber\('firstLegCny', 0\)/);
  const multi = html.match(/function computeMultiSiteComparison\(\) \{([\s\S]*?)\n\}\n\nfunction renderMultiSiteComparison/);
  const batch = html.match(/function runBatchSkuPricing\(\) \{([\s\S]*?)\n\}\n\nfunction exportBatchCsv/);
  assert.ok(multi && batch);
  assert.match(multi[1], /weightRateCards\['domestic-shipping'\]/);
  assert.match(batch[1], /weightRateCards\['domestic-shipping'\]/);
});

test('official public category lookup covers standard, FTI and semi-managed models', () => {
  assert.match(html, /const lookupEligible = \['standard','fti','semi'\]\.includes\(mode\)/);
  assert.match(html, /hasExactRate=existing && \(existing\.source==='custom'\|\|existing\.source==='live'\)/);
  assert.match(html, /FTI 合同\/半托管实际扣点以店铺后台为准/);
});

test('batch net pricing requires per-SKU net proceeds and platform shipping cost', () => {
  const batch = html.match(/function runBatchSkuPricing\(\) \{([\s\S]*?)\n\}\n\nfunction exportBatchCsv/);
  assert.ok(batch);
  assert.match(batch[1], /const netPricing=fullManaged\|\|\$\('pricingBasis'\)\?\.value==='net'/);
  assert.match(batch[1], /parts\[8\]/);
  assert.match(batch[1], /parts\[9\]/);
  assert.match(batch[1], /shipping_cost/);
});

test('batch calculator accepts a real 0% commission and validates partial dimensions', () => {
  assert.match(html, /commissionRaw===''\?\(commInfo\?\.rate\?\?defaultCommissionForMode\(mode\)\):Number\(commissionRaw\)/);
  assert.match(html, /parts\[6\]!==undefined&&parts\[6\]!==''\?Number\(parts\[6\]\):defaultComm/);
  assert.match(html, /长、宽、高必须全部填写，或全部留空/);
});

test('full-managed economics use global_net_proceeds without re-deducting marketplace fees or tail shipping', () => {
  assert.match(html, /当前\/目标供货净收益 global_net_proceeds/);
  assert.match(html, /const commission = full \? 0 : rawCommission/);
  assert.match(html, /hide\('buyerShippingInputField',fullyManaged\)/);
  assert.match(html, /publishedNetIncrease/);
  const multi = html.match(/function computeMultiSiteComparison\(\) \{([\s\S]*?)\n\}\n\nfunction renderMultiSiteComparison/);
  const batch = html.match(/function runBatchSkuPricing\(\) \{([\s\S]*?)\n\}\n\nfunction exportBatchCsv/);
  assert.ok(multi && batch);
  assert.match(multi[1], /computeUnitEconomics/);
  assert.match(batch[1], /computeUnitEconomics/);
  assert.match(batch[1], /global_net_proceeds/);
  const unit = engine.computeUnitEconomics({
    salePrice: 100, costUsd: 20, commissionPct: 0, fixedFeeUsd: 0,
    shippingUsd: 0, storageUsd: 0, taxRatePct: 10, withholdingUsd: 2,
    otherFixedUsd: 3, returnLossUsd: 5, nonAdVarPct: 5
  });
  assert.equal(unit.preAdProfit, 55);
  assert.equal(unit.preAdMargin, 0.55);
  assert.equal(unit.breakEvenRoas, 100 / 55);
});

test('main, batch and multi-site calculations use the same Dongguan handoff rate card', () => {
  assert.match(html, /weightRateCards\[freightContext\(\)\.key\]/);
  assert.match(html, /weightRateCards\[ctx\.key\]/);
  const multi = html.match(/function computeMultiSiteComparison\(\) \{([\s\S]*?)\n\}\n\nfunction renderMultiSiteComparison/);
  const batch = html.match(/function runBatchSkuPricing\(\) \{([\s\S]*?)\n\}\n\nfunction exportBatchCsv/);
  assert.ok(multi && batch);
  assert.match(multi[1], /weightRateCards\['domestic-shipping'\]/);
  assert.match(batch[1], /weightRateCards\['domestic-shipping'\]/);
});

test('full-managed batch input and export do not imply seller-paid marketplace tail freight', () => {
  assert.match(html, /全托管只需填写第 9 列，不重复扣平台佣金和尾程配送费/);
  assert.match(html, /fullManaged\?'平台管理':usd\(r\.shippingUsd\)/);
  assert.match(html, /mode==='full'\?'平台管理':r\.shippingUsd\.toFixed\(2\)/);
  assert.match(html, /mode==='full'\?'已含净收益':r\.commPct\.toFixed\(1\)/);
  assert.match(html, /平台尾程\/履约/);
});

test('page script boots cleanly without TDZ/null errors and initializes activation gate', async () => {
  const mainScript = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const ids = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map(m => m[1]));
  const elemMap = new Map();
  function makeEl(id = '', tag = 'div') {
    return {
      id, tagName: tag.toUpperCase(), _val: '',
      get value() { return this._val; }, set value(v) { this._val = v == null ? '' : String(v); },
      textContent: '', innerHTML: '', hidden: false, disabled: false, checked: false, open: false,
      className: '', href: '', title: '', dataset: {}, style: {}, validity: { valid: true },
      selectedOptions: [{ textContent: '墨西哥' }], options: [],
      get valueAsNumber() { const n = Number(this._val); return this._val === '' ? NaN : n; },
      classList: { _s: new Set(), add(...a){a.forEach(x=>this._s.add(x));}, remove(...a){a.forEach(x=>this._s.delete(x));}, toggle(x,f){f?this._s.add(x):this._s.delete(x);}, contains(x){return this._s.has(x);} },
      addEventListener() {}, removeEventListener() {}, setAttribute(k,v){this[k]=v;}, getAttribute(k){return this[k]??null;},
      focus(){}, click(){}, append(){}, replaceChildren(){}, after(){}, add(){}, closest(){return makeEl();},
      querySelector(){return makeEl();}, querySelectorAll(){return [];},
      getBoundingClientRect(){return {left:0,right:100,top:0,bottom:100};},
      parentElement: { after(){}, classList:{toggle(){},add(){},remove(){}} }
    };
  }
  for (const id of ids) elemMap.set(id, makeEl(id));
  for (const [k, v] of Object.entries({
    site: 'MX', fulfillment: 'direct', pricingBasis: 'net', goalType: 'amount',
    weightRule: 'mx', catPlan: 'Classic', commissionMode: 'manual', fixedMode: 'official',
    thresholdBasis: 'sale', globalRateMode: 'apply', bridgeFixedMode: 'official',
    bridgeFreight: 'cainiao', adInputMode: 'budget', published: 'draft',
    singleBand: 'unknown', freightMode: 'single', buyerShippingUse: 'manual',
    buyerShippingCurrency: 'USD', weightRateRule: 'dim', weightRateBoundary: 'inclusive'
  })) {
    if (elemMap.has(k)) elemMap.get(k).value = v;
  }
  let accessFetchCalled = false;
  const store = new Map();
  const sb = {
    console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, JSON, RegExp, Error, Promise,
    Intl, URL, Blob, Uint8Array, parseFloat, parseInt, isFinite, isNaN,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    matchMedia: () => ({ matches: false }),
    crypto: { randomUUID: () => 'u', getRandomValues: arr => arr.fill(0xab) },
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    Option: function(t, v) { return { textContent: t, value: v }; },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k,v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    location: { origin: 'https://shendong602-dev.github.io', hash: '#calculator', href: 'https://shendong602-dev.github.io/roas-calculator-pro-/mercado-libre/' },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: async (url) => {
      if (String(url).includes('lotmi-access')) accessFetchCalled = true;
      return { ok: true, status: 200, text: async () => JSON.stringify({ activated: false, remaining: 3 }), json: async () => ({ activated: false, remaining: 3 }) };
    },
    AbortSignal: { timeout: () => ({}) },
    document: {
      body: makeEl('body', 'body'),
      getElementById: id => elemMap.get(id) ?? null,
      querySelector: sel => { const m = sel.match(/\[data-mode="([^"]+)"\]/); return m ? { textContent: m[1] } : makeEl(); },
      querySelectorAll: () => [], createElement: t => makeEl('', t), addEventListener() {}
    },
    window: { addEventListener() {}, location: { origin: 'https://shendong602-dev.github.io', hash: '#calculator' } }
  };
  sb.globalThis = sb; sb.self = sb;
  vm.createContext(sb);
  vm.runInContext(mainScript, sb);
  await new Promise(r => setImmediate(r));
  assert.equal(accessFetchCalled, true, 'Activation gate must initialize and call lotmi-access on page load');
  assert.equal(elemMap.get('gateTrialBtn').disabled, false, 'Trial button must enable once remaining trials are returned');
  assert.equal(elemMap.get('gateRedeemBtn').disabled, false, 'Activation redeem button must remain enabled');
});


test('batch and five-site forward pricing include seller tax, withholding and variable cost rates', () => {
  const multi = html.match(/function computeMultiSiteComparison\\(\\) \\{([\\s\\S]*?)\\n\\}\\n\\nfunction renderMultiSiteComparison/);
  const batch = html.match(/function runBatchSkuPricing\\(\\) \\{([\\s\\S]*?)\\n\\}\\n\\nfunction exportBatchCsv/);
  assert.ok(multi && batch);
  for (const [name, source] of [['multi-site', multi[1]], ['batch', batch[1]]]) {
    assert.ok(source.includes('withholdingUsd'), name + ' solver must include withholding');
    assert.ok(source.includes('retained:1-commPct/100-taxRatePct/100-nonAdVarPct/100'), name + ' solver must include percentage costs');
    assert.ok(source.includes('taxRatePct,withholdingUsd'), name + ' profit must include tax and withholding');
    assert.ok(source.includes('nonAdVarPct'), name + ' profit must include variable costs');
  }
});

test('net-proceeds multi-site and batch profit include seller-side tax and variable costs not already in platform settlement', () => {
  const multi = html.match(/function computeMultiSiteComparison\\(\\) \\{([\\s\\S]*?)\\n\\}\\n\\nfunction renderMultiSiteComparison/);
  const batch = html.match(/function runBatchSkuPricing\\(\\) \\{([\\s\\S]*?)\\n\\}\\n\\nfunction exportBatchCsv/);
  assert.ok(multi && batch);
  assert.ok(multi[1].includes('otherFixedUsd:otherFixed+(rev.miscUsd||0),returnLossUsd:returnLoss,nonAdVarPct'));
  assert.ok(batch[1].includes('otherFixedUsd:otherFixed+miscUsd,returnLossUsd:returnLoss,nonAdVarPct'));
});
