import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findMatchingCapacityRow,
  calculateSlabCost,
  calculateSlabCommission,
  calculateCompoundPackagePrice,
  resolveEffectivePricingCategory
} from '../projectUtils';
import {
  determineClientGSTRule,
  calculateInvoiceTotals
} from '../invoicePdfEngine';

test('findMatchingCapacityRow & calculateSlabCost: fractional capacities, ABOVE 500, MW conversion, and explicit 0 cost', () => {
  const slabs = [
    { capacityRange: '0-50 kW', priceType: 'Per kW', price: 25 },
    { capacityRange: '51-200 kW', priceType: 'Per kW', price: 20 },
    { capacityRange: '201-500 kW', priceType: 'Flat Fixed', price: 8500 },
    { capacityRange: 'ABOVE 500 kW', priceType: 'Per kW', price: 15 }
  ];

  // Fractional capacity inside 0-50 kW
  const row18 = findMatchingCapacityRow(slabs, 18.6);
  assert.equal(row18?.capacityRange, '0-50 kW');
  assert.equal(calculateSlabCost(row18, 18.6), 18.6 * 25);

  // Fractional gap capacity (50.36 kW between 0-50 and 51-200 falls back to lower 0-50 slab)
  const row50 = findMatchingCapacityRow(slabs, 50.36);
  assert.equal(row50?.capacityRange, '0-50 kW');
  assert.equal(calculateSlabCost(row50, 50.36), 50.36 * 25);

  // ABOVE 500 kW slab
  const row750 = findMatchingCapacityRow(slabs, 750);
  assert.equal(row750?.capacityRange, 'ABOVE 500 kW');
  assert.equal(calculateSlabCost(row750, 750), 750 * 15);

  // MW conversion (1-5 MW => 1000-5000 kW)
  const mwSlabs = [
    { capacityRange: '100-999 kW', priceType: 'Per kW', price: 18 },
    { capacityRange: '1-5', unit: 'MW', priceType: 'Per kW', price: 12 },
    { capacityRange: 'ABOVE 5 MW', priceType: 'Flat Fixed', price: 75000 }
  ];
  const rowMw = findMatchingCapacityRow(mwSlabs, 2500);
  assert.equal(rowMw?.capacityRange, '1-5');
  assert.equal(calculateSlabCost(rowMw, 2500), 2500 * 12);

  const rowAboveMw = findMatchingCapacityRow(mwSlabs, 6500);
  assert.equal(rowAboveMw?.capacityRange, 'ABOVE 5 MW');
  assert.equal(calculateSlabCost(rowAboveMw, 6500), 75000);

  // Explicit 0 cost preservation (must not fall back to basePrice or falsy default)
  const zeroCostRow = { capacityRange: '0-50 kW', priceType: 'Per kW', price: 0, basePrice: 999 };
  assert.equal(calculateSlabCost(zeroCostRow, 25), 0);
});

test('calculateCompoundPackagePrice: single-scope & multi-scope + combinations', () => {
  const pricingRules = [
    {
      category: 'T1',
      scope: 'Pre-Design',
      subService: 'Standard',
      capacityRows: [
        { capacityRange: '0-100 kW', priceType: 'Per kW', price: 30 },
        { capacityRange: 'ABOVE 100 kW', priceType: 'Per kW', price: 22 }
      ]
    },
    {
      category: 'T1',
      scope: 'PVsyst',
      subService: 'Standard',
      capacityRows: [
        { capacityRange: '0-100 kW', priceType: 'Flat Fixed', price: 1500 },
        { capacityRange: 'ABOVE 100 kW', priceType: 'Flat Fixed', price: 2500 }
      ]
    },
    {
      category: 'T1',
      scope: 'CEIG',
      subService: 'Standard',
      capacityRows: [
        { capacityRange: '0-100 kW', priceType: 'Flat Fixed', price: 3500 }
      ]
    },
    {
      category: 'T2',
      scope: 'Pre-Design + PVsyst',
      subService: 'Standard',
      capacityRows: [
        { capacityRange: '0-100 kW', priceType: 'Flat Fixed', price: 4000 }
      ]
    }
  ];

  // Single scope at 40 kW: 40 * 30 = 1200
  assert.equal(calculateCompoundPackagePrice('Pre-Design', 40, 'T1', 'Standard', pricingRules), 1200);

  // Compound scope split across '+' when no exact composite rule exists: (40 * 30) + 1500 + 3500 = 6200
  assert.equal(
    calculateCompoundPackagePrice('Pre-Design + PVsyst + CEIG', 40, 'T1', 'Standard', pricingRules),
    6200
  );

  // Exact composite rule overrides '+' sum on T2
  assert.equal(
    calculateCompoundPackagePrice('Pre-Design + PVsyst', 40, 'T2', 'Standard', pricingRules),
    4000
  );
});

