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
