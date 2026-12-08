import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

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
assert.ok(html.includes('目标净收益 / Net Proceeds'), 'Net Proceeds input must be labelled explicitly');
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
let packageInputs = { grams: 500, length: 10, width: 10, height: 10, weightRule: 'mx', divisor: null, bill: null, useMeliApiActual: false, meliItemId: '' };
const makePackageContext = snapshot => ({
  officialFreightData: freightContext.data,
  rules: { BR: { siteId: 'MLB' } },
  meliApiSnapshot: snapshot,
  number: id => packageInputs[id] == null ? null : packageInputs[id],
  $: id => id === 'weightRule' ? { value: packageInputs.weightRule } :
    id === 'useMeliApiActual' ? { checked: packageInputs.useMeliApiActual } :
    id === 'meliItemId' ? { value: packageInputs.meliItemId } : null,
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

packageInputs.useMeliApiActual = false;
packageInputs.meliItemId = 'MLB1234567890';
const apiPackageContext = makePackageContext({
  item: { id: 'MLB1234567890', site_id: 'MLB' },
  billable_weight: { value: 650, unit: 'g' }
});
vm.runInNewContext(packageCode + String.fromCharCode(10) + 'this.packageQuote = packageQuote;', apiPackageContext);
const brApiQuote = apiPackageContext.packageQuote('BR');
assert.equal(brApiQuote.weight, 650);
assert.equal(brApiQuote.weightBasis, '美客多官方 API 实际计费重');
assert.equal(brApiQuote.upper, 650);

packageInputs.useMeliApiActual = false;
packageInputs.grams = 40;
assert.ok(packageContext.packageQuote('BR').error.includes('50 g'));
packageInputs.grams = 500;
packageInputs.length = 2;
assert.ok(packageContext.packageQuote('BR').error.includes('3 cm'));
packageInputs.length = 3;
packageInputs.width = 3;
packageInputs.height = 3;
assert.ok(packageContext.packageQuote('BR').error.includes('0.02'));
console.log('ALL 18 TEST SUITES PASSED (exact BR freight tier, official volume validation and API billable weight).');

// Test 19: Official Mercado Libre API integration, activity discount and Product Ads wiring.
const meliApiCode = "const allowedOrigin = \"https://shendong602-dev.github.io\";\nconst siteCurrencies: Record<string, string> = {\n  MLM: \"MXN\", MLB: \"BRL\", MLC: \"CLP\", MCO: \"COP\", MLA: \"ARS\", MLU: \"UYU\"\n};\nconst corsHeaders = {\n  \"Access-Control-Allow-Origin\": allowedOrigin,\n  \"Access-Control-Allow-Methods\": \"GET, POST, OPTIONS\",\n  \"Access-Control-Allow-Headers\": \"authorization, apikey, content-type, x-meli-session\",\n  \"Vary\": \"Origin\",\n  \"Cache-Control\": \"no-store\"\n};\nconst refreshJobs = new Map<string, Promise<any>>();\nconst json = (body: unknown, status = 200) =>\n  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, \"Content-Type\": \"application/json\" } });\nconst fail = (code: string, status = 400) => json({ ok: false, error: code }, status);\nconst nowIso = () => new Date().toISOString();\nconst hex = (bytes: Uint8Array) => Array.from(bytes, value => value.toString(16).padStart(2, \"0\")).join(\"\");\nconst randomHex = (size: number) => {\n  const bytes = crypto.getRandomValues(new Uint8Array(size));\n  return hex(bytes);\n};\nconst sha256 = async (value: string) =>\n  hex(new Uint8Array(await crypto.subtle.digest(\"SHA-256\", new TextEncoder().encode(value))));\n\nconst supabaseUrl = (Deno.env.get(\"SUPABASE_URL\") || \"\").replace(/\\/$/, \"\");\nconst clientId = Deno.env.get(\"MELI_CLIENT_ID\") || \"\";\nconst clientSecret = Deno.env.get(\"MELI_CLIENT_SECRET\") || \"\";\nconst redirectUri = Deno.env.get(\"MELI_REDIRECT_URI\") || (supabaseUrl + \"/functions/v1/meli-account\");\n\nfunction serviceKey(): string {\n  const legacy = Deno.env.get(\"SUPABASE_SERVICE_ROLE_KEY\");\n  if (legacy) return legacy;\n  const secrets = Deno.env.get(\"SUPABASE_SECRET_KEYS\");\n  if (secrets) {\n    try {\n      const parsed = JSON.parse(secrets);\n      if (typeof parsed.default === \"string\") return parsed.default;\n    } catch { /* invalid project secret configuration */ }\n  }\n  throw new Error(\"supabase_service_key_missing\");\n}\n\nasync function db(path: string, init: RequestInit = {}): Promise<any> {\n  const headers = new Headers(init.headers || {});\n  const key = serviceKey();\n  headers.set(\"apikey\", key);\n  if (!key.startsWith(\"sb_secret_\")) headers.set(\"Authorization\", \"Bearer \" + key);\n  if (init.body && !headers.has(\"Content-Type\")) headers.set(\"Content-Type\", \"application/json\");\n  const response = await fetch(supabaseUrl + \"/rest/v1/\" + path, { ...init, headers });\n  const raw = await response.text();\n  if (!response.ok) throw new Error(\"database_http_\" + response.status);\n  return raw ? JSON.parse(raw) : null;\n}\n\nfunction decodeEncryptionKey(): Uint8Array {\n  const value = Deno.env.get(\"MELI_TOKEN_ENCRYPTION_KEY\") || \"\";\n  if (/^[0-9a-fA-F]{64}$/.test(value)) {\n    return new Uint8Array(value.match(/.{2}/g)!.map(part => parseInt(part, 16)));\n  }\n  try {\n    const binary = atob(value);\n    return Uint8Array.from(binary, character => character.charCodeAt(0));\n  } catch {\n    throw new Error(\"meli_encryption_key_invalid\");\n  }\n}\n\nlet cryptoKeyPromise: Promise<CryptoKey> | undefined;\nasync function encryptionKey(): Promise<CryptoKey> {\n  if (!cryptoKeyPromise) {\n    cryptoKeyPromise = crypto.subtle.importKey(\"raw\", decodeEncryptionKey(), { name: \"AES-GCM\" }, false, [\"encrypt\", \"decrypt\"]);\n  }\n  return cryptoKeyPromise;\n}\nfunction toBase64(bytes: Uint8Array): string {\n  let binary = \"\";\n  for (const value of bytes) binary += String.fromCharCode(value);\n  return btoa(binary);\n}\nfunction fromBase64(value: string): Uint8Array {\n  return Uint8Array.from(atob(value), character => character.charCodeAt(0));\n}\nasync function encryptSecret(value: string): Promise<string> {\n  const iv = crypto.getRandomValues(new Uint8Array(12));\n  const cipher = await crypto.subtle.encrypt({ name: \"AES-GCM\", iv }, await encryptionKey(), new TextEncoder().encode(value));\n  const combined = new Uint8Array(iv.length + cipher.byteLength);\n  combined.set(iv, 0);\n  combined.set(new Uint8Array(cipher), iv.length);\n  return toBase64(combined);\n}\nasync function decryptSecret(value: string): Promise<string> {\n  const combined = fromBase64(value);\n  const iv = combined.slice(0, 12);\n  const cipher = combined.slice(12);\n  const plain = await crypto.subtle.decrypt({ name: \"AES-GCM\", iv }, await encryptionKey(), cipher);\n  return new TextDecoder().decode(plain);\n}\n\nfunction validItemId(value: unknown): value is string {\n  return typeof value === \"string\" && /^(MLM|MLB|MLC|MCO|MLA|MLU)\\d{5,20}$/.test(value);\n}\nfunction siteFromItemId(itemId: string): string {\n  return itemId.slice(0, 3);\n}\nfunction validDate(value: unknown): value is string {\n  if (typeof value !== \"string\" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return false;\n  const date = new Date(value + \"T00:00:00Z\");\n  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;\n}\nfunction promotionDates(start: unknown, finish: unknown): { start: string; finish: string } {\n  if (!validDate(start) || !validDate(finish)) throw new Error(\"promotion_dates_invalid\");\n  const from = Date.parse(start + \"T00:00:00Z\");\n  const to = Date.parse(finish + \"T00:00:00Z\");\n  if (to < from || to - from > 13 * 86400000) throw new Error(\"promotion_max_14_days\");\n  return { start: start + \"T00:00:00\", finish: finish + \"T23:59:59\" };\n}\n\nasync function createSession(connectionId: string): Promise<string> {\n  const token = randomHex(32);\n  await db(\"meli_sessions\", {\n    method: \"POST\",\n    headers: { Prefer: \"return=minimal\" },\n    body: JSON.stringify({\n      token_hash: await sha256(token),\n      connection_id: connectionId,\n      expires_at: new Date(Date.now() + 30 * 86400000).toISOString()\n    })\n  });\n  return token;\n}\n\nasync function consumeState(state: string): Promise<void> {\n  const stateHash = await sha256(state);\n  const query = \"meli_oauth_states?state_hash=eq.\" + encodeURIComponent(stateHash) +\n    \"&consumed_at=is.null&expires_at=gt.\" + encodeURIComponent(nowIso());\n  const rows = await db(query, {\n    method: \"PATCH\",\n    headers: { Prefer: \"return=representation\" },\n    body: JSON.stringify({ consumed_at: nowIso() })\n  });\n  if (!Array.isArray(rows) || rows.length !== 1) throw new Error(\"oauth_state_invalid_or_expired\");\n}\n\nasync function saveConnection(token: any): Promise<{ connectionId: string; sessionToken: string }> {\n  if (!Number.isSafeInteger(token.user_id) || token.user_id <= 0 ||\n      typeof token.access_token !== \"string\" || typeof token.refresh_token !== \"string\" ||\n      !Number.isFinite(token.expires_in) || token.expires_in <= 0) {\n    throw new Error(\"oauth_token_response_invalid\");\n  }\n  const row = {\n    meli_user_id: token.user_id,\n    access_token_ciphertext: await encryptSecret(token.access_token),\n    refresh_token_ciphertext: await encryptSecret(token.refresh_token),\n    token_expires_at: new Date(Date.now() + token.expires_in * 1000).toISOString(),\n    scope: typeof token.scope === \"string\" ? token.scope : null,\n    updated_at: nowIso()\n  };\n  const saved = await db(\"meli_connections?on_conflict=meli_user_id\", {\n    method: \"POST\",\n    headers: { Prefer: \"resolution=merge-duplicates,return=representation\" },\n    body: JSON.stringify(row)\n  });\n  if (!Array.isArray(saved) || !saved[0]?.id) throw new Error(\"oauth_connection_save_failed\");\n  return { connectionId: saved[0].id, sessionToken: await createSession(saved[0].id) };\n}\n\nasync function getConnection(sessionToken: string): Promise<any> {\n  if (!/^[a-f0-9]{64}$/.test(sessionToken)) throw new Error(\"meli_session_invalid\");\n  const tokenHash = await sha256(sessionToken);\n  const sessions = await db(\"meli_sessions?token_hash=eq.\" + tokenHash +\n    \"&expires_at=gt.\" + encodeURIComponent(nowIso()) + \"&select=connection_id\");\n  if (!Array.isArray(sessions) || sessions.length !== 1) throw new Error(\"meli_session_expired\");\n  const rows = await db(\"meli_connections?id=eq.\" + encodeURIComponent(sessions[0].connection_id) + \"&select=*\");\n  if (!Array.isArray(rows) || rows.length !== 1) throw new Error(\"meli_connection_missing\");\n  return rows[0];\n}\n\nasync function refreshConnection(connection: any): Promise<any> {\n  const existing = refreshJobs.get(connection.id);\n  if (existing) return await existing;\n  const job = (async () => {\n    if (!clientId || !clientSecret) throw new Error(\"meli_app_credentials_missing\");\n    const refreshToken = await decryptSecret(connection.refresh_token_ciphertext);\n    const body = new URLSearchParams({\n      grant_type: \"refresh_token\",\n      client_id: clientId,\n      client_secret: clientSecret,\n      refresh_token: refreshToken\n    });\n    const response = await fetch(\"https://api.mercadolibre.com/oauth/token\", {\n      method: \"POST\",\n      headers: { Accept: \"application/json\", \"Content-Type\": \"application/x-www-form-urlencoded\" },\n      body\n    });\n    const token = await response.json();\n    if (!response.ok || typeof token.access_token !== \"string\" || typeof token.refresh_token !== \"string\") {\n      throw new Error(\"meli_refresh_failed\");\n    }\n    const updated = {\n      access_token_ciphertext: await encryptSecret(token.access_token),\n      refresh_token_ciphertext: await encryptSecret(token.refresh_token),\n      token_expires_at: new Date(Date.now() + token.expires_in * 1000).toISOString(),\n      scope: typeof token.scope === \"string\" ? token.scope : connection.scope,\n      updated_at: nowIso()\n    };\n    const rows = await db(\"meli_connections?id=eq.\" + encodeURIComponent(connection.id), {\n      method: \"PATCH\",\n      headers: { Prefer: \"return=representation\" },\n      body: JSON.stringify(updated)\n    });\n    if (!Array.isArray(rows) || rows.length !== 1) throw new Error(\"meli_refresh_save_failed\");\n    return rows[0];\n  })();\n  refreshJobs.set(connection.id, job);\n  try {\n    return await job;\n  } finally {\n    refreshJobs.delete(connection.id);\n  }\n}\n\nasync function accessContext(sessionToken: string): Promise<{ connection: any; accessToken: string }> {\n  let connection = await getConnection(sessionToken);\n  if (Date.parse(connection.token_expires_at) <= Date.now() + 90000) {\n    connection = await refreshConnection(connection);\n  }\n  return { connection, accessToken: await decryptSecret(connection.access_token_ciphertext) };\n}\n\nasync function meliRequest(ctx: { connection: any; accessToken: string }, path: string, init: RequestInit = {}): Promise<any> {\n  const perform = (accessToken: string) => {\n    const headers = new Headers(init.headers || {});\n    headers.set(\"Authorization\", \"Bearer \" + accessToken);\n    headers.set(\"Accept\", \"application/json\");\n    return fetch(\"https://api.mercadolibre.com\" + path, { ...init, headers });\n  };\n  let response = await perform(ctx.accessToken);\n  if (response.status === 401) {\n    const refreshed = await refreshConnection(ctx.connection);\n    ctx.connection = refreshed;\n    ctx.accessToken = await decryptSecret(refreshed.access_token_ciphertext);\n    response = await perform(ctx.accessToken);\n  }\n  const raw = await response.text();\n  let payload: any = null;\n  try { payload = raw ? JSON.parse(raw) : null; } catch { payload = { message: raw.slice(0, 500) }; }\n  if (!response.ok) {\n    const error = new Error(\"meli_api_http_\" + response.status);\n    (error as any).status = response.status;\n    (error as any).payload = payload;\n    throw error;\n  }\n  return payload;\n}\n\nasync function itemSnapshot(ctx: { connection: any; accessToken: string }, itemId: string): Promise<any> {\n  if (!validItemId(itemId)) throw new Error(\"item_id_invalid\");\n  const detail = await meliRequest(ctx, \"/marketplace/items/\" + encodeURIComponent(itemId), {\n    headers: { \"x-format-new\": \"true\" }\n  });\n  let shipping: any = null;\n  let shippingError: string | null = null;\n  try {\n    shipping = await meliRequest(ctx, \"/marketplace/items/\" + encodeURIComponent(itemId) + \"/shipping_options/cost\");\n  } catch (error) {\n    shippingError = error instanceof Error ? error.message : \"shipping_cost_unavailable\";\n  }\n\n  const attributes = Array.isArray(detail?.attributes) ? detail.attributes : [];\n  const packageAttribute = (id: string) => {\n    const row = attributes.find((attribute: any) => attribute?.id === id);\n    return row?.value_name ?? row?.value_id ?? null;\n  };\n  const packageAttributes = {\n    weight: packageAttribute(\"PACKAGE_WEIGHT\"),\n    length: packageAttribute(\"PACKAGE_LENGTH\"),\n    width: packageAttribute(\"PACKAGE_WIDTH\"),\n    height: packageAttribute(\"PACKAGE_HEIGHT\")\n  };\n\n  // Mercado Libre exposes declared-vs-validated package measurements for free-shipping items.\n  // This endpoint is supplementary; shipping_options/cost remains the source for current billable_weight.\n  let packageValidation: any = null;\n  let packageValidationError: string | null = null;\n  const freeShipping = shipping?.free_shipping === true || detail?.shipping?.free_shipping === true;\n  if (freeShipping) {\n    try {\n      packageValidation = await meliRequest(ctx,\n        \"/marketplace/items/\" + encodeURIComponent(itemId) +\n        \"/shipping_compensation?weight_unit=g&dimensions_unit=cm\"\n      );\n    } catch (error) {\n      packageValidationError = error instanceof Error ? error.message : \"package_validation_unavailable\";\n    }\n  }\n\n  const concepts = Array.isArray(detail?.net_proceeds?.additional_concepts) ? detail.net_proceeds.additional_concepts : [];\n  const amountFor = (id: string) => {\n    const row = concepts.find((concept: any) => concept?.id === id);\n    return Number.isFinite(row?.amount) ? row.amount : null;\n  };\n  const saleFee = amountFor(\"sale_fee\");\n  const netShipping = amountFor(\"shipping_cost\");\n  const otherConcepts = concepts.filter((concept: any) => concept?.id !== \"sale_fee\" && concept?.id !== \"shipping_cost\");\n  const otherFee = otherConcepts.reduce((sum: number, concept: any) =>\n    sum + (Number.isFinite(concept?.amount) ? concept.amount : 0), 0);\n  const netCurrency = detail?.net_proceeds?.currency_id ?? detail?.currency_id ?? \"USD\";\n  const optionsShipping = Number.isFinite(shipping?.shipping_fee) ? shipping.shipping_fee : null;\n  const optionsCurrency = shipping?.currency_id ?? null;\n\n  return {\n    source: \"Mercado Libre official API\",\n    fetched_at: nowIso(),\n    item: {\n      id: detail.id,\n      site_id: detail.site_id,\n      title: detail.title,\n      status: detail.status,\n      price: detail.price,\n      original_price: detail.original_price ?? null,\n      currency_id: detail.currency_id,\n      seller_id: detail.seller_id,\n      listing_type_id: detail.listing_type_id,\n      package_attributes: packageAttributes\n    },\n    net_proceeds: detail.net_proceeds ?? null,\n    sale_fee: saleFee,\n    shipping_cost_net_proceeds: netShipping,\n    other_concepts: otherConcepts,\n    other_fee_total: otherFee,\n    shipping_api: shipping ? {\n      shipping_fee: shipping.shipping_fee,\n      currency_id: shipping.currency_id,\n      site_id: shipping.site_id,\n      billable_weight: shipping.billable_weight ?? null,\n      free_shipping: shipping.free_shipping ?? null\n    } : null,\n    shipping_error: shippingError,\n    package_validation: packageValidation,\n    package_validation_error: packageValidationError,\n    billable_weight: shipping?.billable_weight ?? null,\n    shipping_options_cost: optionsShipping,\n    shipping_options_currency: optionsCurrency,\n    // Prefer the seller-side Net Proceeds shipping_cost. Keep the item shipping-options\n    // result separate because it is a different API view and may not equal seller net cost.\n    shipping_fee: netShipping != null ? netShipping : optionsShipping,\n    shipping_cost_source: netShipping != null\n      ? \"net_proceeds.additional_concepts.shipping_cost\"\n      : optionsShipping != null ? \"shipping_options/cost fallback (not Net Proceeds shipping_cost)\" : \"unavailable\",\n    shipping_currency: netShipping != null ? netCurrency : (optionsCurrency ?? detail?.currency_id ?? \"USD\"),\n    net_currency: netCurrency\n  };\n}\n\nasync function getAdMetrics(ctx: { connection: any; accessToken: string }, itemId: string, advertiserId: string | null, dateFrom: string, dateTo: string): Promise<any> {\n  if (!validItemId(itemId)) throw new Error(\"item_id_invalid\");\n  if (!validDate(dateFrom) || !validDate(dateTo) || dateTo < dateFrom) throw new Error(\"ad_dates_invalid\");\n  const days = (Date.parse(dateTo + \"T00:00:00Z\") - Date.parse(dateFrom + \"T00:00:00Z\")) / 86400000;\n  if (days > 89) throw new Error(\"ad_period_max_90_days\");\n  const site = siteFromItemId(itemId);\n  const advertisersResponse = await meliRequest(ctx, \"/advertising/advertisers?product_id=PADS\");\n  const advertisers = Array.isArray(advertisersResponse)\n    ? advertisersResponse\n    : Array.isArray(advertisersResponse?.advertisers) ? advertisersResponse.advertisers : [];\n  const siteAdvertisers = advertisers.filter((entry: any) => entry.site_id === site);\n  if (!advertiserId) return { needs_advertiser: true, advertisers: siteAdvertisers, site_id: site };\n  if (!/^\\d{1,20}$/.test(advertiserId) || !siteAdvertisers.some((entry: any) => String(entry.advertiser_id) === advertiserId)) {\n    throw new Error(\"advertiser_not_available_for_site\");\n  }\n  const searchQuery = new URLSearchParams();\n  searchQuery.set(\"filters[item_ids]\", itemId);\n  searchQuery.set(\"limit\", \"50\");\n  const groupsResponse = await meliRequest(ctx,\n    \"/marketplace/advertising/\" + site + \"/advertisers/\" + advertiserId + \"/product_ads/ad_groups/search?\" + searchQuery.toString(),\n    { headers: { \"api-version\": \"2\" } }\n  );\n  const groups = Array.isArray(groupsResponse?.results) ? groupsResponse.results : [];\n  const exactGroups = groups.filter((group: any) =>\n    String(group.ad_group_type || \"\").toUpperCase() === \"ITEM\" &&\n    String(group.ad_group_external_id || \"\") === itemId\n  );\n  if (!exactGroups.length) {\n    return {\n      source: \"Mercado Libre Product Ads API\",\n      fetched_at: nowIso(),\n      site_id: site,\n      currency_id: siteCurrencies[site],\n      advertiser_id: advertiserId,\n      item_id: itemId,\n      date_from: dateFrom,\n      date_to: dateTo,\n      exact_item_metrics: false,\n      ad_group_count: 0,\n      related_ad_groups: groups.map((group: any) => ({\n        id: group.id,\n        ad_group_type: group.ad_group_type,\n        ad_group_external_id: group.ad_group_external_id,\n        title: group.title\n      })),\n      metrics: null,\n      note: \"Only FAMILY/CATALOG or non-exact groups were found. Their metrics must not be assigned to a single item.\"\n    };\n  }\n  const metricNames = \"CLICKS,PRINTS,COST,CPC,CTR,DIRECT_AMOUNT,INDIRECT_AMOUNT,TOTAL_AMOUNT,DIRECT_UNITS_QUANTITY,INDIRECT_UNITS_QUANTITY,UNITS_QUANTITY,ADVERTISING_ITEMS_QUANTITY,ORGANIC_UNITS_QUANTITY,ORGANIC_UNITS_AMOUNT,ACOS,TACOS,ROAS\";\n  const details = await Promise.all(exactGroups.map(async (group: any) => {\n    const query = new URLSearchParams({ date_from: dateFrom, date_to: dateTo, metrics: metricNames });\n    const detail = await meliRequest(ctx,\n      \"/marketplace/advertising/\" + site + \"/product_ads/ad_groups/\" + encodeURIComponent(String(group.id)) + \"?\" + query.toString(),\n      { headers: { \"api-version\": \"2\" } }\n    );\n    return { group, detail };\n  }));\n  const sum = (key: string) => details.reduce((total, row) => {\n    const value = row.detail?.metrics?.[key];\n    return total + (Number.isFinite(value) ? value : 0);\n  }, 0);\n  const direct = sum(\"direct_amount\");\n  const indirect = sum(\"indirect_amount\");\n  const totalAmount = details.some(row => Number.isFinite(row.detail?.metrics?.total_amount)) ? sum(\"total_amount\") : direct + indirect;\n  return {\n    source: \"Mercado Libre Product Ads API\",\n    fetched_at: nowIso(),\n    site_id: site,\n    currency_id: siteCurrencies[site],\n    advertiser_id: advertiserId,\n    item_id: itemId,\n    date_from: dateFrom,\n    date_to: dateTo,\n    exact_item_metrics: true,\n    metrics_updated_note: \"Product Ads metrics are updated around 10:00 AM GMT-3.\",\n    ad_group_count: details.length,\n    metrics: {\n      clicks: sum(\"clicks\"),\n      prints: sum(\"prints\"),\n      cost: sum(\"cost\"),\n      direct_amount: direct,\n      indirect_amount: indirect,\n      total_amount: totalAmount,\n      units_quantity: details.some(row => Number.isFinite(row.detail?.metrics?.units_quantity))\n        ? sum(\"units_quantity\") : sum(\"direct_units_quantity\") + sum(\"indirect_units_quantity\"),\n      organic_units_quantity: sum(\"organic_units_quantity\"),\n      organic_units_amount: sum(\"organic_units_amount\")\n    },\n    ad_groups: details.map(row => ({\n      id: row.group.id,\n      campaign_id: row.group.campaign_id,\n      title: row.group.title,\n      ad_group_type: row.group.ad_group_type,\n      status: row.group.status,\n      metrics: row.detail?.metrics ?? {}\n    }))\n  };\n}\n\nasync function applyPriceDiscount(ctx: { connection: any; accessToken: string }, input: any): Promise<any> {\n  const itemId = input.itemId;\n  if (!validItemId(itemId)) throw new Error(\"item_id_invalid\");\n  const dates = promotionDates(input.startDate, input.finishDate);\n  const item = await meliRequest(ctx, \"/marketplace/items/\" + encodeURIComponent(itemId), {\n    headers: { \"x-format-new\": \"true\" }\n  });\n  if (item.status !== \"active\" || item.condition !== \"new\" || item.listing_type_id === \"free\") {\n    throw new Error(\"item_not_eligible_for_price_discount\");\n  }\n  if (!Number.isFinite(item.seller_id) || item.seller_id <= 0) throw new Error(\"child_seller_id_missing\");\n  const callerId = String(ctx.connection.meli_user_id);\n  const model = await meliRequest(ctx,\n    \"/marketplace/seller-promotions/users/\" + item.seller_id + \"/pricing-model\",\n    { headers: { version: \"v2\", \"X-Client-Id\": clientId, \"X-Caller-Id\": callerId } }\n  );\n  const url = \"/marketplace/seller-promotions/items/\" + encodeURIComponent(itemId) + \"?user_id=\" + encodeURIComponent(String(item.seller_id));\n  let body: Record<string, unknown>;\n  if (model?.pricing_model === \"net_proceeds\") {\n    const target = Number(input.netProceedsAfterPromotion);\n    if (!(target > 0) || !Number.isFinite(target)) throw new Error(\"net_proceeds_after_promotion_required\");\n    body = {\n      net_proceed_after_promotion: target,\n      promotion_type: \"PRICE_DISCOUNT\",\n      start_date: dates.start,\n      finish_date: dates.finish\n    };\n  } else if (model?.pricing_model === \"listing_price\") {\n    const discount = Number(input.discountPct);\n    if (!(discount >= 5 && discount <= 80) || !Number.isFinite(discount)) throw new Error(\"listing_price_discount_must_be_5_to_80\");\n    if (!(Number(item.price) > 0)) throw new Error(\"item_price_missing\");\n    body = {\n      deal_price: Math.round(Number(item.price) * (1 - discount / 100) * 100) / 100,\n      start_date: dates.start,\n      finish_date: dates.finish,\n      promotion_type: \"PRICE_DISCOUNT\"\n    };\n  } else {\n    throw new Error(\"seller_pricing_model_unknown\");\n  }\n  const result = await meliRequest(ctx, url, {\n    method: \"POST\",\n    headers: {\n      \"Content-Type\": \"application/json\",\n      version: \"v2\",\n      \"X-Client-Id\": clientId,\n      \"X-Caller-Id\": callerId\n    },\n    body: JSON.stringify(body)\n  });\n  return { pricing_model: model.pricing_model, item_id: itemId, request: body, result };\n}\n\nfunction callbackPage(message: Record<string, unknown>, success: boolean): Response {\n  const serialized = JSON.stringify(message).replace(/</g, \"\\\\u003c\");\n  const html = \"<!doctype html><html><head><meta charset=\\\"utf-8\\\"><meta name=\\\"referrer\\\" content=\\\"no-referrer\\\"><title>Mercado Libre connection</title></head><body><p>\" +\n    (success ? \"Mercado Libre authorization completed. You can close this window.\" : \"Mercado Libre authorization failed. Return to the calculator.\") +\n    \"</p><script>try{if(window.opener){window.opener.postMessage(\" + serialized + \",\" + JSON.stringify(allowedOrigin) + \");}}catch(e){}window.close();</script></body></html>\";\n  return new Response(html, {\n    status: success ? 200 : 400,\n    headers: { \"Content-Type\": \"text/html; charset=utf-8\", \"Cache-Control\": \"no-store\", \"Referrer-Policy\": \"no-referrer\" }\n  });\n}\n\nasync function oauthCallback(request: Request): Promise<Response> {\n  const url = new URL(request.url);\n  const error = url.searchParams.get(\"error\");\n  if (error) return callbackPage({ type: \"meli-oauth-error\", error: \"mercadolibre_authorization_denied\" }, false);\n  const code = url.searchParams.get(\"code\") || \"\";\n  const state = url.searchParams.get(\"state\") || \"\";\n  if (!code || !state || code.length > 2048 || state.length !== 64 || !/^[a-f0-9]{64}$/.test(state)) {\n    return callbackPage({ type: \"meli-oauth-error\", error: \"oauth_callback_parameters_invalid\" }, false);\n  }\n  try {\n    if (!clientId || !clientSecret || !Deno.env.get(\"MELI_TOKEN_ENCRYPTION_KEY\")) {\n      throw new Error(\"meli_server_secrets_missing\");\n    }\n    await consumeState(state);\n    const body = new URLSearchParams({\n      grant_type: \"authorization_code\",\n      client_id: clientId,\n      client_secret: clientSecret,\n      code,\n      redirect_uri: redirectUri\n    });\n    const response = await fetch(\"https://api.mercadolibre.com/oauth/token\", {\n      method: \"POST\",\n      headers: { Accept: \"application/json\", \"Content-Type\": \"application/x-www-form-urlencoded\" },\n      body\n    });\n    const token = await response.json();\n    if (!response.ok) throw new Error(\"oauth_exchange_failed\");\n    const saved = await saveConnection(token);\n    return callbackPage({ type: \"meli-oauth-success\", sessionToken: saved.sessionToken, userId: token.user_id }, true);\n  } catch (errorValue) {\n    const codeValue = errorValue instanceof Error ? errorValue.message : \"oauth_callback_failed\";\n    return callbackPage({ type: \"meli-oauth-error\", error: codeValue.slice(0, 100) }, false);\n  }\n}\n\nDeno.serve(async request => {\n  if (request.method === \"GET\" && (new URL(request.url).searchParams.has(\"code\") || new URL(request.url).searchParams.has(\"error\"))) {\n    return await oauthCallback(request);\n  }\n  if (request.method === \"OPTIONS\") {\n    return new Response(null, { status: 204, headers: corsHeaders });\n  }\n  if (request.headers.get(\"origin\") !== allowedOrigin) return fail(\"origin_not_allowed\", 403);\n  if (request.method !== \"POST\") return fail(\"method_not_allowed\", 405);\n  try {\n    const input = await request.json();\n    if (!input || typeof input.action !== \"string\") return fail(\"action_required\");\n    if (input.action === \"authorize\") {\n      if (!clientId || !redirectUri || !supabaseUrl) return fail(\"meli_app_not_configured\", 503);\n      const state = randomHex(32);\n      await db(\"meli_oauth_states\", {\n        method: \"POST\",\n        headers: { Prefer: \"return=minimal\" },\n        body: JSON.stringify({ state_hash: await sha256(state), expires_at: new Date(Date.now() + 10 * 60000).toISOString() })\n      });\n      const auth = new URL(\"https://global-selling.mercadolibre.com/authorization\");\n      auth.searchParams.set(\"response_type\", \"code\");\n      auth.searchParams.set(\"client_id\", clientId);\n      auth.searchParams.set(\"redirect_uri\", redirectUri);\n      auth.searchParams.set(\"state\", state);\n      auth.searchParams.set(\"scope\", \"offline_access read write\");\n      return json({ ok: true, authorization_url: auth.toString() });\n    }\n\n    const sessionToken = request.headers.get(\"x-meli-session\") || \"\";\n    if (!sessionToken) return fail(\"meli_not_connected\", 401);\n    if (input.action === \"disconnect\") {\n      const tokenHash = await sha256(sessionToken);\n      const sessions = await db(\"meli_sessions?token_hash=eq.\" + tokenHash + \"&select=connection_id\");\n      if (Array.isArray(sessions) && sessions[0]?.connection_id) {\n        await db(\"meli_sessions?token_hash=eq.\" + tokenHash, { method: \"DELETE\" });\n        const remaining = await db(\"meli_sessions?connection_id=eq.\" + encodeURIComponent(sessions[0].connection_id) + \"&select=token_hash\");\n        if (!Array.isArray(remaining) || remaining.length === 0) {\n          await db(\"meli_connections?id=eq.\" + encodeURIComponent(sessions[0].connection_id), { method: \"DELETE\" });\n        }\n      }\n      return json({ ok: true, disconnected: true });\n    }\n\n    const ctx = await accessContext(sessionToken);\n    if (input.action === \"status\") {\n      return json({\n        ok: true,\n        connected: true,\n        meli_user_id: ctx.connection.meli_user_id,\n        token_expires_at: ctx.connection.token_expires_at,\n        scope: ctx.connection.scope\n      });\n    }\n    if (input.action === \"item\") {\n      const result = await itemSnapshot(ctx, input.itemId);\n      return json({ ok: true, ...result });\n    }\n    if (input.action === \"ads\") {\n      const result = await getAdMetrics(\n        ctx,\n        input.itemId,\n        typeof input.advertiserId === \"string\" && input.advertiserId ? input.advertiserId : null,\n        input.dateFrom,\n        input.dateTo\n      );\n      return json({ ok: true, ...result });\n    }\n    if (input.action === \"promotion-apply\") {\n      const result = await applyPriceDiscount(ctx, input);\n      return json({ ok: true, ...result });\n    }\n    return fail(\"unsupported_action\");\n  } catch (errorValue) {\n    const message = errorValue instanceof Error ? errorValue.message : \"internal_error\";\n    const status = message === \"meli_session_invalid\" || message === \"meli_session_expired\" ? 401 :\n      message === \"meli_server_secrets_missing\" || message === \"meli_app_credentials_missing\" || message === \"meli_encryption_key_invalid\" ? 503 :\n      (errorValue as any)?.status === 403 ? 403 : (errorValue as any)?.status === 404 ? 404 : 400;\n    return fail(message.slice(0, 100), status);\n  }\n});\n";
assert.ok(meliApiCode.includes('/marketplace/items/'), 'Backend must fetch official item detail');
assert.ok(meliApiCode.includes('/shipping_options/cost'), 'Backend must fetch official item shipping cost');
assert.ok(meliApiCode.includes('net_proceed_after_promotion'), 'Backend must use the Net Proceeds Price Discount flow');
assert.ok(meliApiCode.includes('filters[item_ids]'), 'Backend must search Product Ads by item ID');
assert.ok(meliApiCode.includes('AES-GCM'), 'Mercado Libre tokens must be encrypted at rest');
assert.ok(meliApiCode.includes('oauth_state_invalid_or_expired'), 'OAuth callback must validate one-time state');
assert.ok(feeProxy.includes('new Set(["MLM", "MLB", "MLC", "MCO", "MLA"])'), 'Brazil category-fee lookup must remain enabled');
assert.ok(html.includes('id="meliApiPanel"'), 'Calculator must expose the official item API panel');
assert.ok(html.includes('id="applyMeliPromotionBtn"'), 'Calculator must expose the explicit activity promotion action');
assert.ok(html.includes('id="meliSyncAdsBtn"'), 'Calculator must expose Product Ads API synchronization');
assert.ok(html.includes('活动折扣（卖家承担）'), 'Calculator must label the seller-funded promotion discount');
console.log('ALL 19 TEST SUITES PASSED (OAuth/API, promotion, ads and actual-fee integration).');


// Test 20: API-backed actual fee anchor must require seller-side Net Proceeds shipping_cost.
assert.ok(html.includes('id="useMeliApiReverse"'), 'Net Proceeds reverse must expose an explicit API actual-fee anchor toggle');
assert.ok(html.includes('id="officialFeeListingPrice"'), 'Reverse price must show the pre-discount listing price');
assert.ok(html.includes('id="officialFeeSalePrice"'), 'Reverse price must show the post-discount sale price');
assert.ok(html.includes('id="officialFeeShipping"'), 'Reverse price must show the freight amount');
assert.ok(html.includes('id="officialFeeCommissionAmount"'), 'Reverse price must show the commission amount');
assert.ok(html.includes('id="officialFeeAchievedNet"'), 'Reverse price must show achieved Net Proceeds');
assert.ok(html.includes('shipping_cost_net_proceeds'), 'Frontend must distinguish Net Proceeds shipping_cost from shipping_options fallback');
assert.ok(meliApiCode.includes('/shipping_compensation?weight_unit=g&dimensions_unit=cm'), 'Backend must query official declared/validated package data for eligible free-shipping items');
assert.ok(meliApiCode.includes('package_validation: packageValidation'), 'Backend must return official package validation details');
assert.ok(meliApiCode.includes('PACKAGE_LENGTH') && meliApiCode.includes('PACKAGE_WEIGHT'), 'Backend must return official package attributes');

const amountHelperStart = html.indexOf('function meliApiAmountToUsd(');
const amountHelperEnd = html.indexOf('\nfunction meliApiMoney', amountHelperStart);
const basisHelperStart = html.indexOf('function meliApiPricingBasis(');
const basisHelperEnd = html.indexOf('\nfunction renderMeliApiSnapshot', basisHelperStart);
assert.ok(amountHelperStart >= 0 && amountHelperEnd > amountHelperStart, 'API currency converter must be extractable');
assert.ok(basisHelperStart >= 0 && basisHelperEnd > basisHelperStart, 'API pricing basis helper must be extractable');
const apiBasisContext = { rules: { BR: { siteId: 'MLB', currency: 'BRL' } } };
vm.runInNewContext(
  html.slice(amountHelperStart, amountHelperEnd) + '\n' +
  html.slice(basisHelperStart, basisHelperEnd) + '\nthis.meliApiPricingBasis = meliApiPricingBasis;',
  apiBasisContext
);
const apiItem = {
  item: { id: 'MLB1234567890', site_id: 'MLB', status: 'active', price: 100, currency_id: 'USD' },
  net_currency: 'USD',
  sale_fee: 15,
  shipping_cost_net_proceeds: 8,
  shipping_options_cost: 8.5,
  shipping_options_currency: 'USD',
  other_fee_total: 1,
  shipping_cost_source: 'net_proceeds.additional_concepts.shipping_cost'
};
const apiBasis = apiBasisContext.meliApiPricingBasis(apiItem, 'BR', 5, 'MLB1234567890');
assert.equal(apiBasis.canAnchor, true);
assert.equal(apiBasis.canUseActual, true);
near(apiBasis.effectiveCommissionPct, 15, 1e-8, 'API effective commission percentage');
near(apiBasis.shippingNetUsd, 8, 1e-8, 'Net Proceeds shipping cost');
near(apiBasis.shippingOptionsUsd, 8.5, 1e-8, 'Shipping options cross-check');
near(apiBasis.shippingFeeUsd, 8, 1e-8, 'Prefer seller-side Net Proceeds shipping cost');

const apiFallbackOnly = { ...apiItem, shipping_cost_net_proceeds: null };
const fallbackBasis = apiBasisContext.meliApiPricingBasis(apiFallbackOnly, 'BR', 5, 'MLB1234567890');
assert.equal(fallbackBasis.canUseActual, false, 'Shipping-options fallback must not be used as seller-side actual profit cost');
assert.equal(fallbackBasis.canAnchor, false, 'Shipping-options fallback must not masquerade as Net Proceeds shipping_cost');
near(fallbackBasis.shippingFeeUsd, 8.5, 1e-8, 'Fallback shipping options cost');
const wrongItemBasis = apiBasisContext.meliApiPricingBasis(apiItem, 'BR', 5, 'MLB9999999999');
assert.equal(wrongItemBasis.matches, false, 'Do not apply a different item snapshot');

const apiAnchoredReverse = E.reverseNetToListingPrice({
  netProceeds: 50,
  commissionPct: apiBasis.effectiveCommissionPct,
  discountPct: 10,
  localRate: 5,
  minUsd: 3,
  useOfficialFee: false,
  manualFixedUsd: 0,
  usePairedFreight: false,
  flatFreightUsd: apiBasis.shippingNetUsd,
  miscUsd: apiBasis.otherFeeUsd
});
assert.ok(apiAnchoredReverse, 'API actual-fee reverse solver must return a price');
near(apiAnchoredReverse.shippingUsd, 8, 1e-8, 'API anchored shipping');
near(apiAnchoredReverse.miscUsd, 1, 1e-8, 'API other concepts');
near(apiAnchoredReverse.achievedNet, 50, 0.02, 'API anchored reverse must achieve target Net Proceeds');
assert.ok(apiAnchoredReverse.listingPrice > apiAnchoredReverse.salePrice, 'Seller-funded discount must gross up the listing price');
console.log('ALL 20 TEST SUITES PASSED (API actual sale_fee/shipping_cost anchor, fallback guard, detailed fee rows and package validation).');


// Test 21: Every China-direct target country must retain its own official rate table.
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
console.log('ALL 21 TEST SUITES PASSED (MX/BR/CL/CO/AR country tables and official volumetric weight).');


// Test 22: Expected return loss must reduce pre-ad and post-ad profit.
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
console.log('ALL 22 TEST SUITES PASSED (expected return loss included in pricing and advertising profit).');
