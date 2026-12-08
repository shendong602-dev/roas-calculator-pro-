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

test('complete unit profit includes every seller-side cost exactly once', () => {
  const unit = engine.computeUnitEconomics({
    salePrice:80, costUsd:20, commissionPct:15, fixedFeeUsd:2,
    shippingUsd:5, storageUsd:1, taxRatePct:5, withholdingUsd:3,
    otherFixedUsd:2, returnLossUsd:4, nonAdVarPct:2
  });
  assert.equal(unit.commissionUsd,12);
  assert.equal(unit.taxTotalUsd,7);
  assert.equal(unit.otherTotalUsd,3.6);
  assert.equal(unit.totalPreAdCost,54.6);
  assert.ok(Math.abs(unit.preAdProfit-25.4)<1e-9);
  assert.ok(Math.abs(unit.preAdMargin-0.3175)<1e-9);
  assert.ok(Math.abs(unit.breakEvenRoas-(80/25.4))<1e-9);
});

test('seller-funded discount is reflected in realized revenue before commission and profit', () => {
  const quote = engine.reverseNetToListingPrice({
    netProceeds:50, commissionPct:16, discountPct:10, localRate:1,
    minUsd:0, useOfficialFee:false, manualFixedUsd:0,
    usePairedFreight:false, flatFreightUsd:0, miscUsd:0
  });
  assert.ok(quote);
  const unit = engine.computeUnitEconomics({
    salePrice:quote.salePrice, costUsd:20, commissionPct:16,
    fixedFeeUsd:quote.fixedFeeUsd, shippingUsd:quote.shippingUsd,
    storageUsd:0, taxRatePct:0, withholdingUsd:0,
    otherFixedUsd:quote.miscUsd, returnLossUsd:0, nonAdVarPct:0
  });
  assert.equal(unit.commissionUsd, quote.salePrice*0.16);
  assert.ok(unit.preAdProfit < quote.salePrice-20);
  assert.ok(quote.salePrice < quote.listingPrice);
});

test('return loss reserve and variable seller fees reduce profit and ad break-even consistently', () => {
  const base = engine.computeUnitEconomics({
    salePrice:100, costUsd:30, commissionPct:15, fixedFeeUsd:2,
    shippingUsd:4, storageUsd:0, taxRatePct:0, withholdingUsd:0,
    otherFixedUsd:0, returnLossUsd:0, nonAdVarPct:0
  });
  const reserved = engine.computeUnitEconomics({
    salePrice:100, costUsd:30, commissionPct:15, fixedFeeUsd:2,
    shippingUsd:4, storageUsd:0, taxRatePct:0, withholdingUsd:0,
    otherFixedUsd:0, returnLossUsd:5, nonAdVarPct:3
  });
  assert.equal(base.preAdProfit,49);
  assert.equal(reserved.preAdProfit,41);
  assert.ok(reserved.breakEvenRoas > base.breakEvenRoas);
});

test('ad spend allocation reconciles ad-only CPA, blended unit profit and campaign profit', () => {
  const unit = engine.computeUnitEconomics({
    salePrice:80, costUsd:20, commissionPct:15, fixedFeeUsd:2,
    shippingUsd:5, storageUsd:1, taxRatePct:5, withholdingUsd:3,
    otherFixedUsd:2, returnLossUsd:4, nonAdVarPct:2
  });
  const ad = engine.computeAdMetrics(unit, {
    mode:'budget', adSpend:10, adRoas:4, adSharePct:50
  });
  assert.equal(ad.adSales,40);
  assert.equal(ad.totalSales,80);
  assert.equal(ad.adOrders,0.5);
  assert.equal(ad.totalOrders,1);
  assert.equal(ad.cpa,20);
  assert.equal(ad.blendedAdPerUnit,10);
  assert.ok(Math.abs(ad.postAdUnitProfitAdOnly-5.4)<1e-9);
  assert.ok(Math.abs(ad.postAdUnitProfitBlended-15.4)<1e-9);
  assert.ok(Math.abs(ad.totalCampaignProfit-15.4)<1e-9);
  assert.equal(ad.tacos,12.5);
});

