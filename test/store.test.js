const { test, before, after, mock } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ejs = require("ejs");
const { fixtures, address } = require("./fixtures");
const { configuration } = require("../server");
const { imageUrl } = require("../middlewares/security");
const { literalSearch } = require("../services/validation");
const { shipping, makeCart, placeOrder, CartConflict } = require("../services/checkout");
const Order = require("../model/order.model");

const { app, user, admin, product, category, footwear, password, orders } = fixtures(mock);
const productId = String(product._id);
let server, origin;
before(async () => {
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port;
});
after(() => { server.close(); mock.restoreAll(); });

function client() {
  let cookie = "", token;
  return async function request(url, data, options = {}) {
    const method = options.method || (data ? "POST" : "GET");
    if (method !== "GET" && !token) await request("/user/login");
    const headers = { cookie, ...options.headers };
    if (method !== "GET" && !options.skipToken) headers["x-csrf-token"] = token;
    if (method !== "GET") headers.origin = options.origin || origin;
    let body = data;
    if (data && !(data instanceof FormData)) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(data);
    }
    const response = await fetch(origin + url, { method, headers, body, redirect: "manual" });
    const session = response.headers.get("set-cookie");
    if (session) {
      cookie = session.split(";")[0];
      token = undefined;
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    const text = buffer.toString();
    token = text.match(/name="csrf-token" content="([0-9a-f]+)"/)?.[1] || token;
    const json = response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : null;
    return { status: response.status, headers: response.headers, text, buffer, json, cookie };
  };
}

function checkPage(result) {
  assert.equal(result.status, 200, result.text.slice(0, 100));
  assert.equal(result.headers.get("referrer-policy"), "same-origin");
  const policy = result.headers.get("content-security-policy");
  const nonce = policy.match(/'nonce-([^']+)'/)[1];
  assert.match(policy, /script-src-attr 'none'/);
  for (const [, attrs, code] of result.text.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)) {
    assert.ok(attrs.includes('nonce="' + nonce + '"'));
    new vm.Script(code);
  }
  assert.doesNotMatch(result.text, /\son(click|change|error)=/i);
  assert.doesNotMatch(result.text, /(?:src|href)="(?:images|js|css)\//);
}

async function customer() {
  const request = client();
  const login = await request("/user/login", { email: user.email, password });
  assert.equal(login.status, 302);
  return request;
}

async function prepare(request, qty = 1) {
  const result = await request("/add-to-cart", { productId });
  assert.equal(result.json.success, true);
  if (qty > 1) await request("/update-cart-quantity", { productId, quantity: qty });
  const page = await request("/checkout");
  checkPage(page);
  assert.match(page.text, /id="screenshot"[^>]+disabled/);
  const key = page.text.match(/name="checkoutKey" value="([\w-]+)"/)[1];
  const data = new FormData();
  for (const [k, v] of Object.entries({ ...address, paymentMethod: "COD", deliveryMethod: "Standard", checkoutKey: key })) data.set(k, v);
  return data;
}

test("production settings fail closed and use Render port", () => {
  assert.throws(() => configuration({ RENDER: "true" }), /SESSION_SECRET/);
  assert.throws(() => configuration({ NODE_ENV: "production", SESSION_SECRET: password }), /MONGODB/);
  assert.equal(configuration({ PORT: "8001" }).port, 8001);
});

test("every EJS template and public script parses", () => {
  for (const file of fs.readdirSync("views", { recursive: true }).filter(f => f.endsWith(".ejs"))) {
    ejs.compile(fs.readFileSync(path.join("views", file), "utf8"), { filename: file });
  }
  for (const file of fs.readdirSync("public/js")) {
    new vm.Script(fs.readFileSync(path.join("public/js", file), "utf8"));
  }
});

test("public pages, session tokens, assets and useful error responses", async () => {
  const request = client();
  for (const url of ["/", "/secondpage", "/product/" + productId, "/user/login", "/user/register",
    "/track-order", "/about-us", "/shipping-policy", "/privacy-policy", "/terms-conditions", "/return-policy", "/admin/login"]) {
    const page = await request(url);
    checkPage(page);
    assert.match(page.cookie, /^connect\.sid=/);
    assert.match(page.text, /name="csrf-token" content="[a-f0-9]{64}"/);
    assert.match(page.text, /rel="icon" href="\/images\/favicon\.png\?v=al-rehan-r" type="image\/png" sizes="64x64"/);
  }
  for (const url of ["/css/style.css", "/images/no-product.svg", "/js/al-rehan.js", "/images/favicon.png"]) {
    assert.equal((await request(url)).status, 200, url);
  }
  const favicon = await request("/images/favicon.png?v=al-rehan-r");
  assert.equal(favicon.status, 200);
  assert.equal(favicon.headers.get("content-type"), "image/png");
  assert.equal(favicon.buffer.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(favicon.buffer.readUInt32BE(16), 64);
  assert.equal(favicon.buffer.readUInt32BE(20), 64);
  assert.equal((await request("/product/unknown")).status, 404);
  assert.equal((await request("/missing")).status, 404);
  assert.equal((await request("/healthz")).status, 503);
});

test("same-origin writes and private receipt boundary", async () => {
  const request = client();
  assert.equal((await request("/add-to-cart", { productId }, { origin: "https://elsewhere.example" })).status, 403);
  assert.equal((await request("/uploads/unlisted.png")).status, 404);
  assert.equal((await request("/uploads/screenshots/sample.png")).status, 404);
  assert.equal((await request("/checkout", {})).status, 401);
  assert.equal((await request("/api/orders/" + productId)).status, 401);
  assert.equal((await request("/admin/products/delete/" + productId)).status, 404);
  assert.equal((await request("/admin/orders/" + productId + "/receipt")).headers.get("location"), "/admin/login");
  assert.equal(Order.schema.path("receiptData").options.select, false);
  assert.ok(Order.schema.indexes().some(([keys, options]) => keys.checkoutKey && options.unique && options.sparse));
});

test("literal product search, price display and image formats", async () => {
  const request = client();
  assert.match((await request("/secondpage?search=lawn")).text, /Lawn &amp; cotton/);
  assert.match((await request("/secondpage?search=unknown")).text, /No Products Found/);
  assert.ok(literalSearch("Cotton (2)", true).test("cotton (2)"));
  assert.equal(imageUrl(["dress.jpg"]), imageUrl("/uploads/dress.jpg"));
  assert.equal(imageUrl([]), "/images/no-product.svg");
  assert.equal(imageUrl("https://res.cloudinary.com/example/image/upload/photo.jpg"), "https://res.cloudinary.com/example/image/upload/photo.jpg");
});

test("guest cart survives sign-in, session rotates, logout ends access", async () => {
  const request = client();
  const guest = await request("/add-to-cart", { productId });
  assert.match(guest.cookie, /^connect\.sid=/);
  assert.equal((await request("/checkout")).headers.get("location"), "/user/login");
  const login = await request("/user/login", { email: user.email.toUpperCase(), password });
  assert.notEqual(guest.cookie, login.cookie);
  assert.equal(login.headers.get("location"), "/checkout");
  checkPage(await request("/checkout"));
  checkPage(await request("/cart"));
  assert.equal((await request("/logout", {})).status, 200);
  assert.equal((await request("/profile")).headers.get("location"), "/user/login");
});

test("server validates signup and displays saved addresses correctly", async () => {
  const request = client();
  const registration = { name: "Tester", email: "another@example.test", password: "short" };
  assert.equal((await request("/user/register", registration)).status, 400);
  assert.equal((await request("/user/register", { ...registration, password })).status, 302);
  const signedIn = await customer();
  const page = await signedIn("/profile");
  checkPage(page);
  assert.match(page.text, /Home &amp; family/);
  assert.match(page.text, /data-profile-action="editAddress"/);
  assert.equal((await signedIn("/api/addresses/add", { name: "New" })).status, 400);
});

test("wishlist stores authoritative catalog details", async () => {
  const request = await customer();
  assert.equal((await request("/add-to-wishlist", { productId })).json.success, true);
  const page = await request("/wishlist");
  checkPage(page);
  assert.match(page.text, /Lawn &amp; cotton/);
  assert.match(page.text, /1200/);
  assert.equal((await request("/remove-from-wishlist/" + productId, null, { method: "DELETE" })).json.success, true);
});

test("cart rejects invalid quantities and keeps correct totals and badge counts", async () => {
  const request = client();
  await request("/add-to-cart", { productId });
  const result = await request("/add-to-cart", { productId });
  assert.equal(result.json.cartCount, 2);
  assert.equal(result.json.cart.total, 2400);
  assert.match((await request("/")).text, /id="mobileCartCount">2</);
  for (const quantity of [0, -1, 1.5, "two", null, 999]) {
    assert.ok((await request("/update-cart-quantity", { productId, quantity })).status >= 400);
  }
  assert.equal((await request("/remove-from-cart", { productId })).json.cart.total, 0);
  assert.equal(shipping([{ quantity: 2 }, { quantity: 1 }], "Express"), 600);
});

test("COD checkout, duplicate prevention, public tracking and owner view", async () => {
  const request = await customer();
  const data = await prepare(request, 2);
  const before = product.inStock;
  const result = await request("/checkout", data);
  assert.equal(result.status, 200, result.text);
  const order = orders.at(-1);
  assert.equal(order.total, 2640);
  assert.equal(result.json.total, order.total);
  assert.equal(result.json.paymentMethod, "COD");
  assert.equal(product.inStock, before - 2);
  assert.equal(order.status, "Pending");
  assert.equal(order.paymentScreenshot, null);
  assert.equal((await request("/checkout", data)).status, 409);
  const track = await client()("/api/track-order", { readableOrderId: result.json.readableOrderId.toLowerCase() });
  assert.deepEqual(Object.keys(track.json.order).sort(), ["orderDate", "readableOrderId", "status"]);
  assert.equal((await request("/api/orders/" + order._id)).json.order.readableOrderId, order.readableOrderId);
  checkPage(await request("/profile"));
  assert.equal((await request("/checkout")).headers.get("location"), "/cart");
});

test("EasyPaisa requires a valid screenshot and stays pending for administrator review", async () => {
  const request = await customer();
  const data = await prepare(request);
  data.set("paymentMethod", "EasyPaisa");
  data.set("deliveryMethod", "Express");
  assert.equal((await request("/checkout", data)).status, 400);
  data.set("screenshot", new Blob(["invalid"], { type: "image/png" }), "sample.png");
  assert.equal((await request("/checkout", data)).status, 400);
  const bytes = fs.readFileSync("public/images/favicon.png");
  data.set("screenshot", new Blob([bytes], { type: "image/png" }), "sample.png");
  const result = await request("/checkout", data);
  assert.equal(result.status, 200, result.text);
  const order = orders.at(-1);
  assert.equal(order.status, "Pending");
  assert.equal(order.total, 1700);
  assert.equal(order.paymentScreenshot, "private");
  const owner = await request("/api/orders/" + order._id);
  assert.equal(owner.json.order.paymentScreenshot, undefined);
  assert.equal(owner.json.order.receiptData, undefined);
  assert.equal(owner.json.order.checkoutKey, undefined);
  const url = "/admin/orders/" + order._id;
  assert.equal((await request(url + "/receipt")).status, 302);
  const staff = client();
  assert.equal((await staff("/admin/login", { username: admin.username, password })).status, 302);
  const receipt = await staff(url + "/receipt");
  assert.equal(receipt.status, 200);
  assert.ok(receipt.buffer.equals(bytes));
  for (const page of ["/admin/dashboard", "/admin/categories", "/admin/categories/create",
    "/admin/analytics", "/admin/customers", "/admin/categories/edit/" + category._id, "/admin/products",
    "/admin/orders", "/admin/customers/" + user._id + "/orders", "/admin/products/create", "/admin/products/edit/" + productId]) {
    const screen = await staff(page);
    checkPage(screen);
    assert.match(screen.text, /id="adminMenu"/);
    assert.match(screen.text, /href="\/css\/adminSB.css"/);
    assert.equal((screen.text.match(/<h1\b/g) || []).length, 1, page);
  }
  assert.equal((await staff(url + "/update-status", { status: "Shipped" })).status, 409);
  const before = product.inStock;
  for (let i = 0; i < 2; i++) assert.equal((await staff(url + "/update-status", { status: "Cancelled" })).status, 200);
  assert.equal(product.inStock, before + 1);
  assert.equal((await staff("/logout", {}, { headers: { accept: "text/html" } })).status, 303);
});

test("stale price or insufficient stock aborts without placing an order", async () => {
  const before = product.inStock;
  const count = orders.length;
  const line = { productId, price: product.price, quantity: 1 };
  for (const changed of [{ price: product.price + 1 }, { quantity: before + 1 }]) {
    const cart = makeCart([line, { ...line, ...changed }]);
    await assert.rejects(placeOrder({ userId: user._id, cart }), CartConflict);
    assert.equal(product.inStock, before);
    assert.equal(orders.length, count);
  }
});

test("forms, fetch and multipart checkout require the current session token", async () => {
  const request = client();
  const page = await request("/user/login");
  assert.match(page.headers.get("set-cookie"), /HttpOnly.*SameSite=Lax/);
  const token = page.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
  assert.equal((await request("/add-to-cart", { productId }, { skipToken: true })).status, 403);
  assert.equal((await client()("/add-to-cart", { productId, _csrf: token }, { skipToken: true })).status, 403);
  const form = new URLSearchParams({ email: user.email, password, _csrf: token });
  const login = await fetch(origin + "/user/login", {
    method: "POST", body: form, redirect: "manual", headers: { origin, cookie: page.cookie }
  });
  assert.equal(login.status, 302);
  assert.equal((await request("/add-to-cart", { productId, _csrf: token }, { skipToken: true })).status, 403);
  const buyer = await customer();
  const data = await prepare(buyer);
  assert.equal((await buyer("/checkout", data, { skipToken: true })).status, 403);
  assert.equal((await request("/health")).status, 503);
});

test("sizes are separate lines but share stock, with size-specific edits and removal", async () => {
  const request = await customer();
  product.sizes = ["S", "M"];
  try {
    assert.equal((await request("/add-to-cart", { productId })).status, 400);
    assert.equal((await request("/add-to-cart", { productId, size: "L" })).status, 400);
    assert.equal((await request("/add-to-cart", { productId, size: "S", quantity: 2 })).json.cartCount, 2);
    assert.equal((await request("/add-to-cart", { productId, size: "M", quantity: product.inStock })).status, 409);
    const both = await request("/add-to-cart", { productId, size: "M" });
    assert.equal(both.json.cart.items.length, 2);
    assert.match((await request("/cart")).text, /Size M/);
    assert.match((await request("/secondpage")).text, /Choose size/);
    const one = await request("/update-cart-quantity", { productId, size: "M", quantity: 2 });
    assert.equal(one.json.cartCount, 4);
    const left = await request("/remove-from-cart", { productId, size: "S" });
    assert.deepEqual(left.json.cart.items.map(line => line.size), ["M"]);
    assert.match((await request("/checkout")).text, /· M/);
  } finally { product.sizes = []; }
});

test("footwear audiences, legacy clothing and storefront filters stay separated", async () => {
  const request = client();
  const catalog = async path => (await request("/api/products?" + path)).json.products.map(p => p.title);
  assert.deepEqual(await catalog("category=Footwear"), ["Tan leather chappal", "Embroidered khussa"]);
  assert.deepEqual(await catalog("category=Footwear&subcategory=Men"), ["Tan leather chappal"]);
  assert.deepEqual(await catalog("category=Footwear&subcategory=Women"), ["Embroidered khussa"]);
  assert.deepEqual(await catalog("category=Footwear&subcategory=Men%27s"), ["Tan leather chappal"]);
  assert.deepEqual(await catalog("category=Stitched"), ["Lawn & cotton", "Legacy kurti"]);
  assert.deepEqual(await catalog("category=Ready-to-Wear"), ["Lawn & cotton", "Legacy kurti"]);
  assert.deepEqual(await catalog("category=Ready-to-Wear&subcategory=Kurtis"), ["Legacy kurti"]);
  assert.deepEqual(await catalog("search=ready%20to%20wear"), ["Lawn & cotton", "Legacy kurti"]);
  const shop = await request("/secondpage?category=Footwear&subcategory=Women&sort=price_asc");
  checkPage(shop);
  assert.match(shop.text, /Women&#39;s Footwear/);
  assert.match(shop.text, /id="footwearAudience"/);
  assert.match(shop.text, /value="Women" selected/);
  assert.match(shop.text, /value="price_asc" selected/);
  assert.doesNotMatch(shop.text, /Tan leather chappal/);
  assert.equal((await request("/api/products?category=Footwear&subcategory=invalid")).status, 400);
});

test("admin can classify footwear but cannot save missing or invalid audiences", async () => {
  const request = client();
  assert.equal((await request("/admin/login", {username: admin.username, password})).status, 302);
  const form = await request("/admin/products/create");
  checkPage(form);
  assert.match(form.text, /data-subs="Men\|Women"/);
  const submit = audience => {
    const data = new FormData();
    for (const [name,value] of Object.entries({title:"New shoe", description:"QA shoe", price:"2400", inStock:"2", category:String(footwear._id), sizes:"EU 40, EU 41"})) data.set(name,value);
    if (audience) data.set("subcategories", audience);
    return request("/admin/products/create",data);
  };
  assert.equal((await submit("")).status,400);
  assert.equal((await submit("Kurtis")).status,400);
  assert.equal((await submit("Men")).status,302);
  const results = (await request("/api/products?category=Footwear&subcategory=Men")).json.products;
  const added = results.find(p => p.title === "New shoe");
  assert.deepEqual(added.subcategories,["Men"]);
  assert.deepEqual(added.sizes,["EU 40","EU 41"]);
  assert.equal((await request("/admin/categories/create",{categoryName:"Ready to Wear"})).status,409);
  assert.equal((await request("/admin/categories/delete/" + footwear._id, {})).status,409);
});

test("storefront artwork and navigation are present and category links return catalog pages", async () => {
  const request = client();
  const home = await request("/");
  assert.match(home.text, /Threads of /);
  assert.match(home.text, /id="arSearch"/);
  assert.match(home.text, /id="arDrawer"/);
  assert.match(home.text, /href="\/product\/[a-f0-9]{24}"/);
  for (const file of ["haveli", "collections", "footwear"]) {
    const asset = await request("/images/" + file + ".jpg");
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get("content-type"), "image/jpeg");
    assert.equal(asset.buffer.subarray(-2).toString("hex"), "ffd9");
  }
  for (const category of ["Stitched", "Unstitched", "Footwear", "Kids"]) {
    const url = "/secondpage?category=" + category;
    assert.ok(home.text.includes('href="' + url + '"'));
    checkPage(await request(url));
  }
  assert.doesNotMatch(home.text, /Ready.to.Wear/i);
  assert.match(home.text, /Men &amp; Women/);
  assert.match(home.text, /category=Footwear&amp;subcategory=Men/);
  assert.match(home.text, /category=Footwear&amp;subcategory=Women/);
  const about = await request("/about-us");
  assert.match(about.text, /PKR 190/);
  assert.doesNotMatch(about.text, /PKR 200/);
});

test("interior pages use the shared responsive layout and one page heading", async () => {
  const request = client();
  for (const path of ["/secondpage?category=Stitched", "/secondpage?search=lawn", "/admin/login",
    "/track-order", "/user/login", "/user/register", "/privacy-policy", "/terms-conditions", "/shipping-policy",
    "/return-policy", "/about-us", "/product/" + productId]) {
    const page = await request(path);
    checkPage(page);
    assert.ok(page.text.includes('href="/css/heritage.css"'), path);
    assert.ok(page.text.includes('name="viewport"'), path);
    assert.equal((page.text.match(/<h1\b/g) || []).length, 1, path);
  }
  const signedIn = await customer();
  await prepare(signedIn);
  for (const path of ["/cart", "/checkout", "/wishlist", "/profile"]) {
    const page = await signedIn(path);
    checkPage(page);
    assert.equal((page.text.match(/<h1\b/g) || []).length, 1, path);
  }
  const style = await request("/css/heritage.css");
  assert.equal(style.status, 200);
  assert.match(style.text, /@media/);
});

test("admin order fulfillment, invoice ownership, alerts and customer tracking", async () => {
  const buyer = await customer();
  const staff = client();
  assert.equal((await staff("/admin/login", { username: admin.username, password })).status, 302);
  const order = orders.find(o => o.paymentMethod === "COD" && o.status === "Pending");
  assert.ok(order);
  const url = "/admin/orders/" + order._id;
  const invoicePath = "/orders/" + order._id + "/invoice";
  assert.equal((await buyer(url)).status, 302);
  assert.equal((await buyer("/admin/api/order-alerts")).status, 401);
  assert.equal((await client()(invoicePath)).status, 302);
  assert.equal((await buyer("/orders/000000000000000000000001/invoice")).status, 404);
  checkPage(await buyer(invoicePath));
  checkPage(await staff(url + "/invoice"));
  checkPage(await staff(url));
  const result = await staff("/admin/orders?status=Pending&search=" + order.readableOrderId);
  assert.ok(result.text.includes(order.readableOrderId));
  const noMatch = await staff("/admin/orders?search=does-not-exist");
  assert.match(noMatch.text, /No orders match/);
  const alerts = (await staff("/admin/api/order-alerts")).json;
  assert.ok(alerts.pending > 0);
  assert.equal((await staff(url + "/update-status", { status: "Delivered" })).status, 409);
  assert.equal((await staff(url + "/update-status", { status: "Confirmed", expectedStatus: "Pending" })).status, 200);
  assert.equal((await staff(url + "/update-status", { status: "Shipped", expectedStatus: "Pending" })).status, 409);
  assert.equal((await staff(url + "/update-status", { status: "Shipped" })).status, 400);
  assert.equal((await staff(url + "/update-status", { status: "Shipped", courier: "Sample Courier", trackingNumber: "QA-001" })).status, 200);
  const owner = (await buyer("/api/orders/" + order._id)).json.order;
  assert.deepEqual(owner.courier, { name: "Sample Courier", trackingNumber: "QA-001" });
  const publicOrder = (await client()("/api/track-order", { readableOrderId: order.readableOrderId })).json.order;
  assert.equal(publicOrder.status, "Shipped");
  assert.equal(publicOrder.courier, undefined);
  assert.equal((await staff(url + "/update-status", { status: "Cancelled" })).status, 409);
  assert.equal((await staff(url + "/update-status", { status: "Delivered" })).status, 400);
  assert.equal((await staff(url + "/update-status", { status: "Delivered", paymentCollected: true })).status, 200);
  assert.equal(order.history.at(-1).status, "Delivered");
  assert.equal((await buyer("/api/orders/" + order._id)).json.order.paymentState, "Collected");
  assert.equal((await staff(url + "/update-status", { status: "Cancelled" })).status, 409);
});

test("returns require owner authorization, enforce eligibility and record refunds only after inspection", async () => {
  const buyer = await customer();
  const staff = client();
  await staff("/admin/login", {username:admin.username,password});
  const order = orders.find(o=>o.status==="Delivered" && o.paymentMethod==="COD");
  assert.ok(order);
  const own = "/orders/"+order._id+"/return";
  const manage = "/admin/orders/"+order._id+"/return";
  const item = order.items[0];
  const data = {type:"Refund",reason:"The garment is not the correct size.",condition:"yes",quantities:{[item._id]:1}};
  checkPage(await buyer(own));
  assert.equal((await buyer("/orders/000000000000000000000001/return")).status,404);
  assert.equal((await client()(own,data)).status,401);
  assert.equal((await buyer(own,data,{skipToken:true})).status,403);
  assert.equal((await buyer(own,{...data,quantities:{[item._id]:item.quantity+1}})).status,400);
  const pending=orders.find(o=>o.status!=="Delivered"); assert.ok(pending);
  assert.equal((await buyer("/orders/"+pending._id+"/return",data)).status,409);
  assert.equal((await buyer(own,data)).status,303);
  assert.equal((await buyer(own,data)).status,409);
  checkPage(await buyer(own));
  assert.match((await buyer(own)).text,/Requested/);
  assert.equal((await buyer(manage,{status:"Approved",expectedStatus:"Requested"})).status,401);
  checkPage(await staff("/admin/returns"));
  assert.match((await staff("/admin/returns?status=Requested")).text,new RegExp(order.readableOrderId));
  checkPage(await staff(manage));
  assert.equal((await staff(manage,{status:"Refunded",expectedStatus:"Requested"})).status,409);
  assert.equal((await staff(manage,{status:"Approved",expectedStatus:"Requested"})).status,303);
  assert.equal((await staff(manage,{status:"Received",expectedStatus:"Approved"})).status,303);
  const stock=product.inStock;
  const refund={status:"Refunded",expectedStatus:"Received",amount:String(item.price),note:"TEST-REFERENCE",completed:"yes",restock:"yes"};
  assert.equal((await staff(manage,{...refund,amount:String(item.price+1)})).status,400);
  assert.equal((await staff(manage,{...refund,completed:"no"})).status,400);
  assert.equal((await staff(manage,refund)).status,303);
  assert.equal(product.inStock,stock+1);
  assert.equal((await staff(manage,refund)).status,409);
  assert.equal(product.inStock,stock+1);
  assert.match((await buyer(own)).text,/Refund recorded/);
  assert.doesNotMatch((await buyer(own)).text,/TEST-REFERENCE/);
  checkPage(await staff(manage));
  checkPage(await staff("/admin/orders/"+order._id));
  assert.equal((await buyer("/admin/api/analytics")).status,401);
  checkPage(await staff("/admin/analytics?range=7"));
  const stats=(await staff("/admin/api/analytics?range=7")).json;
  assert.equal(stats.trend.length,7);
  assert.equal(stats.netRevenue,order.total-item.price);
  assert.equal(stats.counts.Delivered,1);
  assert.equal(stats.refunds,item.price);
});



