// Run with playwright-core and Chrome installed. Only synthetic fixtures are used.
const { chromium } = require('playwright-core');
const { mock } = require('node:test');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { fixtures } = require('./fixtures');

async function check() {
  const { app, user, admin, product, category, password } = fixtures(mock);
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
    await audit(['/','/secondpage?category=Stitched','/user/login','/user/register',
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
    await page.click('#addToCartBtn');
    await page.waitForFunction(() => document.querySelector('#cartCount').textContent.trim() === '1');
    await audit(['/cart','/checkout','/wishlist','/profile','/admin/login']);
    await page.fill('#loginUsername', admin.username);
    await page.fill('#loginPassword', password);
    await page.click('form[action="/admin/login"] button');
    await audit(['/admin/dashboard','/admin/orders','/admin/products','/admin/products/create',
      '/admin/products/edit/'+product._id,'/admin/categories','/admin/categories/create',
      '/admin/categories/edit/'+category._id,'/admin/customers','/admin/customers/'+user._id+'/orders','/admin/analytics']);
    await page.setViewportSize({width:390,height:844});
    await page.getByLabel('Open admin menu').click();
    await page.locator('#adminMenu.show').waitFor();
    await page.getByLabel('Close menu').click();
    assert.deepEqual(failures, []);
  } finally {
    if (browser) await browser.close();
    server.close();
    mock.restoreAll();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