test('actual ad review mode derives ROAS and campaign profit from recorded sales and spend', () => {
  const unit = engine.computeUnitEconomics({
    salePrice:50, costUsd:20, commissionPct:10, fixedFeeUsd:0,
    shippingUsd:0, storageUsd:0, taxRatePct:0, withholdingUsd:0,
    otherFixedUsd:0, returnLossUsd:0, nonAdVarPct:0
  });
  const ad = engine.computeAdMetrics(unit, {
    mode:'actual', adSpend:20, adSales:100, adSharePct:50
  });
  assert.equal(ad.roas,5);
  assert.equal(ad.totalSales,200);
  assert.equal(ad.totalOrders,4);
  assert.equal(ad.blendedAdPerUnit,5);
  assert.equal(ad.totalCampaignProfit,80);
});

test('realistic discounted product reconciles seller costs, returns and actual ad spend', () => {
  // Example: $29.99 listing, seller-funded 10% discount, $9 landed cost,
  // $3.50 seller freight, $0.40 storage, 5% return rate and actual ad data.
  const listingPrice = 29.99;
  const salePrice = Math.round(listingPrice * 0.90 * 100) / 100;
  assert.equal(salePrice, 26.99);
  const landedCost = 8 + 1;
  const returnLossReserve = (landedCost + 3.50 + 0.40) * 0.05;
  const unit = engine.computeUnitEconomics({
    salePrice, costUsd:landedCost, commissionPct:16, fixedFeeUsd:0,
    shippingUsd:3.50, storageUsd:0.40, taxRatePct:0, withholdingUsd:0,
    otherFixedUsd:0, returnLossUsd:returnLossReserve, nonAdVarPct:1
  });
  assert.ok(Math.abs(unit.commissionUsd-4.3184)<1e-9);
  assert.ok(Math.abs(unit.returnLossUsd-0.645)<1e-9);
  assert.ok(Math.abs(unit.preAdProfit-8.8567)<1e-9);

  const ad = engine.computeAdMetrics(unit, {
    mode:'actual', adSpend:40, adSales:200, adSharePct:60
  });
  assert.equal(ad.roas,5);
  assert.ok(Math.abs(ad.totalSales-(200/0.6))<1e-9);
  assert.ok(Math.abs(ad.totalOrders-(200/0.6/salePrice))<1e-9);
  const expectedBlendedAdPerUnit = 40 / (200 / 0.6 / salePrice);
  assert.ok(Math.abs(ad.blendedAdPerUnit-expectedBlendedAdPerUnit)<1e-9);
  assert.ok(Math.abs(ad.postAdUnitProfitBlended-(unit.preAdProfit-expectedBlendedAdPerUnit))<1e-9);
  assert.ok(Math.abs(ad.totalCampaignProfit-(ad.totalOrders*unit.preAdProfit-40))<1e-9);
  assert.ok(Math.abs(ad.totalCampaignProfit-((200 / 0.6 / salePrice) * unit.preAdProfit - 40))<1e-9);
});

test('buyer-paid freight is used as a platform tail-cost fallback without double counting', () => {
  const resolve = engine.resolvePlatformTailFreight;
  assert.equal(typeof resolve, 'function');
  const buyerFallback = resolve({buyerPaidShippingUsd:6.50,buyerPaysShipping:true});
  assert.deepEqual(
    {amount:buyerFallback.amount,source:buyerFallback.source,estimated:buyerFallback.estimated},
    {amount:6.50,source:'buyer_paid_fallback',estimated:true}
  );
  assert.equal(resolve({platformShippingUsd:4.25,manualShippingUsd:3.50,buyerPaidShippingUsd:6.50,buyerPaysShipping:true}).amount,4.25);
  assert.equal(resolve({manualShippingUsd:3.50,buyerPaidShippingUsd:6.50,buyerPaysShipping:true}).amount,6.50);
  assert.equal(resolve({manualShippingUsd:0,buyerPaidShippingUsd:6.50,buyerPaysShipping:true}).amount,6.50);
  assert.equal(resolve({manualShippingUsd:3.50,buyerPaidShippingUsd:6.50,buyerPaysShipping:false}).amount,3.50);
  assert.equal(resolve({buyerPaidShippingUsd:6.50,buyerPaysShipping:false}).amount,null);
  assert.equal(resolve({buyerPaidShippingUsd:6.50,buyerPaysShipping:true,fullyManaged:true}).amount,0);

  const unit = engine.computeUnitEconomics({
    salePrice:50, costUsd:20, commissionPct:10, fixedFeeUsd:0,
    shippingUsd:buyerFallback.amount, storageUsd:0, taxRatePct:0, withholdingUsd:0,
    otherFixedUsd:0, returnLossUsd:0, nonAdVarPct:0
  });
  assert.equal(unit.shippingUsd,6.50);
  assert.equal(unit.preAdProfit,18.50);
  const ad = engine.computeAdMetrics(unit, {
    mode:'budget', adSpend:5, adRoas:5, adSharePct:100
  });
  assert.equal(ad.postAdUnitProfitBlended,8.50);
  assert.equal(ad.totalCampaignProfit,4.25);
  assert.match(html, /buyerShippingOut/);
  assert.match(html, /buyerPaidShippingUsd: buyerShippingUsd/);
  assert.match(html, /平台尾程物流费（计入利润）/);
});

