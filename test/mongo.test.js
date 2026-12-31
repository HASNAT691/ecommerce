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
const User = require("../model/user.model");
const OrderEmail = require("../model/order-email.model");
const { updateFulfillment } = require("../services/order-fulfillment");
const { processEmail } = require("../services/order-email");

test("real MongoDB serializes stock, rolls back conflicts and deduplicates orders", async t => {
  const dbName = "qa_store_" + randomBytes(10).toString("hex");
  await mongoose.connect("mongodb://mongo:27017/" + dbName + "?replicaSet=store", { serverSelectionTimeoutMS: 8000 });
  t.after(async () => {
    try {
      if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
    } finally { await mongoose.disconnect(); }
  });
  await Promise.all([Product.init(), Order.init(), User.init(), OrderEmail.init()]);
  const Category = require("../model/category.model");
  const { ensureCatalogCategories } = require("../services/catalog");
  const stitched = await Category.create({categoryName:"Stitched",subcategories:["Shirts"]});
  const ready = await Category.create({categoryName:"Ready to Wear",subcategories:["Kurtis"]});
  const garment = await Product.create({title:"Legacy garment",description:"QA",price:100,inStock:1,category:ready._id,subcategories:["Kurtis"]});
  await ensureCatalogCategories();
  await ensureCatalogCategories();
  assert.equal(String((await Product.findById(garment._id)).category),String(stitched._id));
  assert.deepEqual((await Category.findById(stitched._id)).subcategories,["Shirts","Kurtis"]);
  assert.equal(await Category.countDocuments({categoryName:/ready.to.wear/i}),0);
  assert.equal(await Category.countDocuments({categoryName:"Footwear"}),1);
  assert.deepEqual((await Category.findOne({categoryName:"Footwear"})).subcategories,["Men","Women"]);
  const base = { description: "QA sample", price: 850, category: new mongoose.Types.ObjectId() };
  const first = await Product.create({ ...base, title: "First sample", inStock: 4 });
  const last = await Product.create({ ...base, title: "Last sample", inStock: 1 });
  const settings = { key: "test-key", sender: "store@example.test", admin: "staff@example.test" };
  const user = await User.create({ name: "QA", email: "buyer@example.test", password: "sample-password-hash" });
  const args = {
    userId: user._id, customerEmail: user.email, emailSettings: settings, shippingAddress: address, deliveryMethod: "Standard", paymentMethod: "COD",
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
  assert.equal(await OrderEmail.countDocuments(), 6);
  const adminId = new mongoose.Types.ObjectId();
  assert.equal((await updateFulfillment(paid._id, {status:"Confirmed"}, adminId, settings)).code, 400);
  assert.equal((await updateFulfillment(paid._id, {status:"Confirmed", paymentVerified:true}, adminId, settings)).newStatus, "Confirmed");
  assert.equal((await updateFulfillment(paid._id, {status:"Shipped", courier:"Sample Courier", trackingNumber:"QA-001"}, adminId, settings)).newStatus, "Shipped");
  assert.equal((await updateFulfillment(paid._id, {status:"Delivered"}, adminId, settings)).newStatus, "Delivered");
  assert.equal((await updateFulfillment(paid._id, {status:"Delivered"}, adminId, settings)).newStatus, "Delivered");
  assert.equal(await OrderEmail.countDocuments(), 9);
  const saved = await Order.findById(paid._id);
  assert.equal(saved.history.length, 4);
  assert.equal(saved.courier.trackingNumber,"QA-001");
  assert.ok(saved.paymentVerifiedAt);
  const calls = [];
  let clock = Date.now();
  const fake = async (url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(url,"https://api.resend.com/emails");
    assert.ok(payload.to[0].endsWith("@example.test"));
    calls.push({key: options.headers["Idempotency-Key"], payload});
    return {ok:calls.length!==1, status:calls.length===1 ? 429 : 200};
  };
  assert.equal(await processEmail(settings, fake, () => new Date(clock)),true);
  assert.equal(await OrderEmail.countDocuments({state:"Queued"}),9);
  clock += 2*60000;
  while (await processEmail(settings, fake, () => new Date(clock))) {}
  assert.equal(await OrderEmail.countDocuments({state:"Accepted"}),9);
  assert.equal(new Set(calls.map(call=>call.key)).size,9);
  assert.equal(calls.length,10);
  console.log("Fulfillment and durable order emails passed with an isolated provider stub");

  const {requestReturn,updateReturn}=require("../services/order-returns");
  const {salesAnalytics}=require("../services/sales-analytics");
  const line=saved.items[0];
  const request={type:"Refund",reason:"Returned the unused garment",condition:"yes",quantities:{[line._id]:1}};
  const requests=await Promise.all([requestReturn(paid._id,user._id,request,settings),requestReturn(paid._id,user._id,request,settings)]);
  assert.equal(requests.filter(x=>x.status==="Requested").length,1);
  assert.equal(requests.filter(x=>x.code===409).length,1);
  assert.equal(await OrderEmail.countDocuments({event:"ReturnRequested"}),2);
  assert.equal((await updateReturn(paid._id,{status:"Approved",expectedStatus:"Requested"},adminId,settings)).status,"Approved");
  assert.equal((await updateReturn(paid._id,{status:"Received",expectedStatus:"Approved"},adminId,settings)).status,"Received");
  const stockBefore=(await Product.findById(first._id)).inStock;
  const refund={status:"Refunded",expectedStatus:"Received",amount:"850",completed:"yes",restock:"yes",note:"QA-REFUND"};
  const refunds=await Promise.all([updateReturn(paid._id,refund,adminId,settings),updateReturn(paid._id,refund,adminId,settings)]);
  assert.equal(refunds.filter(x=>x.status==="Refunded").length,1);
  assert.equal(refunds.filter(x=>x.code===409).length,1);
  assert.equal((await Product.findById(first._id)).inStock,stockBefore+1);
  assert.equal(await OrderEmail.countDocuments({event:"ReturnRefunded"}),1);
  const stats=await salesAnalytics("all");
  assert.equal(stats.counts.Delivered,1);
  assert.equal(stats.counts.Pending,2);
  assert.equal(stats.grossPaid,paid.total);
  assert.equal(stats.refunds,850);
  assert.equal(stats.netRevenue,paid.total-850);
  assert.equal(stats.products[0].quantity,1);
  assert.equal(stats.activeReturns,0);
  console.log("Real MongoDB return concurrency, restock, email deduplication and revenue reconciliation passed");
});
