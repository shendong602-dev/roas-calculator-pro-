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

test('buyer shipping (receiver.cost) and seller shipping (senders.cost) are strictly separated across all 4 scenarios', () => {
  const resolve = engine.resolvePlatformTailFreight;
  assert.equal(typeof resolve, 'function');
  // 1) Buyer-paid only: seller cost is 0, buyer shipping is display-only metadata
  const buyerOnly = resolve({buyerPaidShippingUsd:6.50, buyerPaysShipping:true});
  assert.deepEqual(
    {amount:buyerOnly.amount, buyerAmount:buyerOnly.buyerAmount, source:buyerOnly.source, estimated:buyerOnly.estimated},
    {amount:0, buyerAmount:6.50, source:'buyer_paid_only', estimated:false}
  );
  // 2) Seller-paid only: uses seller shipping_cost / manual shipping
  const sellerOnly = resolve({manualShippingUsd:4.80, buyerPaidShippingUsd:null, buyerPaysShipping:false});
  assert.equal(sellerOnly.amount, 4.80);
  assert.equal(sellerOnly.buyerAmount, null);
  assert.equal(resolve({buyerPaidShippingUsd:6.50, buyerPaysShipping:false}).amount, null);
  // 3) Shared/split: seller senders[].cost takes top priority; buyer receiver.cost kept separate
  const splitPlatform = resolve({platformShippingUsd:4.25, manualShippingUsd:3.50, buyerPaidShippingUsd:6.50, buyerPaysShipping:true});
  assert.equal(splitPlatform.amount, 4.25);
  assert.equal(splitPlatform.buyerAmount, 6.50);
  const splitManual = resolve({manualShippingUsd:3.50, buyerPaidShippingUsd:6.50, buyerPaysShipping:true});
  assert.equal(splitManual.amount, 3.50);
  assert.equal(splitManual.buyerAmount, 6.50);
  // 4) Seller-paid = 0: explicit 0 genuinely means seller shipping is $0.00 even when buyer shipping is filled
  const sellerZero = resolve({manualShippingUsd:0, buyerPaidShippingUsd:6.50, buyerPaysShipping:true});
  assert.equal(sellerZero.amount, 0);
  assert.equal(sellerZero.source, 'manual_seller_shipping');
  assert.equal(sellerZero.buyerAmount, 6.50);
  assert.equal(resolve({buyerPaidShippingUsd:6.50, buyerPaysShipping:true, fullyManaged:true}).amount, 0);

  // Return loss uses ONLY seller logistics cost (never double-counting buyer-paid shipping)
  const scenBuyerOnly = engine.evaluateScenario({
    salePrice:50, costUsd:20, commissionPct:10, fixedFeeUsd:0,
    sellerShippingUsd:buyerOnly.amount, buyerShippingUsd:buyerOnly.buyerAmount,
    returnRatePct:10
  });
  assert.equal(scenBuyerOnly.shippingUsd, 0);
  assert.equal(scenBuyerOnly.returnLossUsd, 2.0);
  assert.equal(scenBuyerOnly.preAdProfit, 23.0);

  const scenSplit = engine.evaluateScenario({
    salePrice:50, costUsd:20, commissionPct:10, fixedFeeUsd:0,
    sellerShippingUsd:splitManual.amount, buyerShippingUsd:splitManual.buyerAmount,
    returnRatePct:10
  });
  assert.equal(scenSplit.shippingUsd, 3.50);
  assert.equal(scenSplit.returnLossUsd, 2.35);
  assert.match(html, /buyerShippingOut/);
  assert.match(html, /卖家实付尾程运费（计入成本）/);
});

test('direct shipping reverse pricing uses official IDS weight-tier table by default and prioritizes platform shipping_cost', () => {
  assert.match(html, /const useOfficialIdsFreight = !fullyManaged && !buyerPaysShipping && !paired && importedPlatformShipping == null && quote == null && cainiaoAuto != null && local > 0 && logistics === 'direct'/);
  assert.match(html, /const netReverseFreightResolution = useOfficialIdsFreight/);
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

test('legacy direct-shipping drafts migrate once to official IDS seller-included freight without overwriting later choices', () => {
  const migration = html.match(/const buyerShippingPreferenceMigrationKey = 'meli-official-ids-freight-default-v5';([\s\S]*?)\nfunction chooseMode/);
  assert.ok(migration, 'one-time official IDS freight preference migration must exist');
  const storage = new Map();
  const box = {checked:true};
  const sandbox = {
    mode:'standard',
    localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)},
    $(id){return id==='fulfillment'?{value:'direct'}:box;}
  };
  vm.runInNewContext("const buyerShippingPreferenceMigrationKey='meli-official-ids-freight-default-v5';" + migration[1].replace(/^\s*\n/,'') + "\nthis.runMigration=migrateBuyerShippingPreference;",sandbox);
  sandbox.runMigration();
  assert.equal(box.checked,false);
  assert.equal(storage.get('meli-official-ids-freight-default-v5'),'1');
  box.checked=true;
  sandbox.runMigration();
  assert.equal(box.checked,true,'after migration a seller may deliberately switch to buyer-paid ($0 seller shipping)');
});

test('startup applies official IDS freight default after restoring legacy saved drafts', () => {
  const restoreAt = html.indexOf('restore(lastDraft.values)');
  const migrationAt = html.indexOf('migrateBuyerShippingPreference();');
  const firstUpdateAt = html.indexOf('update();', migrationAt);
  assert.ok(restoreAt >= 0 && migrationAt > restoreAt && firstUpdateAt > migrationAt,
    'migration must run after restoring the saved draft and before the first calculation');
  assert.match(html, /const buyerShippingPreferenceMigrationKey = 'meli-official-ids-freight-default-v5'/);
});

test('net proceeds reverse uses official IDS piecewise freight or platform shipping_cost and never double-counts buyer freight', () => {
  assert.match(html, /const netReverseFreightResolution = useOfficialIdsFreight/);
  assert.match(html, /const netReverseShipping = netReverseFreightResolution\.amount/);
  assert.match(html, /const buyerPaysShipping = mode === 'semi' \|\| mode === 'full' \|\| \$\('buyerPaysShipping'\)\.checked/);
  assert.doesNotMatch(html, /const manualNetShipping = buyerPaysShipping \? 0/);
  assert.doesNotMatch(html, /if \(buyerPaysShipping\) return 0/);
});