test('direct shipping reverse pricing prioritizes actual platform shipping_cost then buyer-paid fallback', () => {
  assert.match(html, /const netReverseFreightResolution = MeliCalcEngine\.resolvePlatformTailFreight\(/);
  assert.match(html, /platformShippingUsd: importedPlatformShipping/);
  assert.match(html, /manualShippingUsd: inDollars\(number\('shipping'\)\)/);
  assert.match(html, /buyerPaidShippingUsd: buyerShippingUsd/);
  assert.match(html, /const netReverseShipping = netReverseFreightResolution\.amount/);
  assert.match(html, /const flatFreightResolution = resolveTailFreight\(quote\)/);
  assert.match(html, /const ratesReady = fullyManaged \? true/);
});

test('net-proceeds profit uses unit economics and deducts platform tail freight only once', () => {
  const quote = engine.reverseNetToListingPrice({
    netProceeds:38.50, commissionPct:10, discountPct:0, localRate:5.6,
    minUsd:0, useOfficialFee:false, manualFixedUsd:0,
    usePairedFreight:false, flatFreightUsd:6.50, miscUsd:0
  });
  assert.ok(quote);
  assert.equal(quote.listingPrice,50);
  const unit = engine.computeUnitEconomics({
    salePrice:quote.salePrice, costUsd:20, commissionPct:10,
    fixedFeeUsd:quote.fixedFeeUsd, shippingUsd:quote.shippingUsd,
    storageUsd:0, taxRatePct:0, withholdingUsd:0,
    otherFixedUsd:0, returnLossUsd:0, nonAdVarPct:0
  });
  assert.equal(unit.preAdProfit,18.50);
  assert.equal(quote.netProceeds-20,18.50);
  assert.notEqual(quote.netProceeds-20-quote.shippingUsd,unit.preAdProfit);
  assert.match(html, /const netProfitUnit = cost != null && extra != null && activeReturnLoss != null/);
  assert.match(html, /shippingUsd:netReverse\.shippingUsd/);
  assert.match(html, /const netProfitEst = netProfitUnit\?\.preAdProfit \?\? null/);
  assert.doesNotMatch(html, /netReverse\.netProceeds[^;]*-\s*\(shipping\s*\?\?\s*0\)/);
});

test('actual ad spend is deducted once from campaign contribution profit', () => {
  const unit = engine.computeUnitEconomics({
    salePrice:100, costUsd:30, commissionPct:10, fixedFeeUsd:0,
    shippingUsd:0, storageUsd:0, taxRatePct:0, withholdingUsd:0,
    otherFixedUsd:0, returnLossUsd:0, nonAdVarPct:0
  });
  const ad = engine.computeAdMetrics(unit, {
    mode:'actual', adSpend:30, adSales:150, adSharePct:50
  });
  const expected = ad.totalOrders * unit.preAdProfit - 30;
  assert.ok(Math.abs(ad.totalCampaignProfit-expected)<1e-9);
  assert.ok(Math.abs(ad.totalCampaignProfit-(ad.totalOrders*60-30))<1e-9);
});

test('legacy direct-shipping drafts migrate once to buyer-paid freight without overwriting later choices', () => {
  const migration = html.match(/const buyerShippingPreferenceMigrationKey = 'meli-buyer-shipping-default-migrated-v3';([\s\S]*?)\nfunction chooseMode/);
  assert.ok(migration, 'one-time freight preference migration must exist');
  const storage = new Map();
  const box = {checked:false};
  const sandbox = {
    mode:'standard',
    localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)},
    $(id){return id==='fulfillment'?{value:'direct'}:box;}
  };
  vm.runInNewContext("const buyerShippingPreferenceMigrationKey='meli-buyer-shipping-default-migrated-v3';" + migration[1].replace(/^\s*\n/,'') + "\nthis.runMigration=migrateBuyerShippingPreference;",sandbox);
  sandbox.runMigration();
  assert.equal(box.checked,true);
  assert.equal(storage.get('meli-buyer-shipping-default-migrated-v3'),'1');
  box.checked=false;
  sandbox.runMigration();
  assert.equal(box.checked,false,'after migration a seller may deliberately switch to seller-paid freight');
});

