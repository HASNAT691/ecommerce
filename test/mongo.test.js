// Run in the Compose QA profile. The connection target never comes from the app
// environment. Each invocation uses its own temporary database on the local replica.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const mongoose = require("mongoose");
const { randomBytes } = require("node:crypto");
const Product = require("../model/products.models");
const Order = require("../model/order.model");
const { placeOrder, makeCart, catalogItem, CartConflict } = require("../services/checkout");
const { address } = require("./fixtures");

test("real MongoDB serializes stock, rolls back conflicts and deduplicates orders", async t => {
  const dbName = "qa_store_" + randomBytes(10).toString("hex");
  await mongoose.connect("mongodb://mongo:27017/" + dbName + "?replicaSet=store", { serverSelectionTimeoutMS: 8000 });
  t.after(async () => {
    try {
      if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
    } finally { await mongoose.disconnect(); }
  });
  await Promise.all([Product.init(), Order.init()]);
  const base = { description: "QA sample", price: 850, category: new mongoose.Types.ObjectId() };
  const first = await Product.create({ ...base, title: "First sample", inStock: 4 });
  const last = await Product.create({ ...base, title: "Last sample", inStock: 1 });
  const args = {
    userId: new mongoose.Types.ObjectId(), shippingAddress: address, deliveryMethod: "Standard", paymentMethod: "COD",
  };
  const buyLast = () => placeOrder({ ...args, cart: makeCart([catalogItem(last, 1)]) });
  const concurrent = await Promise.allSettled([buyLast(), buyLast()]);
  assert.equal(concurrent.filter(r => r.status === "fulfilled").length, 1);
  assert.ok(concurrent.find(r => r.status === "rejected").reason instanceof CartConflict);
  assert.equal((await Product.findById(last._id)).inStock, 0);
  const partial = makeCart([catalogItem(first, 1), catalogItem(last, 1)]);
  await assert.rejects(placeOrder({ ...args, cart: partial }), CartConflict);
  assert.equal((await Product.findById(first._id)).inStock, 4);
  const cart = makeCart([catalogItem(first, 1)]);
  const duplicate = await Promise.allSettled([placeOrder({ ...args, cart }), placeOrder({ ...args, cart })]);
  assert.equal(duplicate.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(duplicate.find(r => r.status === "rejected").reason.code, 11000);
  assert.equal((await Product.findById(first._id)).inStock, 3);
  assert.equal(await Order.countDocuments(), 2);
  const receipt = { data: require("node:fs").readFileSync("public/images/favicon.png") };
  const paid = await placeOrder({ ...args, cart: makeCart([catalogItem(first, 1)]), paymentMethod: "EasyPaisa", receipt });
  assert.equal((await Order.findById(paid._id)).receiptData, undefined);
  const privateOrder = await Order.findById(paid._id).select("paymentScreenshot receiptData");
  assert.ok(privateOrder.receiptData.equals(receipt.data));
});