test('confirming zero platform tail freight sets seller shipping to genuine 0 and clears platform override', () => {
  assert.match(html, /\$\('noShipping'\)\.addEventListener\('click',\(\)=>\{[\s\S]*?\$\('shipping'\)\.value = '0';/);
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
  assert.match(html, /卖家实付尾程运费（计入成本）/);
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
  assert.match(html, /commissionRaw===''\?\(commInfo\?\.rate\?\?defaultCommissionForMode\(mode, plan, site\)\):Number\(commissionRaw\)/);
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
  assert.match(multi[1], /evaluateScenario/);
  assert.match(batch[1], /evaluateScenario/);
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
  assert.ok(html.includes("otherFixedUsd:otherFixed+(rev.miscUsd||0),returnRatePct,returnLossOverride,nonAdVarPct"));
  assert.ok(html.includes("otherFixedUsd:otherFixed+miscUsd,returnRatePct,returnLossOverride,nonAdVarPct"));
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

test('buyer-paid marketplace freight stays strictly separate from seller revenue and seller cost', () => {
  assert.match(html, /text\('buyerShippingOut',[\s\S]*?buyerShippingUsd/);
  assert.match(html, /买家支付给美客多的运费（receiver\.cost，仅买家费用展示，不计入卖家成本或收入）/);
  assert.match(html, /buyerShippingAutoSnapshot/);
  assert.match(html, /function syncBuyerShippingCard\(\)/);
  assert.match(html, /此金额仅独立展示，不计入卖家成本或卖家收入/);
  const update = html.match(/function update\(\) \{([\s\S]*?)\n\}\n\nfunction /);
  assert.ok(update);
  assert.match(update[1], /const buyerShippingUsd = buyerShippingInput == null/);
  assert.match(update[1], /buyerPaidShippingUsd: buyerShippingUsd/);
  assert.doesNotMatch(update[1], /cainiao_auto_fallback/);
  assert.doesNotMatch(update[1], /sales\s*\+\s*buyerShippingUsd|buyerShippingUsd\s*\+\s*sales/);
});

test('buyer shipping estimator uses site×mode×fulfillment scoped cards, volumetric divisor, and infinite top band', () => {
  assert.match(html, /const buyerShippingCardsRaw=readSaved\(buyerShippingRateKey,\{\}\)/);
  assert.match(html, /function buyerShippingScopeKey\(/);
  assert.match(html, /function getBuyerShippingCard\(/);
  assert.match(html, /MeliCalcEngine\.resolveHandoffWeight\(\{/);
  assert.match(html, /MeliCalcEngine\.resolveHandoffBand\(card\.rows,weight\.weight,card\.boundary\)/);
  assert.match(html, /setBuyerShippingQuote\(match\.amount,card\.currency\)/);
});

test('five-site comparison applies official IDS weight-tier international shipping by default while preserving buyer-paid override', () => {
  const multi = html.match(/function computeMultiSiteComparison\(\) \{([\s\S]*?)\n\}\n\nfunction renderMultiSiteComparison/);
  assert.ok(multi);
  assert.match(multi[1], /const buyerShippingUsdForSite = site =>/);
  assert.match(multi[1], /getBuyerShippingCard\(site, mode/);
  assert.match(multi[1], /const siteIds = lookupCainiaoAutoFreight\(site\)/);
  assert.match(multi[1], /MeliCalcEngine\.resolvePlatformTailFreight/);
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


test('Phase 2: readFreightRows and normalizeBuyerShippingCards support infinite top weight band and site×mode×fulfillment scoping', () => {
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
    site: 'MX', fulfillment: 'direct', pricingBasis: 'gross', goalType: 'amount',
    weightRule: 'mx', catPlan: 'Classic', commissionMode: 'manual', fixedMode: 'official',
    thresholdBasis: 'sale', globalRateMode: 'apply', bridgeFixedMode: 'official',
    bridgeFreight: 'cainiao', adInputMode: 'budget', published: 'draft',
    singleBand: 'unknown', freightMode: 'single', buyerShippingUse: 'manual',
    buyerShippingCurrency: 'MXN', weightRateRule: 'dim', weightRateBoundary: 'inclusive'
  })) { if (elemMap.has(k)) elemMap.get(k).value = v; }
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
  vm.runInContext(mainScript + '\n;globalThis.__p2 = { readFreightRows, normalizeBuyerShippingCards, buyerShippingMatch, buyerShippingScopeKey };', sb);

  const rows = sb.__p2.readFreightRows('500 35\n2000 68\n∞ 145', false);
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [[500, 35], [2000, 68], [null, 145]]);
  assert.throws(() => sb.__p2.readFreightRows('∞ 100\n2000 120', false), /最后一行/);

  const normalized = sb.__p2.normalizeBuyerShippingCards({
    'MX|standard|direct': { name: 'MX Direct', currency: 'MXN', rule: 'dim', divisor: 5000, boundary: 'inclusive', rows },
    'BR|fti|direct': { name: 'BR FTI', currency: 'BRL', rule: 'dim', divisor: 6000, boundary: 'exclusive', rows: [[1000, 22], [null, 55]] },
    'AR|semi|semi': { name: 'AR Semi', currency: 'ARS', rule: 'gross', divisor: 0, boundary: 'inclusive', rows: [[1000, 5000], [null, 12000]] },
    'CL|standard|warehouse': { name: 'CL Full', currency: 'CLP', rule: 'dim', divisor: 5000, boundary: 'inclusive', rows: [[15000, 9900], [null, 19900]] },
    'CO|standard|direct': { name: 'CO Direct', currency: 'COP', rule: 'dim', divisor: 5000, boundary: 'inclusive', rows: [[500, 18000], [null, 45000]] }
  });
  assert.equal(Object.keys(normalized).length, 5);

  const hitInf = sb.__p2.buyerShippingMatch('MX', normalized['MX|standard|direct'], {
    actualGrams: 400, dimensionsCm: [40, 30, 20], platformBillableGrams: null
  });
  assert.equal(hitInf.weight, 4800);
  assert.equal(hitInf.basis, 'volumetric');
  assert.equal(hitInf.amount, 145);
  assert.match(hitInf.bandLabel, /最高无限档/);
});

test('Phase 3: five-country commissions isolate MX from non-MX sites, disable AR Premium, and mark estimates clearly', () => {
  const brStd = engine.resolveCategoryCommission({ mode: 'standard', site: 'BR', fulfillment: 'direct', plan: 'Classic', rootCategory: 'Electronics, Audio and Video' });
  assert.equal(brStd.rate, 12.5);
  assert.equal(brStd.estimated, false);

  const arPrem = engine.resolveCategoryCommission({ mode: 'standard', site: 'AR', fulfillment: 'direct', plan: 'Premium', rootCategory: 'Clothing and Accessories' });
  assert.equal(arPrem.plan, 'Classic');
  assert.equal(arPrem.premiumBlocked, true);
  assert.equal(arPrem.rate, 16.0);
  assert.equal(arPrem.estimated, true);
  assert.match(arPrem.label, /估算/);

  const mxConsoles = engine.resolveCategoryCommission({ mode: 'standard', site: 'MX', fulfillment: 'direct', plan: 'Classic', rootCategory: 'Consoles and Video Games' });
  const clConsoles = engine.resolveCategoryCommission({ mode: 'standard', site: 'CL', fulfillment: 'direct', plan: 'Classic', rootCategory: 'Consoles and Video Games' });
  assert.equal(mxConsoles.rate, 14.0);
  assert.equal(clConsoles.source, 'site_estimate');
  assert.equal(clConsoles.estimated, true);
  assert.match(clConsoles.label, /估算/);

  const ftiSaved = engine.resolveCategoryCommission({ mode: 'fti', site: 'CL', fulfillment: 'direct', plan: 'Classic', customRate: 11.5, ftiDiscountPct: 2 });
  assert.equal(ftiSaved.rate, 11.5);
  assert.equal(ftiSaved.estimated, false);
  const ftiEst = engine.resolveCategoryCommission({ mode: 'fti', site: 'CL', fulfillment: 'direct', plan: 'Classic', customRate: null, liveRate: null, ftiDiscountPct: 2 });
  assert.equal(ftiEst.rate, 14.0);
  assert.equal(ftiEst.estimated, true);
  assert.match(ftiEst.label, /估算/);
});

test('Phase 4 & 5: DOM end-to-end verification of global ad non-duplication, AR Premium UI disable, Batch volumetric weight, and Single === Five-Site === Batch consistency', () => {
  const mainScript = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const ids = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map(m => m[1]));
  const elemMap = new Map();
  function makeEl(id = '', tag = 'div') {
    const listeners = {};
    return {
      id, tagName: tag.toUpperCase(), _val: '',
      get value() { return this._val; }, set value(v) { this._val = v == null ? '' : String(v); },
      textContent: '', innerHTML: '', hidden: false, disabled: false, checked: false, open: false,
      className: '', href: '', title: '', dataset: {}, style: {}, validity: { valid: true },
      selectedOptions: [{ textContent: '墨西哥' }], options: [],
      get valueAsNumber() { const n = Number(this._val); return this._val === '' ? NaN : n; },
      classList: { _s: new Set(), add(...a){a.forEach(x=>this._s.add(x));}, remove(...a){a.forEach(x=>this._s.delete(x));}, toggle(x,f){f?this._s.add(x):this._s.delete(x);}, contains(x){return this._s.has(x);} },
      addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
      dispatchEvent(ev) { (listeners[ev.type] || []).forEach(fn => fn(ev)); },
      removeEventListener() {}, setAttribute(k,v){this[k]=v;}, getAttribute(k){return this[k]??null;},
      focus(){}, click(){ (listeners.click || []).forEach(fn => fn({ target: this, preventDefault(){} })); },
      append(){}, replaceChildren(){}, after(){}, add(){}, closest(){return makeEl();},
      querySelector(){return makeEl();}, querySelectorAll(){return [];},
      getBoundingClientRect(){return {left:0,right:100,top:0,bottom:100};},
      parentElement: { after(){}, classList:{toggle(){},add(){},remove(){}} }
    };
  }
  for (const id of ids) elemMap.set(id, makeEl(id));
  const makePlanOpts = () => [{ value: 'Classic', disabled: false, textContent: 'Classic' }, { value: 'Premium', disabled: false, textContent: 'Premium' }];
  elemMap.get('catPlan').options = makePlanOpts();
  elemMap.get('batchPlan').options = makePlanOpts();
  for (const [k, v] of Object.entries({
    site: 'MX', fulfillment: 'direct', pricingBasis: 'gross', goalType: 'margin',
    goalMargin: '20', fx: '7', local: '20', cost: '70', inbound: '0',
    commission: '16', discount: '10', fixedMode: 'manual', fixed: '0',
    taxRate: '5', withholding: '0', other: '1', variable: '2', returnRatePct: '5',
    shipping: '3', currency: 'USD',
    catPlan: 'Classic', commissionMode: 'manual', thresholdBasis: 'sale',
    globalRateMode: 'apply', bridgeFixedMode: 'official', bridgeFreight: 'cainiao',
    adInputMode: 'budget', adSpend: '', adRoasInput: '5', adSharePct: '100',
    published: 'draft', singleBand: 'unknown', freightMode: 'single',
    buyerShippingUse: 'manual', buyerShippingCurrency: 'MXN',
    batchSite: 'MX', batchPayer: 'seller', batchPlan: 'Classic',
    batchGoalMode: 'margin', batchGoalVal: '20', batchDiscount: '10', batchCommission: '16'
  })) { if (elemMap.has(k)) elemMap.get(k).value = v; }
  elemMap.get('buyerPaysShipping').checked = false;

  const store = new Map();
  store.set('meli-pricing-preferences-v1', JSON.stringify({ settlement: 1, ads: 10, returns: 0, margin: 20, defaultCommission: 16 }));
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
  vm.runInContext(mainScript + '\n;globalThis.__e2e = { update, computeMultiSiteComparison, runBatchSkuPricing, globalRates };', sb);

  assert.equal(sb.__e2e.globalRates().applied, 1, 'Pre-ad global variable rate must exclude globalPreferences.ads (only settlement 1%)');
  assert.equal(sb.__e2e.globalRates().appliedAds, 10, 'Global static ad rate kept separate');

  Object.entries({
    site: 'MX', fulfillment: 'direct', pricingBasis: 'gross', goalType: 'margin',
    goalMargin: '20', fx: '7', local: '20', cost: '70', inbound: '0',
    commission: '16', discount: '10', fixedMode: 'official', fixed: '0',
    taxRate: '5', withholding: '0', other: '1', variable: '2', returnRatePct: '5',
    shipping: '3', currency: 'USD', price: '', buyerShippingPaid: '50',
    buyerShippingUse: 'manual', buyerShippingCurrency: 'MXN', adRoasInput: '5', adSharePct: '100'
  }).forEach(([k, v]) => { if (elemMap.has(k)) elemMap.get(k).value = v; });
  if (elemMap.has('buyerPaysShipping')) elemMap.get('buyerPaysShipping').checked = false;
  sb.__e2e.update();
  const singleTargetStr = elemMap.get('target').textContent;
  const singleTargetNum = Number(singleTargetStr.replace(/[^0-9.-]/g, ''));

  const multiRows = sb.__e2e.computeMultiSiteComparison();
  const mxMulti = multiRows.find(r => r.site === 'MX');
  assert.ok(mxMulti && !mxMulti.error);
  assert.equal(mxMulti.listingPrice, singleTargetNum, 'Single-SKU and Five-Site Comparison must produce identical MX listing price');

  elemMap.get('batchInput').value = 'ITEM-VOL\t70\t400\t30\t20\t15\t16\t20';
  const batchRows = sb.__e2e.runBatchSkuPricing();
  assert.equal(batchRows.length, 1);
  assert.equal(batchRows[0].error, null);
  assert.equal(batchRows[0].billWeight, 1800, 'Batch SKU must compute volumetric weight (30*20*15/5000*1000 = 1800g)');
  assert.equal(batchRows[0].weightBasis, 'volumetric');
  assert.equal(batchRows[0].listingPrice, singleTargetNum, 'Batch SKU listing price must match Single-SKU & Five-Site exactly');
  assert.ok(Math.abs(batchRows[0].profitUsd - mxMulti.netProfit) < 1e-9, 'Batch SKU profit must match Five-Site profit bit-for-bit');

  elemMap.get('noShipping').click();
  assert.equal(elemMap.get('shipping').value, '0');
  assert.equal(elemMap.get('mainShipping').textContent, '$0.00');

  elemMap.get('site').value = 'AR';
  elemMap.get('catPlan').value = 'Premium';
  sb.__e2e.update();
  assert.equal(elemMap.get('catPlan').value, 'Classic', 'AR must auto-revert Premium to Classic');
  assert.equal(elemMap.get('catPlan').options[1].disabled, true, 'AR must disable Premium option in UI');
  assert.equal(elemMap.get('buyerShippingOut').textContent, '未配置', 'Unconfigured AR buyer shipping must explicitly display 未配置');
});


test('net-proceeds product_discount mode discounts the regular listing price and reduces actual net profit without padding listing price', () => {
  const noDisc = engine.reverseNetToListingPrice({
    netProceeds: 15, commissionPct: 16, discountPct: 0, discountMode: 'product_discount',
    localRate: 20, minUsd: 0, useOfficialFee: false, manualFixedUsd: 0,
    usePairedFreight: false, flatFreightUsd: 0, miscUsd: 0
  });
  const withDisc = engine.reverseNetToListingPrice({
    netProceeds: 15, commissionPct: 16, discountPct: 10, discountMode: 'product_discount',
    localRate: 20, minUsd: 0, useOfficialFee: false, manualFixedUsd: 0,
    usePairedFreight: false, flatFreightUsd: 0, miscUsd: 0
  });
  assert.ok(noDisc && withDisc);
  assert.equal(withDisc.listingPrice, noDisc.listingPrice, 'Listing price must stay at regular price (not padded up)');
  assert.equal(withDisc.salePrice, Math.round(noDisc.listingPrice * 0.9 * 100 + 1e-9) / 100);
  assert.ok(withDisc.achievedNet < noDisc.achievedNet, 'Post-discount net settlement must decrease');
  const u0 = engine.evaluateScenario({ salePrice: noDisc.salePrice, costUsd: 7, commissionPct: 16, fixedFeeUsd: 0, sellerShippingUsd: 0 });
  const u1 = engine.evaluateScenario({ salePrice: withDisc.salePrice, costUsd: 7, commissionPct: 16, fixedFeeUsd: 0, sellerShippingUsd: 0 });
  assert.ok(u1.preAdProfit < u0.preAdProfit, 'Actual unit profit must drop when product campaign discount is applied');
});


test('net-proceeds reverse pricing updates selling price when taxRatePct or withholdingUsd is entered', () => {
  const base = engine.reverseNetToListingPrice({
    netProceeds: 15, commissionPct: 16, taxRatePct: 0, withholdingUsd: 0,
    discountPct: 0, discountMode: 'product_discount', localRate: 20,
    minUsd: 0, useOfficialFee: false, manualFixedUsd: 0,
    usePairedFreight: false, flatFreightUsd: 0, miscUsd: 0
  });
  const withTax = engine.reverseNetToListingPrice({
    netProceeds: 15, commissionPct: 16, taxRatePct: 16, withholdingUsd: 1.5,
    discountPct: 0, discountMode: 'product_discount', localRate: 20,
    minUsd: 0, useOfficialFee: false, manualFixedUsd: 0,
    usePairedFreight: false, flatFreightUsd: 0, miscUsd: 0
  });
  assert.ok(base && withTax);
  assert.ok(withTax.listingPrice > base.listingPrice, 'Entering taxRatePct and withholdingUsd must increase the reverse selling price');
  assert.ok(withTax.achievedNet >= 15, 'Achieved net after commission + tax + withholding must still reach target net proceeds');
});

test('direct shipping uses IDS wording, displays CNY cost breakdown, and provides weight/profit operational advice', () => {
  assert.match(html, /美客多中国直邮（自发货 · IDS）/);
  assert.match(html, /填重量自动参考/);
  assert.match(html, /采购 ¥' \+ fmtCnyVal\(buy\) \+ ' \+ 贴标入仓 ¥' \+ fmtCnyVal\(inbound\)/);
  assert.match(html, /平台预计到账净额/);
  assert.match(html, /抛重提醒：/);
  assert.match(html, /包装降档机会：/);
  assert.match(html, /防跳档提醒：/);
  assert.match(html, /亏损预警：/);
  assert.match(html, /薄利提醒：/);
});

test('net-proceeds break-even and extraOut do not double-count shipping/tax or understate variable fees', () => {
  assert.match(html, /const netBreakEven = cost != null && other != null && activeReturnLoss != null && variableNonAd != null/);
  assert.match(html, /const extraBaseSale = isNetReverseMode && netReverse \? netReverse\.salePrice : \(sales \?\? targetSales\)/);
  assert.match(html, /revDiscUsd > 0\.005 \? '实收净结算 ' \+ usd\(netReverse\.achievedNet\)/);
  assert.match(html, /text\('shippingOut', usd\(netReverse\.shippingUsd\) \+ freightSourceNote\)/);
});

test('cost & profit-goal auto-drive selling price across all 8 factors without locking on stale net proceeds, while preserving manual net & forward gross modes', () => {
  const mainScript = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .find(code => code.includes('function update()'));
  assert.ok(mainScript);

  const elemMap = new Map();
  const makeEl = (id = '', tag = 'div') => {
    const el = {
      id, tagName: tag.toUpperCase(), value: '', defaultValue: '', type: '',
      checked: false, defaultChecked: false, disabled: false, hidden: false, open: false,
      textContent: '', innerHTML: '', placeholder: '', href: '',
      dataset: {}, style: {}, options: [], selectedIndex: 0,
      validity: { valid: true },
      get valueAsNumber() { const n = Number(this.value); return this.value === '' ? NaN : n; },
      get selectedOptions() { return [{ textContent: this.value }]; },
      classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
      _listeners: {},
      addEventListener(ev, fn) { (this._listeners[ev] ||= []).push(fn); },
      dispatchEvent(ev) { (this._listeners[ev.type] || []).forEach(fn => fn(ev)); },
      click() { (this._listeners.click || []).forEach(fn => fn({ target: this })); },
      setAttribute() {}, getAttribute: () => null, focus() {},
      replaceChildren(...a) { this.options = a; }, add(o) { this.options.push(o); }, append() {}, after() {},
      querySelector: () => null, querySelectorAll: () => [], closest: () => makeEl('', 'details')
    };
    Object.defineProperty(el, 'parentElement', { get: () => makeEl('', 'label') });
    return el;
  };
  for (const m of html.matchAll(/<([a-z0-9-]+)[^>]*\bid="([^"]+)"/gi)) {
    const el = makeEl(m[2], m[1]);
    if (m[1].toLowerCase() === 'input' && /type="checkbox"/i.test(m[0])) el.type = 'checkbox';
    elemMap.set(m[2], el);
  }
  const formEl = elemMap.get('form');
  formEl.reset = () => {};
  formEl.querySelectorAll = () => [];
  formEl.querySelector = () => makeEl('', 'section');
  const makePlanOpts = () => [{ value: 'Classic', disabled: false, textContent: 'Classic' }, { value: 'Premium', disabled: false, textContent: 'Premium' }];
  elemMap.get('catPlan').options = makePlanOpts();
  elemMap.get('batchPlan').options = makePlanOpts();

  for (const [k, v] of Object.entries({
    site: 'MX', fulfillment: 'direct', pricingBasis: 'net', netTargetMode: 'auto',
    goalType: 'amount', goal: '3', goalMargin: '20',
    fx: '7', local: '20', cost: '30', inbound: '0',
    price: '10', bridgeNet: '10',
    commission: '16', discount: '0', fixedMode: 'official', fixed: '0',
    taxRate: '0', withholding: '0', other: '0', variable: '0', returnRatePct: '0',
    shipping: '0', currency: 'USD',
    catPlan: 'Classic', commissionMode: 'manual', thresholdBasis: 'sale',
    globalRateMode: 'apply', bridgeFixedMode: 'official', bridgeFreight: 'cainiao',
    adInputMode: 'budget', adSpend: '', adRoasInput: '6', adSharePct: '50',
    published: 'draft', singleBand: 'unknown', freightMode: 'single',
    buyerShippingUse: 'manual', buyerShippingCurrency: 'MXN'
  })) { if (elemMap.has(k)) elemMap.get(k).value = v; }
  elemMap.get('buyerPaysShipping').checked = true;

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
  vm.runInContext(mainScript + '\n;globalThis.__autoTest = { update, chooseMode };', sb);

  const readUsd = id => Number(elemMap.get(id).textContent.replace(/[^0-9.-]/g, ''));

  // Baseline: cost=30 CNY, goal=$3, stale price='10' & bridgeNet='10' MUST NOT lock selling price
  Object.entries({
    site: 'MX', fulfillment: 'direct', pricingBasis: 'net', netTargetMode: 'auto',
    fx: '7', local: '20', cost: '30', inbound: '0', discount: '0', commission: '16',
    fixed: '0', fixedMode: 'manual', goalType: 'amount', goal: '3', goalMargin: '20',
    price: '10', bridgeNet: '10', shipping: '', taxRate: '0',
    withholding: '0', other: '0', intl: '0', variable: '0', returnRatePct: '0'
  }).forEach(([k, v]) => { if (elemMap.has(k)) elemMap.get(k).value = v; });
  if (elemMap.has('buyerPaysShipping')) elemMap.get('buyerPaysShipping').checked = true;
  sb.__autoTest.update();
  const pBase = readUsd('target');
  const profBase = readUsd('profit');
  assert.ok(pBase > 0 && pBase < 12, `Expected auto price around $10.64 (not locked on net=10 -> $13.87), got ${pBase}`);
  assert.ok(Math.abs(profBase - 3) < 0.05, `Expected target profit ~$3.00, got ${profBase}`);

  // 1) Cost: 30 -> 50 CNY -> selling price rises immediately
  elemMap.get('cost').value = '50';
  sb.__autoTest.update();
  const pCost50 = readUsd('target');
  assert.ok(pCost50 > pBase + 2, `Cost 30->50 must increase price (${pBase} -> ${pCost50})`);
  assert.ok(Math.abs(readUsd('profit') - 3) < 0.05, `Profit must still meet $3 target after cost change`);

  // Repeated change back 50 -> 30 returns to exact pBase (no stale lock)
  elemMap.get('cost').value = '30';
  sb.__autoTest.update();
  assert.equal(readUsd('target'), pBase, 'Reverting cost must return to exact baseline price without stale lock');

  // 2) Inbound: 0 -> 14 CNY (+$2) -> selling price rises
  elemMap.get('inbound').value = '14';
  sb.__autoTest.update();
  const pInbound = readUsd('target');
  assert.ok(pInbound > pBase + 2, `Inbound 0->14 CNY must increase price (${pBase} -> ${pInbound})`);
  elemMap.get('inbound').value = '0';

  // 3) Goal: $3 -> $5 -> selling price rises & profit achieves $5
  elemMap.get('goal').value = '5';
  sb.__autoTest.update();
  const pGoal5 = readUsd('target');
  assert.ok(pGoal5 > pBase + 2, `Goal $3->$5 must increase price (${pBase} -> ${pGoal5})`);
  assert.ok(Math.abs(readUsd('profit') - 5) < 0.05, `Expected achieved profit ~$5.00, got ${readUsd('profit')}`);

  // 4) Commission: 16% -> 20% -> selling price rises
  elemMap.get('commission').value = '20';
  sb.__autoTest.update();
  const pComm20 = readUsd('target');
  assert.ok(pComm20 > pGoal5 + 0.3, `Commission 16->20% must increase price (${pGoal5} -> ${pComm20})`);
  elemMap.get('commission').value = '16';

  // 5) Discount: 0% -> 10% lowers checkout price & profit; switching back to 0% (无折扣) immediately restores higher profit!
  const profBeforeDisc = readUsd('profit');
  elemMap.get('discount').value = '10';
  sb.__autoTest.update();
  const pDisc10 = readUsd('target');
  const profDisc10 = readUsd('profit');
  assert.ok(pDisc10 < pGoal5 - 0.5, `10% campaign discount must lower checkout selling price (${pGoal5} -> ${pDisc10})`);
  assert.ok(profDisc10 < profBeforeDisc - 0.5, `10% campaign discount must reduce profit (${profBeforeDisc} -> ${profDisc10})`);
  elemMap.get('discount').value = '0';
  sb.__autoTest.update();
  assert.equal(readUsd('target'), pGoal5, 'Switching back to 0% (无折扣) must restore full selling price');
  assert.ok(readUsd('profit') > profDisc10 + 0.5, 'Switching back to 0% (无折扣) must restore higher profit');

  // 6) Ad spend / ROAS: adSpend=300, ROAS=6 -> ROAS=4 -> selling price rises to cover ad cost
  elemMap.get('adSpend').value = '300';
  elemMap.get('adRoasInput').value = '6';
  sb.__autoTest.update();
  const pAdRoas6 = readUsd('target');
  assert.ok(pAdRoas6 > pGoal5 + 0.5, `Active ad spend must increase price (${pGoal5} -> ${pAdRoas6})`);
  elemMap.get('adRoasInput').value = '4';
  sb.__autoTest.update();
  const pAdRoas4 = readUsd('target');
  assert.ok(pAdRoas4 > pAdRoas6 + 0.3, `Lower ROAS 6->4 must further increase price (${pAdRoas6} -> ${pAdRoas4})`);
  elemMap.get('adSpend').value = '';

  // 7) Return rate: 0% -> 10% -> selling price rises
  elemMap.get('returnRatePct').value = '10';
  sb.__autoTest.update();
  const pRet10 = readUsd('target');
  assert.ok(pRet10 > pGoal5 + 0.3, `Return rate 0->10% must increase price (${pGoal5} -> ${pRet10})`);
  elemMap.get('returnRatePct').value = '0';

  // 8) Seller tail shipping: buyerPays=false, shipping=$4 -> selling price rises
  elemMap.get('buyerPaysShipping').checked = false;
  elemMap.get('shipping').value = '4';
  sb.__autoTest.update();
  const pShip4 = readUsd('target');
  assert.ok(pShip4 > pGoal5 + 2.5, `Seller shipping $0->$4 must increase price (${pGoal5} -> ${pShip4})`);
  assert.ok(Math.abs(readUsd('profit') - 5) < 0.05, `Profit with $4 seller shipping must still meet $5 target, got ${readUsd('profit')}`);

  // FTI mode also auto-drives from cost & goal without stale lock
  sb.__autoTest.chooseMode('fti');
  elemMap.get('buyerPaysShipping').checked = true;
  elemMap.get('shipping').value = '';
  sb.__autoTest.update();
  const pFtiGoal5 = readUsd('target');
  elemMap.get('cost').value = '60';
  sb.__autoTest.update();
  const pFtiCost60 = readUsd('target');
  assert.ok(pFtiCost60 > pFtiGoal5 + 3, `FTI direct auto mode must react to cost changes (${pFtiGoal5} -> ${pFtiCost60})`);

  // Manual fixed net mode: locks net proceeds at $15; changing cost changes profit, NOT locked price
  sb.__autoTest.chooseMode('standard');
  elemMap.get('netTargetMode').value = 'manual';
  elemMap.get('price').value = '15';
  elemMap.get('cost').value = '30';
  sb.__autoTest.update();
  const pManual1 = readUsd('target');
  const profManual1 = readUsd('profit');
  elemMap.get('cost').value = '50';
  sb.__autoTest.update();
  const pManual2 = readUsd('target');
  const profManual2 = readUsd('profit');
  assert.equal(pManual2, pManual1, 'Manual fixed net mode must keep selling price locked when cost changes');
  assert.ok(profManual2 < profManual1 - 2, 'Manual fixed net mode must reduce profit when cost rises');

  // Forward Gross mode: user-entered foreground selling price is NEVER overwritten
  elemMap.get('pricingBasis').value = 'gross';
  elemMap.get('price').value = '25';
  elemMap.get('cost').value = '30';
  sb.__autoTest.update();
  const profGross1 = readUsd('profit');
  elemMap.get('cost').value = '50';
  sb.__autoTest.update();
  assert.equal(elemMap.get('price').value, '25', 'Forward gross mode must NEVER overwrite user-entered foreground price');
  assert.ok(readUsd('profit') < profGross1 - 2, 'Forward gross mode must recalculate profit from fixed foreground price');
});

test('weightRule and divisor stay fixed across site switches and do not auto-change with site', () => {
  assert.match(html, /const sharedFields = new Set\(\[[^\]]*'weightRule','divisor','netTargetMode'/);
  const siteChangeBlock = html.match(/\$\('site'\)\.addEventListener\('change',[\s\S]*?\}\);/);
  assert.ok(siteChangeBlock);
  assert.doesNotMatch(siteChangeBlock[0], /syncDefaultWeightRuleForRoute|weightRule/);
});

test('switching Classic <-> Premium and selecting root category immediately updates commission even after reload', () => {
  assert.match(html, /'12\.5', '16\.5', '16', '20\.5'/);
  assert.match(html, /function onPlanOrSiteCommissionChange\(\) \{[\s\S]*?syncDefaultCommissionForPlan\(true\)/);
  assert.match(html, /\$\('catRootFilter'\)\.addEventListener\('change',[\s\S]*?syncDefaultCommissionForPlan\(true\)/);
});

test('break-even ROAS advice is generated automatically with accurate pure/blended thresholds and max CPA', () => {
  assert.match(html, /ROAS 投放建议：当前不可投放广告/);
  assert.match(html, /ROAS 投放建议：高保本门槛/);
  assert.match(html, /ROAS 投放建议：保本 ' \+ beRoasPure\.toFixed\(2\)/);
  assert.match(html, /ROAS 投放建议：保本仅 ' \+ beRoasPure\.toFixed\(2\)/);
  const u = engine.computeUnitEconomics({ salePrice: 20, costUsd: 8, commissionPct: 16, fixedFeeUsd: 0, shippingUsd: 0 });
  assert.equal(Number(u.breakEvenRoas.toFixed(2)), 2.27);
  assert.equal(Number(u.breakEvenAcos.toFixed(1)), 44.0);
  assert.equal(Number(u.maxCpa.toFixed(2)), 8.80);
});

test('official Mercado Libre Global Selling piecewise fixed fee and international shipping math across all 5 sites', () => {
  // Brazil 75g: buy 10 CNY + inbound 5 CNY = 15 CNY / 6.6797 = $2.2456, Classic 12.5%, goal $3.00, BRL 5.6928
  // Below BRL 79 ($13.88): fixed fee BRL 9.6 ($1.6863) + low international shipping $2.15
  // (2.24561 + 3.00 + 1.68634 + 2.15) / 0.875 = $10.38 / $10.39
  const brLow = engine.solveAutoNetPricing({
    costUsd: 15 / 6.6797,
    otherFixedUsd: 0,
    withholdingUsd: 0,
    commissionPct: 12.5,
    taxRatePct: 0,
    discountPct: 0,
    nonAdVarPct: 0,
    adRatePct: 0,
    returnRatePct: 0,
    goalMode: 'amount',
    goalValue: 3.0,
    localRate: 5.6928,
    minUsd: 3,
    useOfficialFee: true,
    feeThresholdLocal: 79,
    feeAmountLocal: 9.6,
    manualFixedUsd: 0,
    usePairedFreight: true,
    freightGateLocal: 79,
    lowFreightUsd: 2.15,
    highFreightUsd: 6.31,
    flatFreightUsd: 2.15,
    miscUsd: 0
  });
  assert.ok(brLow);
  assert.equal(brLow.shippingUsd, 2.15);
  assert.ok(Math.abs(brLow.fixedFeeUsd - 9.6 / 5.6928) < 0.01);
  assert.ok(Math.abs(brLow.listingPrice - 10.39) <= 0.02, `expected ~$10.39, got ${brLow.listingPrice}`);

  // Brazil 75g crossing BRL 79 ($13.88): goal $10.00 -> fixed fee $0, high international shipping $6.31
  const brHigh = engine.solveAutoNetPricing({
    costUsd: 15 / 6.6797,
    otherFixedUsd: 0,
    withholdingUsd: 0,
    commissionPct: 12.5,
    taxRatePct: 0,
    discountPct: 0,
    nonAdVarPct: 0,
    adRatePct: 0,
    returnRatePct: 0,
    goalMode: 'amount',
    goalValue: 10.0,
    localRate: 5.6928,
    minUsd: 3,
    useOfficialFee: true,
    feeThresholdLocal: 79,
    feeAmountLocal: 9.6,
    manualFixedUsd: 0,
    usePairedFreight: true,
    freightGateLocal: 79,
    lowFreightUsd: 2.15,
    highFreightUsd: 6.31,
    flatFreightUsd: 2.15,
    miscUsd: 0
  });
  assert.ok(brHigh);
  assert.equal(brHigh.fixedFeeUsd, 0);
  assert.equal(brHigh.shippingUsd, 6.31);
  assert.ok(brHigh.listingPrice * 5.6928 >= 79);

  // Batch SKU also enables official fixed fee for FTI and official IDS weight-tier shipping
  assert.match(html, /const useOfficialFee=\(mode==='standard'\|\|mode==='fti'\)&&\$\('fixedMode'\)\.value==='official'/);
  assert.match(html, /lookupCainiaoAutoFreightByWeight\(site, billWeight\)/);
});

test('losses stay negative and Product Ads math handles zero-sales burn and auto-pricing targetRoas cleanly', () => {
  // 1. Pre-ad loss stays negative (never clamped to 0)
  const lossUnit = engine.computeUnitEconomics({
    salePrice: 10, costUsd: 8, commissionPct: 15, fixedFeeUsd: 1.5,
    shippingUsd: 2.5, storageUsd: 0, taxRatePct: 0, withholdingUsd: 0,
    otherFixedUsd: 0, returnLossUsd: 0, nonAdVarPct: 0
  });
  assert.ok(lossUnit.preAdProfit < 0);
  assert.equal(Number(lossUnit.preAdProfit.toFixed(2)), -3.50);
  assert.equal(lossUnit.breakEvenRoas, null);
  assert.equal(lossUnit.breakEvenAcos, null);

  // 2. Post-ad loss stays negative when ROAS < break-even ROAS
  const okUnit = engine.computeUnitEconomics({
    salePrice: 20, costUsd: 8, commissionPct: 12.5, fixedFeeUsd: 0,
    shippingUsd: 3.5, storageUsd: 0, taxRatePct: 0, withholdingUsd: 0,
    otherFixedUsd: 0, returnLossUsd: 0, nonAdVarPct: 0,
    usingTargetPrice: true, goalType: 'amount', goalValue: 6
  });
  assert.equal(Number(okUnit.preAdProfit.toFixed(2)), 6.00);
  assert.ok(Math.abs(okUnit.breakEvenRoas - (20 / 6)) < 1e-6);
  // usingTargetPrice must produce realistic safe targetRoas (~1.3x break-even), never 1000x rounding explosion
  assert.ok(okUnit.targetRoas > okUnit.breakEvenRoas && okUnit.targetRoas < 10);

  const losingAd = engine.computeAdMetrics(okUnit, {
    mode: 'budget', adSpend: 100, adRoas: 2.0, adSharePct: 100
  });
  assert.equal(Number(losingAd.postAdUnitProfitBlended.toFixed(2)), -4.00);
  assert.equal(Number(losingAd.totalCampaignProfit.toFixed(2)), -40.00);
  assert.equal(losingAd.health, 'bad');

  // 3. Actual mode: spent $100 with $0 ad sales -> ROAS 0, totalCampaignProfit -$100
  const zeroSalesAd = engine.computeAdMetrics(okUnit, {
    mode: 'actual', adSpend: 100, adSales: 0, adSharePct: 100
  });
  assert.equal(zeroSalesAd.roas, 0);
  assert.equal(zeroSalesAd.totalCampaignProfit, -100);
  assert.equal(zeroSalesAd.health, 'bad');

  // 4. UI allows negative goal inputs and handles zeroSalesAdBurn without falling back to positive preAdProfit
  assert.doesNotMatch(html, /id="goal"[^>]*min="0"/);
  assert.doesNotMatch(html, /id="goalMargin"[^>]*min="0"/);
  assert.match(html, /const zeroSalesAdBurn = ad\.spend != null && ad\.spend > 0 && ad\.adSales === 0/);
  assert.match(html, /zeroSalesAdBurn \? '∞ \(0成交\)'/);
});

test('volumetric weight rules, negative goalValue in solveAutoNetPricing, and five-site/batch engine parity', () => {
  // 1. Volumetric weight: 20 x 15 x 10 cm = 3000 cm3 -> ÷5000 = 600g > 200g actual
  const vol5000 = engine.resolveHandoffWeight({ actualGrams: 200, dimensionsCm: [20, 15, 10], divisor: 5000, rule: 'dim' });
  assert.equal(vol5000.weight, 600);
  assert.equal(vol5000.volumetricGrams, 600);
  assert.equal(vol5000.basis, 'volumetric');

  // Same box with ÷6000 -> 500g; with gross-only -> 200g
  const vol6000 = engine.resolveHandoffWeight({ actualGrams: 200, dimensionsCm: [20, 15, 10], divisor: 6000, rule: 'dim' });
  assert.equal(vol6000.weight, 500);
  const grossOnly = engine.resolveHandoffWeight({ actualGrams: 200, dimensionsCm: [20, 15, 10], divisor: 5000, rule: 'gross' });
  assert.equal(grossOnly.weight, 200);
  assert.equal(grossOnly.basis, 'actual');

  // 2. Negative goalValue in solveAutoNetPricing (loss-leader pricing) works without clamping to 0
  const negGoal = engine.solveAutoNetPricing({
    costUsd: 6, otherFixedUsd: 0, withholdingUsd: 0,
    commissionPct: 12.5, taxRatePct: 0, discountPct: 0,
    nonAdVarPct: 0, adRatePct: 0, returnRatePct: 0,
    goalMode: 'amount', goalType: 'amount', goalValue: -1.5,
    localRate: 5.6928, minUsd: 3, useOfficialFee: true,
    feeThresholdLocal: 79, feeAmountLocal: 9.6, manualFixedUsd: 0,
    usePairedFreight: true, freightGateLocal: 79,
    lowFreightUsd: 2.15, highFreightUsd: 6.31,
    shippingUsd: 2.15, miscUsd: 0
  });
  const zeroGoal = engine.solveAutoNetPricing({
    costUsd: 6, otherFixedUsd: 0, withholdingUsd: 0,
    commissionPct: 12.5, taxRatePct: 0, discountPct: 0,
    nonAdVarPct: 0, adRatePct: 0, returnRatePct: 0,
    goalMode: 'amount', goalType: 'amount', goalValue: 0,
    localRate: 5.6928, minUsd: 3, useOfficialFee: true,
    feeThresholdLocal: 79, feeAmountLocal: 9.6, manualFixedUsd: 0,
    usePairedFreight: true, freightGateLocal: 79,
    lowFreightUsd: 2.15, highFreightUsd: 6.31,
    shippingUsd: 2.15, miscUsd: 0
  });
  assert.ok(negGoal && zeroGoal);
  assert.ok(negGoal.listingPrice < zeroGoal.listingPrice, 'negative target profit must yield a lower price than 0 profit');

  // 3. Single-SKU, Five-Site, and Batch SKU all share getActiveVolumetricRule() & solveAutoNetPricing
  assert.match(html, /function getActiveVolumetricRule\(\)/);
  assert.match(html, /单边超过 48cm/);
  assert.match(html, /三边之和超过 120cm/);
  assert.match(html, /const batchVolRule=getActiveVolumetricRule\(\)/);
  assert.match(html, /const batchShipStart=batchIdsAuto\?firstFreightCent\(/);
  assert.match(html, /const solvedAuto = MeliCalcEngine\.solveAutoNetPricing\(/);
});

test('Brazil FTI 300g official net+margin pricing includes BRL 9.6 fixed fee and $3.68 IDS international shipping ($12.89, not $3.29)', () => {
  // Reproduces screenshot scenario: BR FTI IDS, cost 10+2=12 CNY / 6.6797 = $1.7965, 300g ($3.68 low / $10.12 high),
  // BRL/USD 5.7726, Classic 12.5%, target margin 30%, return rate 5%.
  const res = engine.solveAutoNetPricing({
    costUsd: 12 / 6.6797,
    otherFixedUsd: 0,
    withholdingUsd: 0,
    commissionPct: 12.5,
    taxRatePct: 0,
    discountPct: 0,
    nonAdVarPct: 0,
    adRatePct: 0,
    returnRatePct: 5,
    goalType: 'margin',
    goalValue: 30,
    localRate: 5.7726,
    minUsd: 3,
    useOfficialFee: true,
    feeThresholdLocal: 79,
    feeAmountLocal: 9.6,
    manualFixedUsd: 0,
    usePairedFreight: true,
    freightGateLocal: 79,
    lowFreightUsd: 3.68,
    highFreightUsd: 10.12,
    shippingUsd: 3.68,
    miscUsd: 0
  });
  assert.ok(res);
  assert.equal(res.shippingUsd, 3.68);
  assert.ok(Math.abs(res.fixedFeeUsd - 9.6 / 5.7726) < 0.01);
  assert.ok(Math.abs(res.listingPrice - 12.89) <= 0.02, `expected ~$12.89, got ${res.listingPrice}`);
  assert.ok(res.listingPrice * 5.7726 < 79, 'stays below BRL 79 low-price gate');
  // Defaults in HTML must be net + margin + official fixed fee
  assert.match(html, /<option value="margin" selected>净利润率 · %（推荐）<\/option>/);
  assert.match(html, /<option value="official" selected>使用官网公开档<\/option>/);
});

test('startup clears all product fields cleanly and official Net Proceeds calculator reverses listing price accurately', () => {
  assert.match(html, /function resetProductFields\(\)/);
  assert.match(html, /migrateBuyerShippingPreference\(\);\s*resetProductFields\(\);/);
  assert.match(html, /id="netProceedsMainField"/);

  // Official Net Proceeds reverse test: Brazil 300g, target Net Proceeds $10.00, Classic 12.5%, BRL 5.7726
  // Crossing BRL 79 ($13.69): fixed fee $0, high-band 300g international shipping $10.12
  // P = ($10.00 + $10.12) / (1 - 0.125) = $20.12 / 0.875 = $23.00
  const rev = engine.reverseNetToListingPrice({
    netProceeds: 10,
    commissionPct: 12.5,
    taxRatePct: 0,
    withholdingUsd: 0,
    discountPct: 0,
    discountMode: 'product_discount',
    localRate: 5.7726,
    minUsd: 3,
    useOfficialFee: true,
    feeThresholdLocal: 79,
    feeAmountLocal: 9.6,
    manualFixedUsd: 0,
    usePairedFreight: true,
    freightGateLocal: 79,
    lowFreightUsd: 3.68,
    highFreightUsd: 10.12,
    flatFreightUsd: 3.68,
    miscUsd: 0
  });
  assert.ok(rev);
  assert.equal(rev.fixedFeeUsd, 0);
  assert.equal(rev.shippingUsd, 10.12);
  assert.equal(rev.listingPrice, 23);
  assert.ok(Math.abs(rev.achievedNet - 10) <= 0.01);
});

test('selecting a product category auto-selects official subcategory, fetches live Mercado Libre API commission, and drives pricing math', () => {
  assert.match(html, /\$\('catRootFilter'\)\.addEventListener\('change',[\s\S]*?pick\.value = pick\.options\[1\]\.value;[\s\S]*?requestCategory\(\);/);
  assert.match(html, /const onCatPickSelected = \(\) => \{[\s\S]*?requestCategory\(\);/);

  // Verify two different official live category commissions (e.g. MX Cellphones 10.5% vs MX T-Shirts 15.5%) produce different selling prices!
  const common = {
    costUsd: 5, otherFixedUsd: 0, withholdingUsd: 0,
    taxRatePct: 0, discountPct: 0, nonAdVarPct: 0, adRatePct: 0, returnRatePct: 0,
    goalType: 'margin', goalValue: 25, localRate: 19.68, minUsd: 3,
    useOfficialFee: true, feeThresholdLocal: 299, feeAmountLocal: 33, manualFixedUsd: 0,
    usePairedFreight: true, freightGateLocal: 299, lowFreightUsd: 2.55, highFreightUsd: 6.80,
    shippingUsd: 2.55, miscUsd: 0
  };
  const cellphones = engine.solveAutoNetPricing({ ...common, commissionPct: 10.5 });
  const tshirts = engine.solveAutoNetPricing({ ...common, commissionPct: 15.5 });
  assert.ok(cellphones && tshirts);
  assert.ok(tshirts.listingPrice > cellphones.listingPrice + 0.5,
    `Higher official category commission (15.5% vs 10.5%) must yield higher selling price (${tshirts.listingPrice} vs ${cellphones.listingPrice})`);
});

test('official subcategory picker renders Chinese translations and supports Chinese search', () => {
  assert.match(html, /function translateCategoryPathZh\(path\)/);
  assert.match(html, /'Consoles','游戏主机'/);
  assert.match(html, /'Headphones','耳机'/);
  assert.match(html, /id="catPickField"/);
  assert.match(html, /fillCategoryChoices\(\$\('catPick'\)\.value\)/);
});

test('store mode switching preserves net auto-calc, subcategories translate to Chinese, and advice cards use severity styling', () => {
  assert.doesNotMatch(html, /id="heroBuyerPrice"/);
  assert.doesNotMatch(html, /id="heroBuyerLocal"/);
  assert.match(html, /if \(next !== mode\) switchProfile\(next,\{site:\$\('site'\)\.value,fulfillment:'direct',pricingBasis:'net'\}\);/);
  assert.match(html, /bathroom:'浴室'/);
  assert.match(html, /mattresses:'床垫'/);
  assert.match(html, /pillows:'枕头'/);
  assert.match(html, /function classifyAdviceTone\(title, alert\)/);
  assert.match(html, /advice-row\.is-danger/);
});

test('Ads module renders top-tier dynamic Product Ads operator advice covering Target ROAS, CPC/CVR funnel, TACOS share, and stop-loss/scale actions', () => {
  assert.match(html, /id="adExpertAdviceBox"/);
  assert.match(html, /function renderAdExpertAdvice\(unit, ad, ctx\)/);
  assert.match(html, /美客多 Product Ads 后台 Target ROAS 三档设定参考/);
  assert.match(html, /不同转化率（CVR）下的保本最高 CPC 参考/);
  assert.match(html, /广告花费 ' \+ usd\(ad\.spend\) \+ ' 但 0 成交/);
});

test('Net Proceeds Bridge tab (netRateEstimate) uses official Mercado Libre piecewise fixed fee & IDS freight out of the box', () => {
  assert.match(html, /const cn=\(standard\|\|mode==='fti'\)&&logistics==='direct';/);
  assert.match(html, /const misc=optNumber\('bridgeMisc',0\)\?\?0;/);
  assert.match(html, /const idsAuto=\(cn&&manualFreight==null&&mode!=='semi'&&!\$\('buyerPaysShipping'\)\?\.checked&&local>0\)\?lookupCainiaoAutoFreight\(site\):null;/);
  assert.match(html, /const rev=MeliCalcEngine\.reverseNetToListingPrice\(\{/);
});