test('determineClientGSTRule & calculateInvoiceTotals: Gujarat CGST+SGST vs Interstate IGST vs Non-GST 0%', () => {
  // Gujarat GSTIN (24...)
  const gjRule = determineClientGSTRule({
    name: 'Solar Client GJ',
    gstin: '24AAECS1234F1Z5',
    address: 'Surat, Gujarat'
  });
  assert.equal(gjRule.isGujarat, true);
  assert.equal(gjRule.cgst, 9);
  assert.equal(gjRule.sgst, 9);
  assert.equal(gjRule.igst, 0);

  // Interstate GSTIN (27... Maharashtra)
  const mhRule = determineClientGSTRule({
    name: 'Solar Client MH',
    gstin: '27AAECS1234F1Z5',
    address: 'Pune, Maharashtra'
  });
  assert.equal(mhRule.isGujarat, false);
  assert.equal(mhRule.stateName, 'Maharashtra');
  assert.equal(mhRule.cgst, 0);
  assert.equal(mhRule.sgst, 0);
  assert.equal(mhRule.igst, 18);

  // Totals: Gujarat CGST 9% + SGST 9% with advance
  const rows = [
    { id: 'r1', desc: 'Plant A', scope: 'Pre-Design', kw: 50, charge: 1000 },
    { id: 'r2', desc: 'Free Quota Plant', scope: 'Pre-Design', kw: 25, charge: 0 }
  ];
  const gjTotals = calculateInvoiceTotals(rows, gjRule.sgst, gjRule.cgst, gjRule.igst, 180);
  assert.equal(gjTotals.subtotal, 1000);
  assert.equal(gjTotals.totalKW, 75);
  assert.equal(gjTotals.cgstAmount, 90);
  assert.equal(gjTotals.sgstAmount, 90);
  assert.equal(gjTotals.igstAmount, 0);
  assert.equal(gjTotals.totalGST, 180);
  assert.equal(gjTotals.payable, 1000);

  // Totals: Interstate IGST 18%
  const mhTotals = calculateInvoiceTotals(rows, mhRule.sgst, mhRule.cgst, mhRule.igst, 0);
  assert.equal(mhTotals.cgstAmount, 0);
  assert.equal(mhTotals.sgstAmount, 0);
  assert.equal(mhTotals.igstAmount, 180);
  assert.equal(mhTotals.totalGST, 180);
  assert.equal(mhTotals.payable, 1180);

  // Totals: Non-GST 0%
  const nonGstTotals = calculateInvoiceTotals(rows, 0, 0, 0, 200);
  assert.equal(nonGstTotals.totalGST, 0);
  assert.equal(nonGstTotals.payable, 800);
});

test('calculateSlabCommission: per-kW calculation, min floor, max cap, and explicit 0', () => {
  const slab = { capacityRange: '0-500 kW', priceType: 'Per kW', price: 10 };

  // Floor kicks in for small capacity: 3 * 10 = 30 < 250 min => 250
  assert.equal(calculateSlabCommission(slab, 3, 2000, 250), 250);

  // Mid-range stays raw: 80 * 10 = 800
  assert.equal(calculateSlabCommission(slab, 80, 2000, 250), 800);

  // Cap kicks in for large capacity: 350 * 10 = 3500 > 2000 max => 2000
  assert.equal(calculateSlabCommission(slab, 350, 2000, 250), 2000);

  // Explicit 0 price must remain 0 even when minCommission is configured
  const zeroSlab = { capacityRange: '0-50 kW', priceType: 'Per kW', price: 0 };
  assert.equal(calculateSlabCommission(zeroSlab, 10, 2000, 250), 0);
});

test('resolveEffectivePricingCategory: effective-dated pricingCategoryHistory windows & overrides', () => {
  const client = {
    pricingCategory: 'T3',
    pricingCategoryHistory: [
      { tier: 'T1', effectiveFrom: '2026-01-01', effectiveTo: '2026-03-31' },
      { tier: 'T2', effectiveFrom: '2026-04-01', effectiveTo: null }
    ]
  };

  // Within Q1 window
  assert.equal(resolveEffectivePricingCategory(client, '2026-02-15'), 'T1');
  // Within open-ended Q2+ window
  assert.equal(resolveEffectivePricingCategory(client, '2026-09-10'), 'T2');
  // Before any history period -> falls back to client default pricingCategory
  assert.equal(resolveEffectivePricingCategory(client, '2025-11-01'), 'T3');
  // Explicit project-level pricingCategory override takes precedence
  assert.equal(resolveEffectivePricingCategory(client, '2026-09-10', 'T0 Bhimani'), 'T0 BHIMANI');
});
