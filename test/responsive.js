// Run with playwright-core and Chrome installed. Only synthetic fixtures are used.
const { chromium } = require('playwright-core');
const { mock } = require('node:test');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { fixtures } = require('./fixtures');

async function check() {
  const { app, user, admin, product, category, password, orders } = fixtures(mock);
  product.price = 1999;
  product.sizes = ['S','M','L'];
  const server = app.listen(0, '127.0.0.1');
  let browser;
  try {
    await once(server, 'listening');
    const baseURL = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({ channel:'chrome' });
    const page = await browser.newPage({ baseURL });
    page.setDefaultTimeout(10000);
    const failures = [];
    const visit = async url => {
      const response = await page.goto(url);
      assert.equal(response.status(), 200, url);
      assert.equal(new URL(page.url()).pathname, url.split('?')[0]);
    };
    const audit = async paths => {
      for (const path of paths) {
        await visit(path);
        await page.evaluate(() => document.fonts.ready.then(() => true));
        for (const width of [320,390,768,1024,1280]) {
          await page.setViewportSize({width,height:850});
          const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          if (extra > 1) {
            const outside = await page.evaluate(() => Array.from(document.querySelectorAll('body *'))
              .filter(node => node.getBoundingClientRect().right > innerWidth + 1)
              .slice(0, 6).map(node => node.tagName + '.' + node.className));
            failures.push({path, width, extra, outside});
          }
        }
        console.log('Measured', path);
      }
    };
    await audit(['/','/secondpage?category=Stitched','/secondpage?category=Footwear','/secondpage?category=Footwear&subcategory=Men','/secondpage?category=Footwear&subcategory=Women','/user/login','/user/register',
      '/product/' + product._id,'/about-us','/track-order','/return-policy','/shipping-policy','/terms-conditions','/privacy-policy']);
    await page.setViewportSize({width:320,height:740});
    await page.getByLabel('Open menu').click();
    await page.getByLabel('Close menu').click();
    await visit('/user/login');
    await page.fill('#email', user.email);
    await page.fill('#password', password);
    await page.click('form[action="/user/login"] button[type=submit]');
    await visit('/product/' + product._id);
    await page.click('[data-size="M"]');
    await page.fill('#bagQuantity', '2');
    await page.click('#addToCartBtn');
    await page.waitForFunction(() => document.querySelector('#cartCount').textContent.trim() === '2');
    await audit(['/cart','/checkout','/wishlist','/profile','/admin/login']);
    // Exercise actual checkout controls without a production account or payment.
    let posts = 0;
    page.on('request', req => {
      if (req.url() === baseURL + '/checkout' && req.method() === 'POST') posts++;
    });
    await visit('/checkout');
    assert.equal(await page.inputValue('#name'), user.name);
    assert.equal(await page.textContent('#totalSummary'), 'PKR 4238.00');
    await page.fill('#zipCode', ' ');
    await page.fill('#phone', 'abc');
    await page.click('#placeOrderBtn');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'zipCode');
    assert.ok(await page.isVisible('#phoneError'));
    assert.equal(posts, 0);
    await page.fill('#zipCode', '54000');
    await page.fill('#phone', '0300 1234567');
    await page.check('#easypaisaRadio');
    await page.click('#placeOrderBtn');
    assert.ok(await page.isVisible('#screenshotError'));
    await page.check('#paymentCOD');
    assert.ok(await page.isDisabled('#screenshot'));
    await page.dblclick('#placeOrderBtn');
    await page.waitForSelector('#orderReceived');
    assert.equal(posts, 1);
    assert.equal(orders.length, 1);
    assert.equal(orders[0].total, 4238);
    assert.equal(orders[0].paymentMethod, 'COD');
    assert.equal(await page.textContent('#placedOrderId'), orders[0].readableOrderId);
    assert.equal(await page.textContent('#cartCount'), '0');
    await page.click('#trackPlacedOrder');
    await page.waitForSelector('#orderStatusDisplay');
    assert.equal(await page.textContent('#displayOrderId'), orders[0].readableOrderId);
    assert.equal(await page.textContent('#currentStatus'), 'Pending');
    console.log('COD checkout, validation, double click and tracking passed');

    await page.setViewportSize({width:320,height:740});
    await visit('/product/' + product._id);
    await page.click('[data-size="S"]');
    await page.click('#addToCartBtn');
    await page.waitForFunction(() => document.querySelector('#cartCount').textContent.trim() === '1');
    await visit('/checkout');
    await page.check('#deliveryExpress');
    await page.check('#easypaisaRadio');
    assert.equal(await page.textContent('#transferAmount'), 'PKR 2499.00');
    await page.setInputFiles('#screenshot', {name:'sample.png', mimeType:'image/png', buffer:Buffer.from('invalid')});
    await page.click('#placeOrderBtn');
    await page.waitForSelector('#checkoutFeedback');
    assert.equal(orders.length, 1);
    assert.ok(await page.isEnabled('#placeOrderBtn'));
    await page.setInputFiles('#screenshot', 'public/images/favicon.png');
    await page.click('#placeOrderBtn');
    await page.waitForSelector('#orderReceived');
    assert.equal(orders.length, 2);
    assert.equal(orders[1].total, 2499);
    assert.equal(orders[1].paymentMethod, 'EasyPaisa');
    assert.equal(orders[1].status, 'Pending');
    assert.equal(orders[1].paymentScreenshot, 'private');
    assert.equal(product.inStock, 5);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    console.log('Mobile EasyPaisa express checkout, invalid receipt and retry passed');
    await visit('/admin/login');
    await page.fill('#loginUsername', admin.username);
    await page.fill('#loginPassword', password);
    await page.click('form[action="/admin/login"] button');
    const cod = orders[0];
    const easy = orders[1];
    const detail = '/admin/orders/' + cod._id;
    await audit(['/admin/dashboard','/admin/orders',detail,detail+'/invoice','/admin/products','/admin/products/create',
      '/admin/products/edit/'+product._id,'/admin/categories','/admin/categories/create',
      '/admin/categories/edit/'+category._id,'/admin/customers','/admin/customers/'+user._id+'/orders','/admin/analytics','/admin/returns']);
    await page.setViewportSize({width:390,height:844});
    await visit('/admin/orders?status=Pending');
    assert.ok(await page.isVisible('#pendingAlertCount'));
    await page.waitForFunction(() => document.querySelector('#pendingAlertCount').textContent.includes('pending'));
    await visit(detail);
    await page.getByRole('button',{name:'Confirm order'}).click();
    await page.waitForSelector('#trackingNumber');
    await page.fill('#courier','Leopards Courier');
    await page.fill('#trackingNumber','QA-002');
    await page.getByRole('button',{name:'Mark as shipped'}).click();
    await page.waitForSelector('[name="paymentCollected"]');
    assert.ok((await page.textContent('.tracking-facts')).includes('QA-002'));
    assert.ok(await page.getByRole('link',{name:'Track on Leopards'}).isVisible());
    await page.check('[name="paymentCollected"]');
    await page.getByRole('button',{name:'Mark as delivered'}).click();
    await page.getByText('This order is closed.').waitFor();
    assert.equal(cod.status,'Delivered');
    await visit('/admin/orders/'+easy._id);
    await page.check('[name="paymentVerified"]');
    await page.getByRole('button',{name:'Confirm order'}).click();
    await page.waitForSelector('#trackingNumber');
    assert.ok(easy.paymentVerifiedAt);
    console.log('Admin fulfillment, pending alert, invoice and mobile COD/EasyPaisa controls passed');
    await page.getByLabel('Open admin menu').click();
    await page.locator('#adminMenu.show').waitFor();
    await page.getByLabel('Close menu').click();
    await audit(['/admin/analytics?range=7','/admin/returns']);
    await visit('/user/login');
    await page.fill('#email',user.email); await page.fill('#password',password);
    await page.click('form[action="/user/login"] button[type=submit]');
    const own='/orders/'+cod._id+'/return';
    await audit([own]);
    await page.fill('input[type="number"]','1');
    await page.fill('#returnReason','The garment does not fit as expected.');
    await page.check('input[name="condition"]');
    await page.getByRole('button',{name:'Submit request'}).click();
    await page.getByText('Request history').waitFor();
    assert.equal(cod.returnRequest.status,'Requested');
    await visit('/admin/login');
    await page.fill('#loginUsername',admin.username);await page.fill('#loginPassword',password);
    await page.click('form[action="/admin/login"] button');
    await audit(['/admin/returns',detail+'/return']);
    await visit(detail+'/return');
    await page.getByRole('button',{name:'Approve return'}).click();
    await page.getByRole('button',{name:'Mark items received'}).click();
    await page.fill('#note','QA-REFUND');
    await page.check('input[name="completed"]');
    await page.check('input[name="restock"]');
    await page.getByRole('button',{name:'Record completed refund'}).click();
    await page.getByText('This request is closed.').waitFor();
    assert.equal(cod.returnRequest.status,'Refunded');
    await audit(['/admin/analytics?range=7',detail+'/return']);
    console.log('Return request and refund controls, responsive analytics and carrier link passed');
    assert.deepEqual(failures, []);
  } finally {
    if (browser) await browser.close();
    server.close();
    mock.restoreAll();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });

