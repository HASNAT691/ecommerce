const { test, describe } = require("node:test");
const assert = require("node:assert");

describe("1. Validation Middleware", () => {
  const { validateStringFields } = require("../middlewares/validation.middleware");

  test("rejects missing required fields", () => {
    const middleware = validateStringFields(["email", "password"]);
    const req = { body: { email: "test@example.com" } };
    let statusSent = null;
    let messageSent = null;
    const res = {
      status: (code) => {
        statusSent = code;
        return {
          send: (msg) => { messageSent = msg; },
        };
      },
    };
    let nextCalled = false;
    middleware(req, res, () => { nextCalled = true; });

    assert.strictEqual(statusSent, 400);
    assert.strictEqual(nextCalled, false);
    assert.match(messageSent, /Missing required field password/);
  });

  test("rejects non-string injection objects (NoSQL protection)", () => {
    const middleware = validateStringFields(["password"]);
    const req = { body: { password: { $gt: "" } } };
    let statusSent = null;
    const res = {
      status: (code) => {
        statusSent = code;
        return { send: () => {} };
      },
    };
    let nextCalled = false;
    middleware(req, res, () => { nextCalled = true; });

    assert.strictEqual(statusSent, 400);
    assert.strictEqual(nextCalled, false);
  });

  test("passes valid strings", () => {
    const middleware = validateStringFields(["name", "email"]);
    const req = { body: { name: "Fatima", email: "fatima@example.com" } };
    let nextCalled = false;
    const res = {};
    middleware(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, true);
  });
});

describe("Session CSRF protection", () => {
  const { generateToken, verifyToken } = require("../middlewares/csrf.middleware");

  test("token belongs to a single session and supports multiple tabs", () => {
    const req = { session: {} };
    const token = generateToken(req);
    assert.match(token, /^[a-f0-9]{64}$/);
    assert.strictEqual(generateToken(req), token);
    assert.notStrictEqual(generateToken({ session: {} }), token);
  });

  for (const channel of ["header", "form"]) {
    test("checks the token submitted by " + channel, () => {
      const req = { session: {}, body: {} };
      const token = generateToken(req);
      req.get = () => channel === "header" ? token : undefined;
      if (channel === "form") req.body._csrf = token;
      let accepted = false;
      verifyToken(req, {}, () => { accepted = true; });
      assert.strictEqual(accepted, true);
    });
  }

  test("rejects mismatched tokens", () => {
    const req = { session: {}, get: () => "a".repeat(64) };
    generateToken(req);
    const res = { status(n) { assert.strictEqual(n, 403); return this; }, json() {} };
    verifyToken(req, res, () => assert.fail("Unexpected acceptance"));
  });
});

test("shipping includes every unit and waives standard fees at the threshold", () => {
  const { shipping } = require("../services/checkout");
  const items = [{ price: 2499, quantity: 2 }];
  assert.strictEqual(shipping(items, "Standard"), 240);
  items[0].price = 2500;
  assert.strictEqual(shipping(items, "Standard"), 0);
  assert.strictEqual(shipping(items, "Express"), 550);
});

test("literal searches treat punctuation as catalog text", () => {
  const { literalSearch } = require("../services/validation");
  assert.ok(literalSearch("test(name)+[a-z].*").test("test(name)+[a-z].*"));
  assert.ok(!literalSearch(".*").test("lawn"));
});

test("branded transactional email escapes markup and preserves plain text", () => {
  const {emailJobs}=require("../services/order-email");
  const {carrierTrackingUrl}=require("../services/courier-tracking");
  const order={_id:"000000000000000000000001",readableOrderId:"AAAAAAAAAAAAAAAA",status:"Pending",paymentMethod:"COD",total:1000,items:[{title:"<img onerror=alert(1)> & silk",price:1000,quantity:1}]};
  const settings={key:"test",sender:"store@example.test",admin:"staff@example.test"};
  const received=emailJobs(order,"Received","buyer@example.test",settings);
  assert.strictEqual(received.length,2);
  for(const job of received) {
    assert.match(job.html,/AL-REHAN/);
    assert.match(job.html,/#103a30/);
    assert.match(job.html,/&lt;img onerror=alert\(1\)&gt; &amp; silk/);
    assert.doesNotMatch(job.html,/<img onerror/);
    assert.match(job.text,/PKR/);
  }
  const shipped=emailJobs({...order,status:"Shipped",courier:{name:"Leopards Courier",trackingNumber:"QA-001"}},"Shipped","buyer@example.test",settings)[0];
  assert.match(shipped.html,/QA-001/);
  assert.ok(shipped.html.includes(carrierTrackingUrl("Leopards")));
  assert.strictEqual(carrierTrackingUrl("Other"),null);
  const returned=emailJobs({...order,returnRequest:{type:"Refund",refundAmount:500}},"ReturnRefunded","buyer@example.test",settings)[0];
  assert.match(returned.html,/Refund recorded/);
  assert.match(returned.text,/500.00/);
});
test("return window uses recorded delivery and rejects invalid quantity input", () => {
  const {eligible, requestedLines, refundLimit}=require("../services/order-returns");
  const now=new Date("2026-12-31T12:00:00Z");
  const line={_id:"a".repeat(24),price:399.99,quantity:2};
  const order={status:"Delivered",items:[line],history:[{status:"Delivered",at:new Date(+now-86400000*7)}]};
  assert.ok(eligible(order,now));
  assert.ok(!eligible(order,new Date(+now+1)));
  assert.ok(!eligible({...order,status:"Shipped"},now));
  assert.ok(!eligible({...order,history:[]},now));
  assert.ok(!eligible({...order,returnRequest:{status:"Requested"}},now));
  assert.strictEqual(requestedLines(order,{[line._id]:3}),null);
  assert.strictEqual(requestedLines(order,{[line._id]:{ $gt:1 }}),null);
  const lines=requestedLines(order,{[line._id]:"2"});
  assert.strictEqual(refundLimit(order,lines),799.98);
});
test("analytics calendar uses Pakistan day boundaries and validates range", () => {
  const {rangeFor}=require("../services/sales-analytics");
  const now=new Date("2026-12-31T20:00:00Z");
  const range=rangeFor("7",now);
  assert.strictEqual(range.start.toISOString(),"2026-12-25T19:00:00.000Z");
  assert.strictEqual(range.end.toISOString(),"2027-01-01T19:00:00.000Z");
  assert.strictEqual(rangeFor("all",now).start,null);
  assert.strictEqual(rangeFor("bad",now).days,30);
});
