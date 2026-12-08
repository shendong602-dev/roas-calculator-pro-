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
// 20*15*10 / 5000 kg = 0.6 kg = 600 g, greater than the 220 g actual weight.
const tVol = E.resolveWeightTier(sampleRows, 220, [20, 15, 10], null);
assert.equal(tVol.basis, 'volumetric');
near(tVol.weight, 600, 1e-6, 'Official volumetric weight');
assert.equal(tVol.upper, null);

// Inclusive boundary: exactly 250 g belongs to the <=250 g row, not the next row.
const tEdge = E.resolveWeightTier(sampleRows, 250, [10, 10, 10], null);
assert.equal(tEdge.atEdge, true);
near(tEdge.low, 3.6, 1e-6, 'Exact-boundary low freight uses current row');
near(tEdge.high, 7.95, 1e-6, 'Exact-boundary high freight uses current row');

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
const freightMatch = html.match(/const officialFreightData=(\{[\s\S]*?\});\nlet meliApiSnapshot/);
assert.ok(freightMatch, 'Official freight tables must remain embedded in the page');
const freightContext = {};
vm.runInNewContext('this.data = (' + freightMatch[1] + ');', freightContext);
const br500 = freightContext.data.BR.rows.find(row => row[0] === 500);
const br550 = freightContext.data.BR.rows.find(row => row[0] === 550);
near(br500[1], 5.08, 1e-6, 'BR <=500g low rate');
near(br500[2], 11.52, 1e-6, 'BR <=500g high rate');
near(br550[1], 5.47, 1e-6, 'BR <=550g low rate');
near(br550[2], 11.73, 1e-6, 'BR <=550g high rate');

const packageStart = html.indexOf('function packageQuote(site){');
const packageEnd = html.indexOf('\nfunction netRateEstimate', packageStart);
assert.ok(packageStart >= 0 && packageEnd > packageStart, 'Production packageQuote must be extractable for direct regression testing');
const packageCode = html.slice(packageStart, packageEnd);
let packageInputs = { grams: 500, length: 10, width: 10, height: 10, weightRule: 'mx', divisor: null, bill: null, useMeliApiActual: false, meliItemId: '' };
const packageContext = {
  officialFreightData: freightContext.data,
  rules: { BR: { siteId: 'MLB' } },
  meliApiSnapshot: null,
  number: id => packageInputs[id] == null ? null : packageInputs[id],
  $: id => id === 'weightRule' ? { value: packageInputs.weightRule } :
    id === 'useMeliApiActual' ? { checked: packageInputs.useMeliApiActual } :
    id === 'meliItemId' ? { value: packageInputs.meliItemId } : null,
  usd: value => '$' + Number(value).toFixed(2)
};
vm.runInNewContext(packageCode + '\nthis.packageQuote = packageQuote;', packageContext);
const br500Quote = packageContext.packageQuote('BR');
assert.equal(br500Quote.upper, 500);
near(br500Quote.low, 5.08, 1e-6, 'Displayed BR 500g pill low rate');
near(br500Quote.high, 11.52, 1e-6, 'Displayed BR 500g pill high rate');
assert.equal(br500Quote.next[0], 550);

// A true 550 g package must use the 550 g row, with no neighboring-row max substitution.
packageInputs.grams = 550;
const br550Quote = packageContext.packageQuote('BR');
assert.equal(br550Quote.upper, 550);
near(br550Quote.low, 5.47, 1e-6, 'Displayed BR 550g pill low rate');
near(br550Quote.high, 11.73, 1e-6, 'Displayed BR 550g pill high rate');

