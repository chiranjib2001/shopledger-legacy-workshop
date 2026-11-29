const assert = require('node:assert/strict');
const { IncomingMessage, ServerResponse } = require('node:http');
const { Socket } = require('node:net');
const { test } = require('node:test');

const store = require('../lib/store');
const app = require('../server');

function mockStore(t, products, customers = []) {
  let db = { products, customers, orders: [], nextOrderId: 1001 };
  t.mock.method(store, 'read', () => structuredClone(db));
  t.mock.method(store, 'write', (updated) => {
    db = structuredClone(updated);
  });
}

async function request(method, path, expectedStatus, body) {
  // Run the registered routes and middleware in process.
  const response = await new Promise((resolve, reject) => {
    const req = new IncomingMessage(new Socket());
    req.method = method;
    req.url = path;
    if (body !== undefined) {
      const json = Buffer.from(JSON.stringify(body));
      req.headers = {
        'content-type': 'application/json',
        'content-length': String(json.length)
      };
      req.push(json);
    }
    req.push(null);

    const res = new ServerResponse(req);
    res.end = (content) => {
      resolve({ status: res.statusCode, text: content?.toString() || '' });
      return res;
    };
    app.handle(req, res, (error) => {
      reject(error || new Error(`No response for ${method} ${path}`));
    });
  });
  assert.equal(response.status, expectedStatus, response.text);
  return response.text;
}

async function postJson(path, body, expectedStatus) {
  return JSON.parse(await request('POST', path, expectedStatus, body));
}

function getInvoice(id) {
  return request('GET', `/orders/${id}/invoice`, 200);
}

function amounts({ subtotal, discount, tax, total }) {
  return { subtotal, discount, tax, total };
}

test('checkout and printable invoice agree for an 18% item without a coupon', async (t) => {
  mockStore(t, [
    { id: 1, name: 'Tea', sku: 'TEA', hsn: '0902', price: 100, stock: 10 }
  ]);
  const cart = { items: [{ id: 1, qty: 2 }] };

  const { totals } = await postJson('/api/pricing/preview', cart, 200);
  const order = await postJson('/api/orders', cart, 201);
  const html = await getInvoice(order.id);

  assert.deepEqual(amounts(totals), { subtotal: 200, discount: 0, tax: 36, total: 236 });
  assert.deepEqual(amounts(order), amounts(totals));
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td[^>]*>₹36\.00<\/td>/);
  assert.match(html, /Invoice Total<\/td><td[^>]*>₹236\.00<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('printable invoice matches the mixed-HSN order billed to khata', async (t) => {
  mockStore(t, [
    { id: 1, name: 'Rice', sku: 'RICE', hsn: '1006', price: 100, stock: 10 },
    { id: 2, name: 'Ghee', sku: 'GHEE', hsn: '0405', price: 100, stock: 10 },
    { id: 3, name: 'Tea', sku: 'TEA', hsn: '0902', price: 100, stock: 10 }
  ], [{ id: 1, name: 'Test Customer', creditLimit: 1000 }]);
  const cart = {
    items: [{ id: 1, qty: 2 }, { id: 2, qty: 1 }, { id: 3, qty: 1 }],
    coupon: ' flat50 '
  };

  const { totals } = await postJson('/api/pricing/preview', cart, 200);
  const order = await postJson('/api/orders', {
    ...cart, paymentMode: 'khata', customerId: 1
  }, 201);
  const saved = JSON.parse(await request('GET', `/api/orders/${order.id}`, 200));
  assert.deepEqual(saved, order);
  assert.deepEqual(amounts(totals), { subtotal: 400, discount: 50, tax: 35, total: 385 });
  assert.deepEqual(
    totals.lines.map(({ gstPercent, discount, taxable, tax }) => ({ gstPercent, discount, taxable, tax })),
    [
      { gstPercent: 5, discount: 25, taxable: 175, tax: 8.75 },
      { gstPercent: 12, discount: 12.5, taxable: 87.5, tax: 10.5 },
      { gstPercent: 18, discount: 12.5, taxable: 87.5, tax: 15.75 }
    ]
  );
  assert.deepEqual(amounts(order), amounts(totals));
  assert.equal(order.coupon, 'FLAT50');
  assert.equal(store.read().customers[0].totalBilled, 385);

  const html = await getInvoice(order.id);
  assert.deepEqual({
    tax: html.match(/Total GST\)<\/td><td[^>]*>([^<]+)/)?.[1],
    total: html.match(/Invoice Total<\/td><td[^>]*>([^<]+)/)?.[1]
  }, { tax: '₹35.00', total: '₹385.00' });
  const printedGst = [...html.matchAll(/<td class="r">(\d+%)<\/td><td class="r">(₹[\d.]+)<\/td>/g)]
    .map(([, rate, tax]) => [rate, tax]);
  assert.deepEqual(printedGst, [['5%', '₹8.75'], ['12%', '₹10.50'], ['18%', '₹15.75']]);
  assert.match(html, /Coupon Discount \(FLAT50\)<\/td><td[^>]*>-₹50\.00<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('the invoice uses the capped SAVE10 discount and applies GST after the discount', async (t) => {
  mockStore(t, [
    { id: 1, name: 'Tea', sku: 'TEA', hsn: '0902', price: 1000, stock: 10 }
  ]);
  const cart = { items: [{ id: 1, qty: 2 }], coupon: 'SAVE10' };

  const { totals } = await postJson('/api/pricing/preview', cart, 200);
  const order = await postJson('/api/orders', cart, 201);
  const html = await getInvoice(order.id);

  assert.deepEqual(amounts(totals), { subtotal: 2000, discount: 150, tax: 333, total: 2183 });
  assert.deepEqual(amounts(order), amounts(totals));
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td[^>]*>₹333\.00<\/td>/);
  assert.match(html, /Coupon Discount \(SAVE10\)<\/td><td[^>]*>-₹150\.00<\/td>/);
  assert.match(html, /Invoice Total<\/td><td[^>]*>₹2183\.00<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('WELCOME discount and GST match checkout in the invoice and reconciliation', async (t) => {
  mockStore(t, [
    { id: 1, name: 'Tea', sku: 'TEA', hsn: '0902', price: 100, stock: 10 }
  ]);
  const cart = { items: [{ id: 1, qty: 1 }], coupon: 'WELCOME' };

  const order = await postJson('/api/orders', cart, 201);
  const html = await getInvoice(order.id);
  const reconciliation = JSON.parse(await request('GET', '/api/reports/gst-reconciliation', 200));

  assert.deepEqual(amounts(order), { subtotal: 100, discount: 5, tax: 17.1, total: 112.1 });
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td[^>]*>₹17\.10<\/td>/);
  assert.match(html, /Coupon Discount \(WELCOME\)<\/td><td[^>]*>-₹5\.00<\/td>/);
  assert.match(html, /Invoice Total<\/td><td[^>]*>₹112\.10<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
  assert.deepEqual(reconciliation, {
    totalChecked: 1,
    mismatchCount: 0,
    totalDelta: 0,
    rows: [{
      orderId: order.id,
      date: order.date,
      customer: 'Walk-in',
      coupon: 'WELCOME',
      ledgerSubtotal: 100,
      ledgerDiscount: 5,
      ledgerTax: 17.1,
      ledgerTotal: 112.1,
      invoiceDiscount: 5,
      invoiceTax: 17.1,
      invoiceTotal: 112.1,
      delta: 0,
      matched: true
    }]
  });
});
