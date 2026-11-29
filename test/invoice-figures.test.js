const assert = require('node:assert/strict');
const { test } = require('node:test');
const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');

test('invoice GST adds the same rounded line GST amounts as checkout', () => {
  const items = [
    { id: 1, name: 'Item A', price: 0.04, qty: 1 },
    { id: 2, name: 'Item B', price: 0.04, qty: 1 }
  ];

  const billed = pricing.computeTotals(items);
  const printed = invoice.computeInvoiceFigures({ items });

  assert.deepEqual(billed.lines.map((line) => line.tax), [0.01, 0.01]);
  assert.equal(billed.tax, 0.02);
  assert.equal(billed.total, 0.10);
  assert.deepEqual(printed.rows.map((row) => row.lineTax), [0.01, 0.01]);
  assert.equal(printed.tax, 0.02);
  assert.equal(printed.total, 0.10);
});

test('checkout and invoice both allocate the extra paise of GST to CGST', () => {
  const items = [{ id: 1, name: 'Tea', hsn: '0902', price: 0.05, qty: 1 }];

  const billed = pricing.computeTotals(items);
  const printed = invoice.computeInvoiceFigures({ items });

  assert.equal(billed.tax, 0.01);
  assert.equal(billed.cgst, 0.01);
  assert.equal(billed.sgst, 0);
  assert.equal(billed.total, 0.06);
  assert.equal(printed.tax, 0.01);
  assert.equal(printed.cgst, 0.01);
  assert.equal(printed.sgst, 0);
  assert.equal(printed.total, 0.06);
});

test('CURRENT BEHAVIOUR: rounded line discounts can exceed the cart coupon discount', () => {
  const items = [
    { id: 1, name: 'Item A', price: 0.10, qty: 1 },
    { id: 2, name: 'Item B', price: 0.10, qty: 1 }
  ];

  const billed = pricing.computeTotals(items, 'WELCOME');

  assert.equal(billed.discount, 0.01);
  assert.deepEqual(billed.lines.map((line) => line.discount), [0.01, 0.01]);
  assert.equal(billed.taxable, 0.19);
  assert.deepEqual(billed.lines.map((line) => line.taxable), [0.09, 0.09]);
  assert.equal(billed.tax, 0.04);
  assert.equal(billed.total, 0.23);
});

test('an inactive stored coupon follows checkout eligibility on the invoice', () => {
  const items = [{ id: 1, name: 'Tea', hsn: '0902', price: 1000, qty: 1 }];
  const billed = pricing.computeTotals(items, 'DIWALI20');
  const printed = invoice.computeInvoiceFigures({
    items,
    coupon: 'DIWALI20',
    discount: billed.discount,
    total: billed.total
  });

  assert.equal(billed.discount, 0);
  assert.equal(billed.tax, 180);
  assert.equal(billed.total, 1180);
  assert.equal(printed.discount, 0);
  assert.equal(printed.tax, 180);
  assert.equal(printed.total, 1180);
});

const legacyRates = [
  {
    name: 'pricing and invoice figures use an explicit whole-percent GST rate',
    gstRate: 12,
    billed: { gstPercent: 12, tax: 12, total: 112 },
    printed: { gstPercent: 12, tax: 12, total: 112 }
  },
  {
    name: 'an explicit 0.12 GST rate bills and prints at 12%',
    gstRate: 0.12,
    billed: { gstPercent: 12, tax: 12, total: 112 },
    printed: { gstPercent: 12, tax: 12, total: 112 }
  },
  {
    name: 'explicit zero GST bills and prints at 0%',
    gstRate: 0,
    billed: { gstPercent: 0, tax: 0, total: 100 },
    printed: { gstPercent: 0, tax: 0, total: 100 }
  }
];

for (const { name, gstRate, billed, printed } of legacyRates) {
  test(name, () => {
    const items = [{ id: 1, name: 'Rice', hsn: '1006', price: 100, qty: 1, gstRate }];

    const { tax: billedTax, total: billedTotal, lines: [billedLine] } = pricing.computeTotals(items);
    const { tax: printedTax, total: printedTotal, rows: [printedRow] } = invoice.computeInvoiceFigures({ items });

    assert.deepEqual({ gstPercent: billedLine.gstPercent, tax: billedTax, total: billedTotal }, billed);
    assert.deepEqual({ gstPercent: printedRow.gstPercent, tax: printedTax, total: printedTotal }, printed);
    assert.equal(printedRow.lineTax, printed.tax);
  });
}