// A synced active listing must use the official API billable_weight instead of a local estimate.
packageInputs.useMeliApiActual = true;
packageInputs.meliItemId = 'MLB1234567890';
const apiPackageContext = {
  officialFreightData: freightContext.data,
  rules: { BR: { siteId: 'MLB' } },
  meliApiSnapshot: {
    item: { id: 'MLB1234567890', site_id: 'MLB' },
    billable_weight: { value: 650, unit: 'g' }
  },
  number: id => packageInputs[id] == null ? null : packageInputs[id],
  $: id => id === 'weightRule' ? { value: packageInputs.weightRule } :
    id === 'useMeliApiActual' ? { checked: packageInputs.useMeliApiActual } :
    id === 'meliItemId' ? { value: packageInputs.meliItemId } : null,
  usd: value => '
assert.equal(brApiQuote.weight, 650);
assert.equal(brApiQuote.weightBasis, '美客多官方 API 实际计费重');
assert.equal(brApiQuote.upper, 650);

// Invalid actual weight, undersized edges, and insufficient package volume must not be silently priced.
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
console.log('ALL 18 TEST SUITES PASSED (including exact BR freight tier, official volume validation, and API billable weight).');

// Test 19: Official Mercado Libre API integration, activity discount and Product Ads wiring.
const meliApiCode = fs.readFileSync(new URL('../supabase/functions/meli-account/index.ts', import.meta.url), 'utf8');
assert.ok(meliApiCode.includes('/marketplace/items/'), 'Backend must fetch official item detail');
assert.ok(meliApiCode.includes('/shipping_options/cost'), 'Backend must fetch official item shipping cost');
assert.ok(meliApiCode.includes('net_proceeds_after_promotion'), 'Backend must use the Net Proceeds Price Discount flow');
assert.ok(meliApiCode.includes('filters[item_ids]'), 'Backend must search Product Ads by item ID');
assert.ok(meliApiCode.includes('AES-GCM'), 'Mercado Libre access and refresh tokens must be encrypted at rest');
assert.ok(meliApiCode.includes('oauth_state_invalid_or_expired'), 'OAuth callback must validate one-time state');
assert.ok(html.includes('id="meliApiPanel"'), 'Calculator must expose the official item API panel');
assert.ok(html.includes('id="applyMeliPromotionBtn"'), 'Calculator must expose the explicit activity promotion action');
assert.ok(html.includes('id="meliSyncAdsBtn"'), 'Calculator must expose Product Ads API synchronization');
assert.ok(html.includes('活动折扣（卖家承担）'), 'Calculator must label the seller-funded promotion discount');
console.log('ALL 19 TEST SUITES PASSED (including OAuth/API, promotion, ads and actual-fee integration coverage).');
 + Number(value).toFixed(2)
};
vm.runInNewContext(packageCode + '\\nthis.packageQuote = packageQuote;', apiPackageContext);
const brApiQuote = apiPackageContext.packageQuote('BR');
assert.equal(brApiQuote.weight, 650);
assert.equal(brApiQuote.weightBasis, '美客多官方 API 实际计费重');
assert.equal(brApiQuote.upper, 650);

// Invalid actual weight, undersized edges, and insufficient package volume must not be silently priced.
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
console.log('ALL 18 TEST SUITES PASSED (including exact BR freight tier, official volume validation, and API billable weight).');

// Test 19: Official Mercado Libre API integration, activity discount and Product Ads wiring.
const meliApiCode = fs.readFileSync(new URL('../supabase/functions/meli-account/index.ts', import.meta.url), 'utf8');
assert.ok(meliApiCode.includes('/marketplace/items/'), 'Backend must fetch official item detail');
assert.ok(meliApiCode.includes('/shipping_options/cost'), 'Backend must fetch official item shipping cost');
assert.ok(meliApiCode.includes('net_proceeds_after_promotion'), 'Backend must use the Net Proceeds Price Discount flow');
assert.ok(meliApiCode.includes('filters[item_ids]'), 'Backend must search Product Ads by item ID');
assert.ok(meliApiCode.includes('AES-GCM'), 'Mercado Libre access and refresh tokens must be encrypted at rest');
assert.ok(meliApiCode.includes('oauth_state_invalid_or_expired'), 'OAuth callback must validate one-time state');
assert.ok(html.includes('id="meliApiPanel"'), 'Calculator must expose the official item API panel');
assert.ok(html.includes('id="applyMeliPromotionBtn"'), 'Calculator must expose the explicit activity promotion action');
assert.ok(html.includes('id="meliSyncAdsBtn"'), 'Calculator must expose Product Ads API synchronization');
assert.ok(html.includes('活动折扣（卖家承担）'), 'Calculator must label the seller-funded promotion discount');
console.log('ALL 19 TEST SUITES PASSED (including OAuth/API, promotion, ads and actual-fee integration coverage).');
