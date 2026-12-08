import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../mercado-libre/index.html', import.meta.url), 'utf8');

// 1. Verify full main <script> parses without syntax errors
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
assert.ok(scripts.length >= 1, 'Expected at least one executable <script> block');
scripts.forEach((s, i) => new vm.Script(s, { filename: `mercado-libre/index.html#script${i}` }));

// 2. Extract exact MeliCalcEngine from production HTML
const engineMatch = scripts[0].match(/\/\* MELI_ENGINE_START \*\/([\s\S]*?)\/\* MELI_ENGINE_END \*\//);
assert.ok(engineMatch, 'MeliCalcEngine markers must exist in mercado-libre/index.html');
const ctx = {};
vm.runInNewContext(engineMatch[1] + '\nthis.MeliCalcEngine = MeliCalcEngine;', ctx);
const E = ctx.MeliCalcEngine;

const near = (a, b, eps = 1e-4, msg = '') => {
  assert.ok(Math.abs(a - b) <= eps, `${msg}: expected ${a} ≈ ${b} (diff ${Math.abs(a - b)})`);
};

// Test 1: Multi-site rules differentiation (MX, BR, CL, CO, AR, UY)
assert.equal(E.SITE_RULES.MX.currency, 'MXN');
assert.equal(E.SITE_RULES.MX.threshold, 299);
assert.equal(E.SITE_RULES.MX.fee, 33);
assert.equal(E.SITE_RULES.BR.currency, 'BRL');
assert.equal(E.SITE_RULES.BR.threshold, 79);
assert.equal(E.SITE_RULES.BR.fee, 9.6);
assert.equal(E.SITE_RULES.BR.classicRate, 12.5);
assert.equal(E.SITE_RULES.BR.premiumRate, 16.5);
assert.equal(E.SITE_RULES.CL.currency, 'CLP');
assert.equal(E.SITE_RULES.CL.threshold, 15650);
assert.equal(E.SITE_RULES.CL.fee, 1650);
assert.equal(E.SITE_RULES.CO.currency, 'COP');
assert.equal(E.SITE_RULES.CO.threshold, 60000);
assert.equal(E.SITE_RULES.CO.fee, 7200);
assert.equal(E.SITE_RULES.AR.directMin, 13);
assert.equal(E.SITE_RULES.AR.fee, undefined);
assert.equal(E.SITE_RULES.UY.currency, 'UYU');
assert.equal(E.SITE_RULES.UY.fee, undefined);

// Test 2: Unit Economics & Break-even ROAS / ACOS (Mexico Standard example)
// Sale price = 24.90 * 0.95 = 23.66 USD
// Cost = (45 + 5) / 7.15 = 6.993007 USD
// Commission 16% = 3.7856 USD, Fixed = 0, Shipping = 4.80, Tax = 0, Other = 0
const unitMX = E.computeUnitEconomics({
  salePrice: 23.66,
  costUsd: 50 / 7.15,
  commissionPct: 16,
  fixedFeeUsd: 0,
  shippingUsd: 4.8,
  storageUsd: 0,
  taxRatePct: 0,
  withholdingUsd: 0,
  otherFixedUsd: 0,
  nonAdVarPct: 0,
  goalType: 'amount',
  goalValue: 4
});
const expectedPreAdProfit = 23.66 - (50 / 7.15) - (23.66 * 0.16) - 4.8;
near(unitMX.preAdProfit, expectedPreAdProfit, 1e-6, 'MX preAdProfit');
near(unitMX.preAdMargin, expectedPreAdProfit / 23.66, 1e-6, 'MX preAdMargin');
near(unitMX.breakEvenAcos, (expectedPreAdProfit / 23.66) * 100, 1e-4, 'MX BE ACOS');
near(unitMX.breakEvenRoas, 23.66 / expectedPreAdProfit, 1e-4, 'MX BE ROAS');
near(unitMX.breakEvenRoas * (unitMX.breakEvenAcos / 100), 1, 1e-6, 'BE_ROAS * BE_ACOS = 1');
near(unitMX.allowableAdPerUnit, expectedPreAdProfit - 4, 1e-6, 'Allowable ad/unit');
near(unitMX.targetRoas, 23.66 / (expectedPreAdProfit - 4), 1e-4, 'Target ROAS');

// Test 3: Tax Rate % + Withholding USD accuracy
const unitTax = E.computeUnitEconomics({
  salePrice: 100,
  costUsd: 30,
  commissionPct: 15,
  fixedFeeUsd: 2,
  shippingUsd: 10,
  storageUsd: 1,
  taxRatePct: 16,
  withholdingUsd: 2,
  otherFixedUsd: 1,
  nonAdVarPct: 3,
  goalType: 'margin',
  goalValue: 10
});
// Total cost = 30 + 15 + 2 + 10 + 1 + (16 + 2) + (1 + 3) = 80 -> preAdProfit = 20, margin = 20%
near(unitTax.taxTotalUsd, 18, 1e-6, 'Tax total');
near(unitTax.preAdProfit, 20, 1e-6, 'Pre-ad profit with tax');
near(unitTax.breakEvenAcos, 20, 1e-6, 'BE ACOS 20%');
near(unitTax.breakEvenRoas, 5, 1e-6, 'BE ROAS 5.0');
near(unitTax.targetAcos, 10, 1e-6, 'Target ACOS 10% for 10% target margin');
near(unitTax.targetRoas, 10, 1e-6, 'Target ROAS 10.0 for 10% target margin');

// Test 4: Ad Metrics (Budget mode, 50% ad share, CPC/CVR funnel)
const adBudget = E.computeAdMetrics(unitTax, {
  mode: 'budget',
  adSpend: 200,
  adRoas: 5,
  adSharePct: 50,
  cpc: 0.25,
  cvr: 5
});
// adSales = 1000, totalSales = 2000, organicSales = 1000
// ACOS = 20%, TACOS = 10%, totalOrders = 20, adOrders = 10
// totalCampaignProfit = 20 * 20 - 200 = 200 (10% blended net margin!)
near(adBudget.adSales, 1000, 1e-6, 'Ad sales');
near(adBudget.totalSales, 2000, 1e-6, 'Total sales');
near(adBudget.organicSales, 1000, 1e-6, 'Organic sales');
near(adBudget.acos, 20, 1e-6, 'ACOS');
near(adBudget.tacos, 10, 1e-6, 'TACOS');
near(adBudget.beRoasAdOnly, 5, 1e-6, 'Ad-only BE ROAS');
near(adBudget.beRoasBlended, 2.5, 1e-6, 'Blended BE ROAS (50% share)');
near(adBudget.totalCampaignProfit, 200, 1e-6, 'Campaign total profit');
near(adBudget.postAdUnitProfitAdOnly, 0, 1e-6, 'Ad-only unit profit at BE ROAS');
near(adBudget.postAdUnitProfitBlended, 10, 1e-6, 'Blended unit profit');
near(adBudget.funnelCpa, 5, 1e-6, 'Funnel CPA = 0.25 / 0.05');
near(adBudget.funnelRoas, 20, 1e-6, 'Funnel ROAS = 100 / 5');
assert.equal(adBudget.health, 'good');

// Test 5: Actual Mode identity check
const adActual = E.computeAdMetrics(unitTax, {
  mode: 'actual',
  adSpend: 250,
  adSales: 1000,
  adSharePct: 100
});
near(adActual.roas, 4, 1e-6, 'Actual ROAS');
near(adActual.acos, 25, 1e-6, 'Actual ACOS');
near(adActual.tacos, 25, 1e-6, 'Actual TACOS');
near(adActual.totalCampaignProfit, -50, 1e-6, 'Loss when ROAS < BE_ROAS');
assert.equal(adActual.health, 'bad');

// Test 6: Reverse Target Profit Solver (feasible & infeasible)
const revOk = E.reverseSolveBudget(unitTax, adBudget, 1000);
assert.equal(revOk.feasible, true);
near(revOk.netMarginPct, 10, 1e-6, 'Reverse net margin');
near(revOk.reqTotalSales, 10000, 1e-6, 'Required total sales');
near(revOk.reqAdSales, 5000, 1e-6, 'Required ad sales');
near(revOk.reqBudget, 1000, 1e-6, 'Required ad budget');
assert.equal(revOk.reqUnits, 100);

const revFail = E.reverseSolveBudget(unitTax, adActual, 1000);
assert.equal(revFail.feasible, false);

// Test 7: Budget Simulation & ROAS Scenario Simulation
const simB = E.simulateBudgets(unitTax, adBudget);
assert.equal(simB.length, 5);
near(simB[0].totalProfit, 100, 1e-6, '0.5x budget profit');
near(simB[2].totalProfit, 200, 1e-6, '1.0x budget profit');
near(simB[4].totalProfit, 400, 1e-6, '2.0x budget profit');

const simR = E.simulateRoasScenarios(unitTax, adBudget);
assert.equal(simR.length, 5);
// Index 1 is 综合盈亏平衡 -> totalProfit must be exactly 0!
near(simR[1].totalProfit, 0, 1e-6, 'Break-even ROAS scenario must yield $0 profit');
assert.ok(simR[0].totalProfit < 0, 'Below break-even scenario must be negative');
assert.ok(simR[4].totalProfit > simR[2].totalProfit, 'Optimized ROAS scenario must beat current');

// Test 8: Negative pre-ad margin guardrail
const unitLoss = E.computeUnitEconomics({ salePrice: 10, costUsd: 9, commissionPct: 16, shippingUsd: 2 });
assert.equal(unitLoss.breakEvenRoas, null);
assert.equal(unitLoss.breakEvenAcos, null);
const adLoss = E.computeAdMetrics(unitLoss, { mode: 'budget', adSpend: 50, adRoas: 5, adSharePct: 100 });
assert.equal(adLoss.health, 'bad');

console.log('ALL 8 TEST SUITES PASSED (100% deterministic formulas verified).');

// Test 9: Official package volume formula and inclusive freight-tier boundaries.
const sampleRows = [[50, 2.05, 4.8], [100, 2.16, 5.1], [250, 3.6, 7.95], [300, 3.85, 8.35], [null, 212.95, 212.95]];
const tGramsOnly = E.resolveWeightTier(sampleRows, 220, [null, null, null], null);
assert.equal(tGramsOnly.basis, 'actual_only');
assert.equal(tGramsOnly.upper, 250);
near(tGramsOnly.low, 3.6, 1e-6, 'Grams-only low tier');
near(tGramsOnly.high, 7.95, 1e-6, 'Grams-only high tier');
assert.equal(tGramsOnly.next[0], 300);

// Official package formula: L*W*H / 5000 = kg, converted to grams.
const tVol = E.resolveWeightTier(sampleRows, 220, [20, 15, 10], null);
assert.equal(tVol.basis, 'volumetric');
near(tVol.weight, 600, 1e-6, 'Official volumetric weight');
assert.equal(tVol.upper, null);

// Exactly 250 g belongs to the <=250 g row, not the next row.
const tEdge = E.resolveWeightTier(sampleRows, 250, [10, 10, 10], null);
assert.equal(tEdge.atEdge, true);
near(tEdge.low, 3.6, 1e-6, 'Exact-boundary low freight');
near(tEdge.high, 7.95, 1e-6, 'Exact-boundary high freight');
assert.equal(E.resolveWeightTier(sampleRows, 220, [2, 10, 10], null), null, 'Reject any package edge below 3 cm');
assert.equal(E.resolveWeightTier(sampleRows, 40, [10, 10, 10], null), null, 'Reject actual package weight below 50 g');

// Test 10: Site official tax reference presets & country slugs
for (const code of ['MX', 'BR', 'CL', 'CO', 'AR', 'UY']) {
  assert.ok(E.SITE_RULES[code].countrySlug, `${code} countrySlug`);
  assert.ok(Number.isFinite(E.SITE_RULES[code].refTaxPct) && E.SITE_RULES[code].refTaxPct > 0, `${code} refTaxPct`);
}
console.log('ALL 10 TEST SUITES PASSED (including upfront weight-tier & multi-site tax presets).');

// Test 11: Multi-Store-Type Category Commission Resolution (standard, FTI, local, semi, full, custom override)
const cStdMX = E.resolveCategoryCommission({ mode: 'standard', site: 'MX', fulfillment: 'direct', plan: 'Classic', rootCategory: 'Electronics, Audio and Video' });
near(cStdMX.rate, 15.5, 1e-6, 'MX Standard Electronics Classic');

const cStdBR = E.resolveCategoryCommission({ mode: 'standard', site: 'BR', fulfillment: 'direct', plan: 'Premium', rootCategory: 'Electronics, Audio and Video' });
near(cStdBR.rate, 16.5, 1e-6, 'BR Official CBT Premium 16.5%');

const cFtiMX = E.resolveCategoryCommission({ mode: 'fti', site: 'MX', fulfillment: 'direct', plan: 'Classic', rootCategory: 'Electronics, Audio and Video', ftiDiscountPct: 2.5 });
near(cFtiMX.rate, 13.0, 1e-6, 'MX FTI with 2.5% discount');

const cLocalMX = E.resolveCategoryCommission({ mode: 'local', site: 'MX', fulfillment: 'direct', plan: 'Classic', rootCategory: 'Electronics, Audio and Video' });
near(cLocalMX.rate, 14.0, 1e-6, 'MX Local store Classic reference');

const cFull = E.resolveCategoryCommission({ mode: 'full', site: 'MX', fulfillment: 'direct', plan: 'Classic', rootCategory: 'Electronics, Audio and Video' });
assert.equal(cFull.rate, 0);

const cCustom = E.resolveCategoryCommission({ mode: 'standard', site: 'MX', fulfillment: 'direct', plan: 'Classic', rootCategory: 'Electronics, Audio and Video', customRate: 13.8 });
near(cCustom.rate, 13.8, 1e-6, 'Custom store override takes highest priority');

// Test 12: Domain Discovery -> CBT Category Matcher & Excel Bulk Parser
const miniCat = [['CBT3518', 'CBT-HEADPHONES', 'Electronics › Headphones'], ['CBT417706', 'CBT-SMARTWATCHES', 'Cell Phones › Smartwatches']];
const matched = E.matchDomainToCbt('MLM-HEADPHONES', miniCat);
assert.equal(matched[0], 'CBT3518');

const bulkParsed = E.parseCommissionBulk('MX\t普通\tCBT3518\tClassic\t15.5\nBR\tFTI\tCBT417706\tPremium\t14.5\nCBT3518\tPremium\t19.5', 'standard', 'MX', 'direct');
assert.equal(bulkParsed.length, 3);
assert.equal(bulkParsed[0].site, 'MX');
assert.equal(bulkParsed[0].mode, 'standard');
near(bulkParsed[0].rate, 15.5, 1e-6, 'Bulk row 1');
assert.equal(bulkParsed[1].site, 'BR');
assert.equal(bulkParsed[1].mode, 'fti');
near(bulkParsed[1].rate, 14.5, 1e-6, 'Bulk row 2');
near(bulkParsed[2].rate, 19.5, 1e-6, 'Bulk row 3 (3-col shorthand)');

console.log('ALL 12 TEST SUITES PASSED (including store-type commissions, domain predictor & Excel bulk import).');

// Test 13: Net Proceeds -> Auto Reverse Listing Price (MX high-freight band & low-price fixed fee band)
const revHigh = E.reverseNetToListingPrice({
  netProceeds: 12.5,
  commissionPct: 16,
  discountPct: 0,
  localRate: 19.6817,
  minUsd: 3,
  useOfficialFee: true,
  feeThresholdLocal: 299,
  feeAmountLocal: 33,
  usePairedFreight: true,
  freightGateLocal: 299,
  lowFreightUsd: 3.85,
  highFreightUsd: 8.35
});
assert.ok(revHigh && revHigh.salePrice > 0);
// High band check: (12.5 + 8.35) / 0.84 = 24.8214 -> ceil2 = 24.83 USD (> 299/19.6817 = 15.19 USD, so high freight applies & fixed fee = 0!)
near(revHigh.salePrice, 24.83, 1e-6, 'MX Net $12.50 -> Reverse Listing Price $24.83');
assert.equal(revHigh.fixedFeeUsd, 0);
near(revHigh.shippingUsd, 8.35, 1e-6, 'High freight tier applied');
assert.ok(revHigh.achievedNet >= 12.5 - 1e-6, 'Achieved net must cover target net');

// Test 14: Low-price band where both low fixed fee (33 MXN) and low freight ($3.85) apply, plus 10% seller discount
const revLow = E.reverseNetToListingPrice({
  netProceeds: 5.0,
  commissionPct: 16,
  discountPct: 10,
  localRate: 20,
  minUsd: 3,
  useOfficialFee: true,
  feeThresholdLocal: 299,
  feeAmountLocal: 33, // 1.65 USD
  usePairedFreight: true,
  freightGateLocal: 299,
  lowFreightUsd: 3.85,
  highFreightUsd: 8.35
});
// (5.0 + 1.65 + 3.85) / 0.84 = 12.50 USD (< 299/20 = 14.95 USD!) -> listingPrice with 10% discount = ceil2(12.50 / 0.9) = 13.89 USD
near(revLow.salePrice, 12.5, 1e-6, 'MX low-band checkout price');
near(revLow.listingPrice, 13.89, 1e-6, 'MX low-band pre-discount listing price');
near(revLow.fixedFeeUsd, 1.65, 1e-6, 'Low fixed fee 33 MXN / 20 = $1.65');
near(revLow.shippingUsd, 3.85, 1e-6, 'Low freight $3.85');
assert.ok(revLow.achievedNet >= 5.0 - 1e-6, 'Low-band achieved net >= 5.0');

console.log('ALL 14 TEST SUITES PASSED (including Net Proceeds -> Auto Reverse Listing Price across fee/freight bands).');

// Test 15: User screenshot regression (MX, cost=¥20, inbound=0, fx=6.673478, net=$20, comm=16%, freight=$10.11)
const revShot = E.reverseNetToListingPrice({
  netProceeds: 20,
  commissionPct: 16,
  discountPct: 0,
  localRate: 19.681736,
  minUsd: 3,
  useOfficialFee: true,
  feeThresholdLocal: 299,
  feeAmountLocal: 33,
  usePairedFreight: false,
  flatFreightUsd: 10.11
});
// (20 + 10.11) / 0.84 = 35.8452 -> 35.85 USD
near(revShot.salePrice, 35.85, 1e-6, 'Screenshot reverse listing price $35.85');
near(revShot.commissionUsd, 35.85 * 0.16, 1e-4, 'Screenshot commission $5.736');
const unitShot = E.computeUnitEconomics({
  salePrice: revShot.salePrice,
  costUsd: 20 / 6.673478,
  commissionPct: 16,
  fixedFeeUsd: revShot.fixedFeeUsd,
  shippingUsd: revShot.shippingUsd
});
near(unitShot.preAdProfit, 35.85 - (20 / 6.673478) - 35.85 * 0.16 - 10.11, 1e-4, 'Screenshot unit profit ~$17.00');
near(unitShot.breakEvenRoas, revShot.salePrice / unitShot.preAdProfit, 1e-4, 'Screenshot BE ROAS ~2.11x');
console.log('ALL 15 TEST SUITES PASSED (including blank-inbound net-reverse screenshot regression).');

// Test 16: Independent per-store-type default commissions (standard / FTI / semi / full / local)
const storePrefs = { defaultCommission: 16, ftiCommission: 13, semiCommission: 12, localCommission: 14 };
assert.equal(E.getStoreDefaultCommission('standard', storePrefs), 16);
assert.equal(E.getStoreDefaultCommission('fti', storePrefs), 13);
assert.equal(E.getStoreDefaultCommission('semi', storePrefs), 12);
assert.equal(E.getStoreDefaultCommission('full', storePrefs), 0);
assert.equal(E.getStoreDefaultCommission('local', storePrefs), 14);
console.log('ALL 16 TEST SUITES PASSED (including independent per-store-type default commissions).');


// Test 17: Direct-ship Net Proceeds fee transparency and safe freight guardrails.
assert.ok(html.includes('id="officialFeePanel"'), 'Direct-ship net mode must expose fee provenance');
assert.ok(html.includes('平台结算到账额 · USD'), 'Net Proceeds input must be labelled explicitly');
assert.ok(html.includes('requiresOfficialDtcFreight'), 'Direct-ship net reverse must require a valid official freight tier');
const feeProxy = fs.readFileSync(new URL('../supabase/functions/meli-category-fees/index.ts', import.meta.url), 'utf8');
assert.ok(feeProxy.includes('new Set(["MLM", "MLB", "MLC", "MCO", "MLA"])'), 'Category-fee proxy must accept Brazil MLB');
console.log('ALL 17 TEST SUITES PASSED (including official fee provenance, DTC freight guardrails and Brazil category lookup).');


// Test 18: China-direct freight row, inclusive boundaries, and official package validation.
assert.ok(html.includes('长×宽×高÷5000'), 'The page must use the official package-volume divisor');
assert.ok(!html.includes('长×宽×高÷6000'), 'The old unsupported 6000 divisor must be removed from official flow');
const freightStart = html.indexOf('const officialFreightData=');
const freightEnd = html.indexOf(';', freightStart) + 1;
assert.ok(freightStart >= 0 && freightEnd > freightStart, 'Official freight tables must remain embedded in the page');
const freightContext = {};
vm.runInNewContext('this.data = (' + html.slice(freightStart + 'const officialFreightData='.length, freightEnd - 1) + ');', freightContext);
const br500 = freightContext.data.BR.rows.find(row => row[0] === 500);
const br550 = freightContext.data.BR.rows.find(row => row[0] === 550);
near(br500[1], 5.08, 1e-6, 'BR <=500g low rate');
near(br500[2], 11.52, 1e-6, 'BR <=500g high rate');
near(br550[1], 5.47, 1e-6, 'BR <=550g low rate');
near(br550[2], 11.73, 1e-6, 'BR <=550g high rate');

const packageStart = html.indexOf('function packageQuote(site){');
const packageEnd = html.indexOf(String.fromCharCode(10) + 'function netRateEstimate', packageStart);
assert.ok(packageStart >= 0 && packageEnd > packageStart, 'Production packageQuote must be extractable');
const packageCode = html.slice(packageStart, packageEnd);
let packageInputs = { grams: 500, length: 10, width: 10, height: 10, weightRule: 'mx', divisor: null, bill: null };
const makePackageContext = () => ({
  officialFreightData: freightContext.data,
  rules: { BR: { siteId: 'MLB' } },
  number: id => packageInputs[id] == null ? null : packageInputs[id],
  $: id => id === 'weightRule' ? { value: packageInputs.weightRule } :
    null,
  usd: value => '$' + Number(value).toFixed(2)
});
const packageContext = makePackageContext(null);
vm.runInNewContext(packageCode + String.fromCharCode(10) + 'this.packageQuote = packageQuote;', packageContext);
const br500Quote = packageContext.packageQuote('BR');
assert.equal(br500Quote.upper, 500);
near(br500Quote.low, 5.08, 1e-6, 'Displayed BR 500g pill low rate');
near(br500Quote.high, 11.52, 1e-6, 'Displayed BR 500g pill high rate');
assert.equal(br500Quote.next[0], 550);

packageInputs.grams = 550;
const br550Quote = packageContext.packageQuote('BR');
assert.equal(br550Quote.upper, 550);
near(br550Quote.low, 5.47, 1e-6, 'Displayed BR 550g pill low rate');
near(br550Quote.high, 11.73, 1e-6, 'Displayed BR 550g pill high rate');

packageInputs.grams = 40;
assert.ok(packageContext.packageQuote('BR').error.includes('50 g'));
packageInputs.grams = 500;
packageInputs.length = 2;
assert.ok(packageContext.packageQuote('BR').error.includes('3 cm'));
packageInputs.length = 3;
packageInputs.width = 3;
packageInputs.height = 3;
assert.ok(packageContext.packageQuote('BR').error.includes('0.02'));
console.log('ALL 18 TEST SUITES PASSED (exact BR freight tier and official volume validation).');

// Test 19: Every China-direct target country must retain its own official rate table.
const countryTableStart = html.indexOf('const officialFreightData=');
const countryTableEnd = html.indexOf(';', countryTableStart) + 1;
const allCountryTablesContext = {};
vm.runInNewContext('this.data = (' + html.slice(countryTableStart + 'const officialFreightData='.length, countryTableEnd - 1) + ');', allCountryTablesContext);
for (const code of ['MX', 'BR', 'CL', 'CO', 'AR']) {
  const card = allCountryTablesContext.data[code];
  assert.ok(card && card.id && Array.isArray(card.rows) && card.rows.length > 0, code + ' must have its own published China-direct rate table');
  const limits = card.rows.map(row => row[0]).filter(Number.isFinite);
  assert.ok(limits.length > 0, code + ' must expose weight bands');
  for (let i = 1; i < limits.length; i++) assert.ok(limits[i] > limits[i - 1], code + ' weight bands must be strictly increasing');
  const quote = E.resolveWeightTier(card.rows, 220, [20, 15, 10], null);
  assert.equal(quote.basis, 'volumetric', code + ' must use official volumetric weight when it exceeds actual weight');
  near(quote.weight, 600, 1e-6, code + ' volumetric weight uses L×W×H/5000');
}
assert.ok(html.includes('id="officialFeeShippingLabel"'), 'Freight provenance must be visible in the reverse-price breakdown');
assert.ok(html.includes('if(!card||!Array.isArray(card.rows)||!card.rows.length)return {card,error:'), 'Sites without a published official China-direct rate card must fail safely instead of borrowing another country rate');
assert.ok(html.includes('美客多官方 Direct-to-Consumer 目前支持墨西哥、巴西、智利、哥伦比亚和阿根廷，暂不支持乌拉圭站'), 'Uruguay must be identified as unsupported for official DTC shipping');
console.log('ALL 19 TEST SUITES PASSED (MX/BR/CL/CO/AR country tables and official volumetric weight).');


// Test 20: Expected return loss must reduce pre-ad and post-ad profit.
assert.ok(!html.includes('id="meliApiPanel"'), 'Manual calculator must not expose a Mercado Libre account/API connection panel');
assert.ok(!html.includes('id="meliAdsApiPanel"'), 'Manual calculator must not expose connected Product Ads synchronization');
assert.ok(!html.includes('MELI_ACCOUNT_ENDPOINT'), 'Manual calculator must not call a connected account backend');
assert.ok(!html.includes('mercadolibre.com/authorization'), 'Manual calculator must not initiate Mercado Libre OAuth');
assert.ok(html.includes('id="discount"'), 'Seller-funded activity discount simulation must remain available');
assert.ok(html.includes('id="adSpend"'), 'Manual advertising spend input must remain available');
assert.ok(html.includes('id="returnRatePct"'), 'Calculator must expose a return-rate input');
assert.ok(html.includes('id="returnLossPerReturn"'), 'Calculator must expose an optional per-return unrecoverable loss override');
assert.ok(html.includes('id="returnLossOut"'), 'Calculator must show expected return loss in the fee breakdown');
assert.ok(html.includes('returnLossPerReturn * returnRatePct / 100'), 'Return rate must be converted into expected loss per order');
assert.ok(html.includes("returnRateInput === '' ? 0 : number('returnRatePct')"), 'Invalid non-empty return rates must not silently default to zero');
assert.ok(html.includes('ctx.returnLossUsd != null'), 'Invalid or incomplete return-loss inputs must block profit output');
const returnLossZero = E.computeUnitEconomics({
  salePrice: 100, costUsd: 20, commissionPct: 10, shippingUsd: 5,
  returnLossUsd: 0
});
const returnLossTen = E.computeUnitEconomics({
  salePrice: 100, costUsd: 20, commissionPct: 10, shippingUsd: 5,
  returnLossUsd: 10
});
near(returnLossZero.preAdProfit, 65, 1e-8, 'zero expected return loss');
near(returnLossTen.preAdProfit, 55, 1e-8, 'expected return loss reduces unit profit');
near(returnLossTen.totalPreAdCost - returnLossZero.totalPreAdCost, 10, 1e-8, 'return loss included in total cost');
const returnLossAd = E.computeAdMetrics(returnLossTen, { mode: 'actual', adSpend: 0, adSales: 0, adSharePct: 100 });
near(returnLossAd.postAdUnitProfitBlended, 55, 1e-8, 'post-ad unit profit retains expected return loss');
console.log('ALL 20 TEST SUITES PASSED (expected return loss included in pricing and advertising profit).');


// Test 21: Net Proceeds input synchronization regression (main field <-> bridge field).
assert.ok(html.includes("const bridgeNetInputVal = readPositiveTarget('bridgeNet');"), 'Reverse pricing must read the bridge Net Proceeds value as a fallback');
assert.ok(html.includes("(priceInputVal > 0 ? priceInputVal : null) ?? (bridgeNetInputVal > 0 ? bridgeNetInputVal : null)"), 'A positive value in either Net Proceeds field must activate reverse pricing');
assert.ok(html.includes("$('bridgeNet').addEventListener('input'"), 'Editing the bridge Net Proceeds field must synchronize the main pricing field');
assert.ok(html.includes("$('price').addEventListener('input'"), 'Editing the main Net Proceeds field must synchronize the bridge field');
const brNetRegression = E.reverseNetToListingPrice({
  netProceeds: 5,
  commissionPct: 16,
  discountPct: 0,
  localRate: 5.692859,
  minUsd: 0,
  useOfficialFee: false,
  manualFixedUsd: 0,
  usePairedFreight: false,
  flatFreightUsd: 5.08
});
assert.ok(brNetRegression && brNetRegression.listingPrice > 5, 'BRL net proceeds input must produce a valid reverse listing price');
near(brNetRegression.achievedNet, 5, 0.01, 'BRL reverse pricing must meet the requested $5 net proceeds');
console.log('ALL 21 TEST SUITES PASSED (Net Proceeds input synchronization and BRL reverse-price regression).');

// Test 22: Guard against shipping TDZ crash in update() and verify ROAS goal wiring.
const shippingDeclIdx = html.indexOf('const shipping = freightAt(');
const returnLossRefIdx = html.indexOf('const returnLossPerReturn =');
assert.ok(shippingDeclIdx > 0 && returnLossRefIdx > shippingDeclIdx, 'shipping must be initialized before returnLossPerReturn to avoid ReferenceError TDZ crash');
assert.ok(html.includes("goalType:$('goalType').value"), 'updateRoasPanel must pass goalType so target ACOS/ROAS remain active');
assert.ok(html.includes('goalValue:goal'), 'updateRoasPanel must pass goalValue so target ACOS/ROAS remain active');
console.log('ALL 22 TEST SUITES PASSED (shipping TDZ crash fix and ROAS goal wiring verified).');

// Test 23: Net Proceeds return-loss consistency, bridgeMisc ROAS alignment, and unit chart return-loss segment.
assert.ok(html.includes('cost + netReverse.shippingUsd + (storage ?? 0)'), 'Net Proceeds auto return loss must use reversed official shippingUsd');
assert.ok(html.includes('- (shipping ?? 0) - activeReturnLoss'), 'Net Proceeds hero netProfitEst must deduct activeReturnLoss');
assert.ok(html.includes("otherFixedUsd:(other??0)+((isNetReverseMode&&netReverse)?(netReverse.miscUsd||0):0)"), 'ROAS panel must include bridgeMisc in Net Proceeds mode');
assert.ok(html.includes("label: '退货损失'"), 'Unit economics bar chart must render the returnLossUsd segment');
console.log('ALL 23 TEST SUITES PASSED (Net Proceeds return-loss, bridgeMisc ROAS sync & unit chart verified).');

// Test 24: Quick spec parser unit tests.
const spec1 = E.parseQuickSpec('25*18*6cm 320g');
assert.equal(JSON.stringify(spec1), JSON.stringify({ grams: 320, length: 25, width: 18, height: 6 }), 'parseQuickSpec must parse L*W*Hcm + g');
const spec2 = E.parseQuickSpec('0.45kg 20x15x8');
assert.equal(JSON.stringify(spec2), JSON.stringify({ grams: 450, length: 20, width: 15, height: 8 }), 'parseQuickSpec must convert kg to g');
const spec3 = E.parseQuickSpec('250×180×60mm 450克');
assert.equal(JSON.stringify(spec3), JSON.stringify({ grams: 450, length: 25, width: 18, height: 6 }), 'parseQuickSpec must convert mm to cm and 克 to g');
assert.strictEqual(E.parseQuickSpec('hello world'), null, 'parseQuickSpec must return null on invalid text');
console.log('ALL 24 TEST SUITES PASSED (quick spec parser verified).');

// Test 25: Real end-to-end DOM smoke test executing update(), five-site comparison, batch SKU pricing & tier alert.
import vm from 'node:vm';
{
  const mainScriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(mainScriptMatch, 'Main script block must exist');
  const mainScript = mainScriptMatch[1];

  // Collect all IDs and default values from HTML
  const elemMap = new Map();
  function makeEl(id = '', tag = 'div') {
    const el = {
      id, tagName: tag.toUpperCase(), _val: '', get value() { return this._val; }, set value(v) { this._val = v == null ? '' : String(v); }, textContent: '', innerHTML: '',
      hidden: false, disabled: false, checked: false, open: false, className: '',
      href: '', title: '', dataset: {}, style: {},
      validity: { valid: true },
      selectedOptions: [{ textContent: '墨西哥' }],
      options: [],
      get valueAsNumber() { const n = Number(this.value); return this.value === '' ? NaN : n; },
      classList: {
        _set: new Set(),
        add(...a) { a.forEach(x => this._set.add(x)); },
        remove(...a) { a.forEach(x => this._set.delete(x)); },
        toggle(x, f) { if (f === undefined) { this._set.has(x) ? this._set.delete(x) : this._set.add(x); } else { f ? this._set.add(x) : this._set.delete(x); } },
        contains(x) { return this._set.has(x); }
      },
      addEventListener() {},
      removeEventListener() {},
      setAttribute(k, v) { this[k] = v; },
      getAttribute(k) { return this[k] ?? null; },
      focus() {},
      click() {},
      append(...nodes) { this._children = (this._children || []).concat(nodes); },
      replaceChildren(...nodes) { this._children = nodes; },
      after() {},
      add(opt) { this.options.push(opt); },
      closest() { return null; },
      querySelector() { return makeEl('', 'div'); },
      querySelectorAll() { return []; },
      getBoundingClientRect() { return { left: 0, right: 100, top: 0, bottom: 100 }; },
      parentElement: { after() {}, classList: { toggle() {}, add() {}, remove() {} } }
    };
    return el;
  }

  // Pre-populate all IDs found in HTML with sensible defaults
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    if (!elemMap.has(m[1])) elemMap.set(m[1], makeEl(m[1]));
  }
  // Set defaults matching HTML
  const defaults = {
    site: 'MX', fulfillment: 'direct', fx: '7.0', local: '19.6817',
    cost: '35', inbound: '0', pricingBasis: 'net', price: '12',
    goalType: 'amount', goal: '5', goalMargin: '20',
    grams: '515', length: '', width: '', height: '', weightRule: 'mx', bill: '',
    catPlan: 'Classic', catRootFilter: '', catQuery: '', catPick: '',
    commissionMode: 'manual', commission: '16', fixedMode: 'official', thresholdBasis: 'sale',
    fixed: '0', discount: '0', withholding: '0', taxRate: '0',
    other: '0', intl: '0', variable: '0', minimum: '0', globalRateMode: 'apply',
    returnRatePct: '5', returnLossPerReturn: '',
    bridgeNet: '12', bridgeFixedMode: 'official', bridgeFreight: 'cainiao', bridgeMisc: '0',
    adInputMode: 'budget', adSpend: '100', adRoasInput: '5', adSharePct: '100',
    published: 'draft', singleBand: 'unknown', freightMode: 'single',
    batchSite: 'MX', batchPlan: 'Classic', batchGoalMode: 'margin',
    batchGoalVal: '20', batchDiscount: '0', batchCommission: '16',
    batchInput: '无线蓝牙耳机\t36\t180\t12\t9\t4\t16\t22\n保温杯\t24\t360\t22\t8\t8\t15\t25'
  };
  for (const [k, v] of Object.entries(defaults)) {
    if (elemMap.has(k)) elemMap.get(k).value = v;
  }
  if (elemMap.has('quickEstToggle')) elemMap.get('quickEstToggle').checked = true;

  const store = new Map();
  const sandbox = {
    console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, JSON, RegExp, Error, Promise,
    Intl, URL, Blob, Uint8Array, parseFloat, parseInt, isFinite, isNaN,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {}, matchMedia: () => ({ matches: false }), crypto: { randomUUID: () => 'test-uuid' },
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    Option: function(t, v) { return { textContent: t, value: v }; },
    localStorage: {
      getItem: k => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    location: { origin: 'http://localhost', hash: '#calculator', href: 'http://localhost/mercado-libre/' },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    AbortSignal: { timeout: () => ({}) },
    document: {
      body: makeEl('body', 'body'),
      getElementById: id => elemMap.get(id) ?? null,
      querySelector: sel => {
        const m = sel.match(/\[data-mode="([^"]+)"\]/);
        if (m) return { textContent: m[1] };
        return makeEl('', 'div');
      },
      querySelectorAll: () => [],
      createElement: tag => makeEl('', tag),
      addEventListener() {}
    },
    window: { addEventListener() {}, location: { origin: 'http://localhost', hash: '#calculator' } }
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  // Run script inside VM (skipping async loadCatalogue/refreshRates side effects)
  vm.createContext(sandbox);
  vm.runInContext(mainScript + '\n;globalThis.__testExports = { update, computeMultiSiteComparison, runBatchSkuPricing };', sandbox);

  // 1) Execute update() in Net Proceeds mode with returnRatePct=5% and grams=515g
  sandbox.__testExports.update();
  const targetText = elemMap.get('target').textContent;
  const profitText = elemMap.get('profit').textContent;
  const alertHtml = elemMap.get('tierAlertPill').innerHTML;
  assert.ok(targetText.startsWith('$'), 'update() in Net Proceeds mode must compute a valid USD listing price, got: ' + targetText);
  assert.ok(profitText.startsWith('$') || profitText.startsWith('-$'), 'update() must compute a valid USD net profit, got: ' + profitText);
  assert.ok(!elemMap.get('tierAlertPill').hidden && alertHtml.includes('卡重量档提醒'), '515g weight must trigger upfront weight-tier trimming alert');

  // 2) Execute update() in Gross Listing mode
  elemMap.get('pricingBasis').value = 'gross';
  elemMap.get('price').value = '28';
  sandbox.__testExports.update();
  assert.ok(elemMap.get('target').textContent.startsWith('$'), 'update() in gross mode must compute a valid suggested listing price');

  // 3) Execute Five-Site Sync Comparison
  elemMap.get('pricingBasis').value = 'net';
  elemMap.get('price').value = '12';
  const multi = sandbox.__testExports.computeMultiSiteComparison();
  assert.strictEqual(multi.length, 5, 'Five-site comparison must return all 5 DTC countries');
  for (const row of multi) {
    assert.ok(!row.error && row.listingPrice > 12, `Five-site comparison for ${row.site} must produce a valid listing price`);
  }

  // 4) Execute Multi-SKU Batch Pricing
  const batch = sandbox.__testExports.runBatchSkuPricing();
  assert.strictEqual(batch.length, 2, 'Batch pricing must process both pasted SKUs');
  assert.ok(batch.every(r => !r.error && r.listingPrice > 0 && r.profitUsd > 0), 'All valid batch SKUs must yield positive listing price and profit');
}
console.log('ALL 25 TEST SUITES PASSED (real DOM update() smoke test, 5-site comparison, batch SKU & tier alert verified).');

// Test 26: Layout cleanup (no preset pills, no redundant shippingPayer dropdown) & Net Proceeds displays 买家承担运费.
assert.ok(!html.includes('preset-pills'), 'Preset pills ($3/$5/$8/$12) must be removed for clean 2-column grid alignment');
assert.ok(!html.includes('id="shippingPayer"'), 'Redundant shippingPayer dropdown must be removed');
assert.ok(html.includes('id="firstLegCny"'), 'First-leg CNY input must exist for semi/full modes');
{
  const mainScript = html.match(/<script>([\s\S]*?)<\/script>/)[1];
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
      focus(){}, click(){}, append(){}, replaceChildren(){}, after(){}, add(){}, closest(){return null;},
      querySelector(){return makeEl();}, querySelectorAll(){return [];},
      getBoundingClientRect(){return {left:0,right:100,top:0,bottom:100};},
      parentElement: { after(){}, classList:{toggle(){},add(){},remove(){}} }
    };
  }
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) if (!elemMap.has(m[1])) elemMap.set(m[1], makeEl(m[1]));
  const vals = {
    site: 'MX', fulfillment: 'direct', fx: '7.0', local: '20',
    cost: '28', inbound: '3.5', firstLegCny: '10.5',
    pricingBasis: 'net', price: '10', goalType: 'amount', goal: '3', goalMargin: '20',
    grams: '300', length: '', width: '', height: '', weightRule: 'mx', bill: '',
    catPlan: 'Classic', commissionMode: 'manual', commission: '16', fixedMode: 'official',
    thresholdBasis: 'sale', fixed: '0', discount: '0', withholding: '0', taxRate: '0',
    other: '0', intl: '0', variable: '0', minimum: '0', globalRateMode: 'apply',
    returnRatePct: '0', returnLossPerReturn: '', bridgeNet: '10', bridgeFixedMode: 'official',
    bridgeFreight: 'cainiao', bridgeMisc: '0', adInputMode: 'budget', adSpend: '100',
    adRoasInput: '5', adSharePct: '100', published: 'draft', singleBand: 'unknown', freightMode: 'single'
  };
  for (const [k, v] of Object.entries(vals)) if (elemMap.has(k)) elemMap.get(k).value = v;
  elemMap.get('quickEstToggle').checked = true;
  const store = new Map();
  const sb = {
    console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, JSON, RegExp, Error, Promise,
    Intl, URL, Blob, Uint8Array, parseFloat, parseInt, isFinite, isNaN,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    matchMedia: () => ({ matches: false }), crypto: { randomUUID: () => 'u' },
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    Option: function(t, v) { return { textContent: t, value: v }; },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k,v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    location: { origin: 'http://localhost', hash: '#calculator', href: 'http://localhost/mercado-libre/' },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    AbortSignal: { timeout: () => ({}) },
    document: {
      body: makeEl('body', 'body'),
      getElementById: id => elemMap.get(id) ?? null,
      querySelector: sel => { const m = sel.match(/\[data-mode="([^"]+)"\]/); return m ? { textContent: m[1] } : makeEl(); },
      querySelectorAll: () => [], createElement: t => makeEl('', t), addEventListener() {}
    },
    window: { addEventListener() {}, location: { origin: 'http://localhost', hash: '#calculator' } }
  };
  sb.globalThis = sb; sb.self = sb;
  vm.createContext(sb);
  vm.runInContext(mainScript + '\n;globalThis.__t = { update, setModeVal: v => { mode = v; } };', sb);
  // 1) Standard direct Net Proceeds mode: displays 买家承担运费 + actual Cainiao shipping USD
  sb.__t.update();
  assert.strictEqual(elemMap.get('mainShippingLabel').textContent, '买家承担运费', 'Net Proceeds reverse mode must label shipping as 买家承担运费');
  assert.ok(elemMap.get('mainShipping').textContent.startsWith('$') && elemMap.get('mainShipping').textContent !== '$0.00', 'Net Proceeds reverse mode must show the reversed buyer shipping fee');
  // 1b) FTI VIP direct Net Proceeds mode: must also display real buyer shipping fee (never $0.00!)
  sb.__t.setModeVal('fti');
  sb.__t.update();
  assert.strictEqual(elemMap.get('mainShippingLabel').textContent, '买家承担运费', 'FTI Net Proceeds mode must label shipping as 买家承担运费');
  assert.ok(elemMap.get('mainShipping').textContent.startsWith('$') && elemMap.get('mainShipping').textContent !== '$0.00', 'FTI Net Proceeds mode must show real Cainiao buyer shipping fee, got: ' + elemMap.get('mainShipping').textContent);
  // 2) Semi-managed mode: automatically shows firstLegCny & $0 platform last-mile
  sb.__t.setModeVal('semi');
  sb.__t.update();
  assert.strictEqual(elemMap.get('firstLegField').hidden, false, 'Semi-managed mode must reveal firstLegCny input');
  assert.strictEqual(elemMap.get('costOut').textContent, '$6.00', 'Semi-managed cost must sum purchase + inbound + firstLegCny');
  assert.strictEqual(elemMap.get('mainShippingLabel').textContent, '平台承担尾程', 'Semi-managed mode must label platform last-mile clearly');
}
console.log('ALL 26 TEST SUITES PASSED (buyer shipping label in reverse mode & auto semi/full first-leg verified).');