test('startup applies buyer-paid default after restoring legacy saved drafts', () => {
  const restoreAt = html.indexOf('restore(lastDraft.values)');
  const migrationAt = html.indexOf('migrateBuyerShippingPreference();');
  const firstUpdateAt = html.indexOf('update();', migrationAt);
  assert.ok(restoreAt >= 0 && migrationAt > restoreAt && firstUpdateAt > migrationAt,
    'migration must run after restoring the saved draft and before the first calculation');
  assert.match(html, /const buyerShippingPreferenceMigrationKey = 'meli-buyer-shipping-default-migrated-v3'/);
});

test('net proceeds reverse uses buyer-paid freight as fallback and does not treat buyer-paid as zero freight', () => {
  assert.match(html, /const netReverseFreightResolution = MeliCalcEngine\.resolvePlatformTailFreight\(/);
  assert.match(html, /const netReverseShipping = netReverseFreightResolution\.amount/);
  assert.match(html, /const buyerPaysShipping = mode === 'semi' \|\| mode === 'full' \|\| \$\('buyerPaysShipping'\)\.checked/);
  assert.doesNotMatch(html, /const manualNetShipping = buyerPaysShipping \? 0/);
  assert.doesNotMatch(html, /if \(buyerPaysShipping\) return 0/);
});

test('confirming zero platform tail freight also selects buyer-paid shipping mode', () => {
  assert.match(html, /\$\('noShipping'\)\.addEventListener\('click',\(\)=>\{[\s\S]*?\$\('buyerPaysShipping'\)\.checked = true;[\s\S]*?\$\('shipping'\)\.value = '0';/);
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
  assert.match(html, /buyerShippingRateKey='meli-buyer-shipping-rate-cards-v1'/);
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
  // Simulate a stale/corrupted browser-side buyer freight table from an older release.
  store.set('meli-buyer-shipping-rate-cards-v1', JSON.stringify({
    MX: { name: 'broken', currency: 'MXN', rule: 'dim', divisor: 0, boundary: 'inclusive', rows: 'not-an-array' },
    US: { name: 'foreign site', currency: 'USD', rule: 'gross', divisor: 0, boundary: 'inclusive', rows: [[500, 3.5]] }
  }));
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
  assert.ok(html.includes("required:costUsd+otherFixed+returnLossEst+withholdingUsd+(goalType==='margin'?0:goalVal)"));
  assert.ok(html.includes("required:costUsd+otherFixed+returnLossEstimate+withholdingUsd+(goalMode==='margin'?0:goalVal)"));
  const retained = "retained:1-commPct/100-taxRatePct/100-nonAdVarPct/100-";
  assert.ok(html.includes(retained + "(goalType==='margin'?goalVal/100:0)"));
  assert.ok(html.includes(retained + "(goalMode==='margin'?goalVal/100:0)"));
  assert.ok(html.includes("storageUsd:0,taxRatePct,withholdingUsd"));
  assert.ok(html.includes("nonAdVarPct"));
});

test('net-proceeds multi-site and batch profit include seller-side tax and variable costs not already in platform settlement', () => {
  assert.ok(html.includes("otherFixedUsd:otherFixed+(rev.miscUsd||0),returnLossUsd:returnLoss,nonAdVarPct"));
  assert.ok(html.includes("otherFixedUsd:otherFixed+miscUsd,returnLossUsd:returnLoss,nonAdVarPct"));
});

test('domestic handoff freight is excluded from calculator UI and seller cost calculations', () => {
  assert.doesNotMatch(html, /id="firstLegCny"/);
  assert.match(html, /id="weightRateCard"[^>]*hidden/);
  assert.match(html, /id="cainiaoOption"[^>]*hidden/);
  assert.match(html, /text\('costOutLabel', '采购成本 \+ 贴标与入仓'\)/);
  assert.match(html, /国内交运费用已计入贴标与入仓成本，不再单独扣除/);
});

test('package dimensions remain available for buyer shipping weight calculations', () => {
  for (const id of ['grams','length','width','height','bill','buyerShippingPaid']) assert.match(html,new RegExp('id="'+id+'"'));
  assert.match(html, /buyerShippingRateKey='meli-buyer-shipping-rate-cards-v1'/);
});

test('buyer-paid marketplace freight stays separate from revenue and can estimate platform tail cost', () => {
  assert.match(html, /text\('buyerShippingOut',[\s\S]*?buyerShippingUsd/);
  assert.match(html, /买家支付给美客多的运费（单独展示；缺少实际 shipping_cost 时可作尾程估算）/);
  assert.match(html, /buyerShippingAutoSnapshot/);
  assert.match(html, /function syncBuyerShippingCard\(\)/);
  assert.match(html, /此金额单独展示、不作为卖家收入；缺少实际 shipping_cost 时/);
  const update = html.match(/function update\(\) \{([\s\S]*?)\n\}\n\nfunction /);
  assert.ok(update);
  assert.match(update[1], /const buyerShippingUsd = buyerShippingInput == null/);
  assert.match(update[1], /buyerPaidShippingUsd: buyerShippingUsd/);
  assert.match(html, /const unitReady = ctx.salePrice > 0 && ctx.costUsd != null && ctx.shippingUsd != null && ctx.returnLossUsd != null/);
  assert.match(html, /shippingUsd:\(isNetReverseMode&&netReverse\)\?netReverse\.shippingUsd/);
  assert.match(update[1], /text\('buyerShippingOut'/);
  assert.doesNotMatch(update[1], /sales\s*\+\s*buyerShippingUsd|buyerShippingUsd\s*\+\s*sales/);
});

test('buyer shipping estimator uses site-specific saved cards and package volumetric divisor', () => {
  assert.match(html, /const buyerShippingCardsRaw=readSaved\(buyerShippingRateKey,\{\}\)/);
  assert.match(html, /const site=\$\('site'\)\.value, card=buyerShippingCards\[site\]/);
  assert.match(html, /MeliCalcEngine\.resolveHandoffWeight\(\{/);
  assert.match(html, /MeliCalcEngine\.resolveHandoffBand\(card\.rows,weight\.weight,card\.boundary\)/);
  assert.match(html, /setBuyerShippingQuote\(match\.amount,card\.currency\)/);
});

test('five-site comparison uses each site buyer freight card as fallback instead of assuming zero', () => {
  assert.match(html, /const buyerShippingUsdForSite = site =>/);
  assert.match(html, /const card = buyerShippingCards\[site\]/);
  assert.match(html, /const shippingForSite = site => MeliCalcEngine\.resolvePlatformTailFreight/);
  assert.match(html, /buyerPaidShippingUsd: buyerShippingUsdForSite\(site\)/);
  assert.match(html, /const manualShippingUsd = shippingForSite\(site\)/);
  assert.doesNotMatch(html, /buyerPays \? 0 : amountToUsd/);
});

test('official category fee lookup accepts zero-percent rates and retries failed lookups', () => {
  assert.match(html, /Number\.isFinite\(quote\.rate\)&&quote\.rate>=0&&quote\.rate<100/);
  assert.match(html, /!v\?\.error&&Number\.isFinite\(rate\)&&rate>=0&&rate<100/);
  assert.match(html, /if\(!officialCatCache\.has\(k\)&&fetchedFor===k\)fetchedFor=''/);
  const zero = engine.resolveCategoryCommission({
    mode: 'standard', site: 'MX', fulfillment: 'direct', plan: 'Classic',
    rootCategory: 'Electronics, Audio and Video', customRate: null, liveRate: 0
  });
  assert.equal(zero.rate, 0);
  assert.equal(zero.source, 'live');
});

test('saved exact store commission takes precedence over official and category reference rates', () => {
  const custom = engine.resolveCategoryCommission({
    mode: 'standard', site: 'MX', fulfillment: 'direct', plan: 'Premium',
    rootCategory: 'Clothing and Accessories', customRate: 14.25, liveRate: 17.5
  });
  assert.equal(custom.rate, 14.25);
  assert.equal(custom.source, 'custom');
  const live = engine.resolveCategoryCommission({
    mode: 'standard', site: 'MX', fulfillment: 'direct', plan: 'Premium',
    rootCategory: 'Clothing and Accessories', customRate: null, liveRate: 17.5
  });
  assert.equal(live.rate, 17.5);
  assert.equal(live.source, 'live');
});



test('buyer shipping saved cards are validated and malformed browser storage cannot break startup', () => {
  const block = html.match(/function normalizeBuyerShippingCards\(saved\) \{([\s\S]*?)\n\}/);
  assert.ok(block, 'buyer shipping card normalizer must exist');
  const currencies = {MX:'MXN',BR:'BRL',CL:'CLP',CO:'COP',AR:'ARS'};
  const rules = Object.fromEntries(Object.entries(currencies).map(([site,currency]) => [site,{name:site,currency}]));
  const sandbox = {rules,Object,buyerCurrencyForSite:site=>rules[site]?.currency||'USD'};
  vm.runInNewContext('this.normalize = function(saved) {' + block[1] + String.fromCharCode(10) + '}', sandbox);
  const good = {MX:{name:'MX table',currency:'MXN',rule:'dim',divisor:5000,boundary:'inclusive',rows:[[500,30],[1000,45]]}};
  const result = sandbox.normalize(good);
  assert.equal(result.MX.rows.length,2);
  assert.equal(result.MX.currency,'MXN');
  assert.deepEqual(Object.keys(sandbox.normalize({MX:{rows:'broken'},US:good.MX})),[]);
  assert.deepEqual(Object.keys(sandbox.normalize({MX:{name:'bad',currency:'MXN',rule:'dim',divisor:0,boundary:'inclusive',rows:[[500,30]]}})),[]);
});

test('empty buyer shipping rate tables return a clear validation error', () => {
  assert.match(html, /if\s*\(!source\)\s*throw new Error\('请至少填写一档重量和对应运费。'\)/);
});


test('malformed saved buyer shipping cards are discarded before runtime lookup', () => {
  assert.match(html, /const buyerShippingCardsRaw=readSaved\(buyerShippingRateKey,\{\}\)/);
  assert.match(html, /const buyerShippingCards=normalizeBuyerShippingCards\(buyerShippingCardsRaw\)/);
  assert.doesNotMatch(html, /Object\.assign\(buyerShippingCards,normalizeBuyerShippingCards/);
  const currencies = {MX:'MXN',BR:'BRL',CL:'CLP',CO:'COP',AR:'ARS'};
  const rules = Object.fromEntries(Object.entries(currencies).map(([site,currency]) => [site,{name:site,currency}]));
  const block = html.match(/function normalizeBuyerShippingCards\(saved\) \{([\s\S]*?)\n\}/);
  const sandbox = {rules,Object,buyerCurrencyForSite:site=>rules[site]?.currency||'USD'};
  vm.runInNewContext('this.normalize = function(saved) {' + block[1] + String.fromCharCode(10) + '}', sandbox);
  const valid = {currency:'MXN',rule:'dim',divisor:5000,boundary:'inclusive',rows:[[500,30]]};
  const normalized = sandbox.normalize({MX:valid,BR:{...valid,rows:'corrupt'},US:valid});
  assert.deepEqual(Object.keys(normalized),['MX']);
  assert.equal(normalized.BR,undefined);
  assert.equal(normalized.US,undefined);
  assert.deepEqual(Object.keys(sandbox.normalize({MX:{...valid,currency:'COP'},BR:{...valid,currency:'MXN'}})),[]);
  assert.equal(sandbox.normalize({MX:{...valid,currency:'MXN'}}).MX.currency,'MXN');
});

test('switching between Classic and Premium updates default commission immediately (MX +4.5%, BR 12.5% -> 16.5%)', () => {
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
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}', json: async () => ({}) }),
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
  vm.runInContext(mainScript + '\n;globalThis.__plan = { onPlanOrSiteCommissionChange, defaultCommissionForMode };', sb);
  assert.equal(elemMap.get('commission').value, '16', 'MX Classic default commission starts at 16%');
  elemMap.get('catPlan').value = 'Premium';
  sb.__plan.onPlanOrSiteCommissionChange();
  assert.equal(elemMap.get('commission').value, '20.5', 'MX Premium default commission updates to 20.5% (+4.5%)');
  elemMap.get('site').value = 'BR';
  elemMap.get('catPlan').value = 'Classic';
  sb.__plan.onPlanOrSiteCommissionChange();
  assert.equal(elemMap.get('commission').value, '12.5', 'BR Classic official commission updates to 12.5%');
  elemMap.get('catPlan').value = 'Premium';
  sb.__plan.onPlanOrSiteCommissionChange();
  assert.equal(elemMap.get('commission').value, '16.5', 'BR Premium official commission updates to 16.5%');
});
