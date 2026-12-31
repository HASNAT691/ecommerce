// Isolated fixtures for tests only. Never connect this process to a database.
const { randomUUID } = require("node:crypto");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const { createApp, configuration } = require("../server");
const Product = require("../model/products.models");
const User = require("../model/user.model");
const Order = require("../model/order.model");
const OrderEmail = require("../model/order-email.model");
const Admin = require("../model/login.model");
const Category = require("../model/category.model");
const Wishlist = require("../model/wishlist.model");

const address = {
  name: "Test customer", phone: "03000000000", addressLine1: "Sample Road",
  city: "Lahore", zipCode: "54000", state: "Punjab", country: "Pakistan",
};

function query(result) {
  return {
    select() { return this; }, option() { return this; }, sort() { return this; }, session() { return this; },
    populate() { return this; }, limit() { return this; }, skip() { return this; },
    lean() {
      const plain = doc => doc?.toObject ? doc.toObject() : doc;
      return Array.isArray(result) ? result.map(plain) : plain(result);
    },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
  };
}

function fixtures(mock) {
  if (mongoose.connection.readyState !== 0) throw new Error("Use an isolated test process.");
  const password = randomUUID();
  const user = new User({ email: "sample@example.test", password: bcrypt.hashSync(password, 4),
    name: "Sample Customer", addresses: [{ ...address, name: "Home & family", isDefault: true }] });
  const admin = new Admin({ username: "test-admin", password: user.password });
  const category = new Category({ categoryName: "Stitched", subcategories: ["Co-ord", "Women's"] });
  const product = new Product({ title: "Lawn & cotton", description: "Printed suit", price: 1200,
    inStock: 8, images: [], category: category._id });
  const orders = [];
  let wishlist;
  const same = (id, doc) => String(id) === String(doc._id);
  mock.method(User, "aggregate", ([first]) => query(first.$lookup
    ? [{ ...user.toObject(), password: undefined, orderCount: orders.length, createdAt: new Date() }] : []));
  mock.method(User, "countDocuments", () => 1);
  mock.method(User, "findOne", ({ email }) => email === user.email ? user : null);
  mock.method(User, "findById", id => query(same(id, user) ? user : null));
  mock.method(User.prototype, "save", async function () { await this.validate(); return this; });
  mock.method(Admin, "findOne", ({ username }) => username === admin.username ? admin : null);
  mock.method(Admin, "exists", ({ _id }) => same(_id, admin));
  mock.method(Category, "find", (filter = {}) => query(!filter.categoryName || filter.categoryName.test(category.categoryName) ? [category] : []));
  mock.method(Category, "findById", id => query(same(id, category) ? category : null));
  mock.method(Category, "findOne", ({ categoryName }) => categoryName.test(category.categoryName) ? category : null);
  mock.method(Product, "findById", id => query(same(id, product) ? product : null));
  mock.method(Product, "find", (filter = {}) => {
    const matches = (!filter.$or || filter.$or.some(condition =>
      Object.entries(condition).some(([key, pattern]) => pattern.$in ? pattern.$in.some(id => same(id, category)) : pattern.test(product[key])))) &&
      (!filter.category || same(filter.category, category)) && !filter._id?.$ne;
    return query(matches ? [product] : []);
  });
  mock.method(Product, "exists", ({ images }) => product.images.some(file => images.$in.includes(file)));
  mock.method(Product, "countDocuments", () => 1);
  mock.method(Product, "findOneAndUpdate", (filter, update, options) => {
    if (!options.session || !same(filter._id, product) || filter.price !== product.price ||
        product.inStock < filter.inStock.$gte) return null;
    product.inStock += update.$inc.inStock;
    return product;
  });
  mock.method(Product, "updateOne", (filter, update) => { product.inStock += update.$inc.inStock; });
  mock.method(Wishlist, "findOne", () => wishlist);
  mock.method(Wishlist.prototype, "save", async function () { await this.validate(); wishlist = this; });
  const matchesOrder = (order, filter = {}) => Object.entries(filter).every(([key, value]) => {
    const at = path => path.split(".").reduce((obj, part) => obj?.[part], order);
    if (key === "$or") return value.some(condition => matchesOrder(order, condition));
    if (value instanceof RegExp) return value.test(String(at(key) || ""));
    if (value?.$in) return value.$in.some(v=>String(at(key))===String(v));
    return String(at(key)) === String(value);
  });
  mock.method(OrderEmail, "find", () => query([]));
  mock.method(Order, "find", (filter) => query(orders.filter(order => matchesOrder(order, filter)).slice().reverse()));
  mock.method(Order, "findById", id => query(orders.find(order => same(id, order))));
  mock.method(Order, "findOne", filter => query(orders.find(order => matchesOrder(order, filter))));
  mock.method(Order, "countDocuments", filter => orders.filter(order => matchesOrder(order,filter)).length);
  mock.method(Order, "aggregate", pipeline => {
    if(!pipeline.some(stage=>stage.$facet)) return [];
    const match=pipeline[0].$match.orderDate;
    const selected=orders.filter(o=>o.orderDate<match.$lt && (!match.$gte||o.orderDate>=match.$gte));
    const delivered=selected.filter(o=>o.status==="Delivered");
    const paid=delivered.filter(o=>o.paymentCollectedAt||o.paymentVerifiedAt).reduce((sum,o)=>sum+o.total,0);
    const refunds=selected.filter(o=>o.returnRequest?.status==="Refunded").reduce((sum,o)=>sum+o.returnRequest.refundAmount,0);
    const totals={orders:selected.length,orderValue:selected.filter(o=>o.status!=="Cancelled").reduce((sum,o)=>sum+o.total,0),grossDelivered:delivered.reduce((sum,o)=>sum+o.total,0),paid,refunds,activeReturns:selected.filter(o=>["Requested","Approved","Received"].includes(o.returnRequest?.status)).length};
    const statuses=["Pending","Confirmed","Shipped","Delivered","Cancelled"].map(s=>({_id:s,count:selected.filter(o=>o.status===s).length}));
    const format=pipeline.find(s=>s.$facet).$facet.trend[0].$group._id.$dateToString.format;
    const day=new Date(Date.now()+5*3600000).toISOString().slice(0,format==="%Y-%m"?7:10);
    const trend=[{_id:day,paid,refunds,orders:selected.length}];
    const products=delivered.length?[{_id:product._id,title:product.title,quantity:delivered.reduce((sum,o)=>sum+o.items.reduce((n,i)=>n+i.quantity,0),0),revenue:delivered.reduce((sum,o)=>sum+o.subtotal,0)}]:[];
    return Object.assign([{totals:[totals],statuses,trend,products}],{option(){return this;}});
  });
  mock.method(Order.prototype, "save", async function (options) {
    if (!options.session) throw new Error("Order saved outside transaction.");
    await this.validate();
    if (!orders.includes(this)) orders.push(this);
    return this;
  });
  mock.method(mongoose.connection, "transaction", async callback => {
    const stock = product.inStock;
    try { return await callback({}); }
    catch (error) { product.inStock = stock; throw error; }
  });
  const app = createApp(configuration({}));
  return { app, user, admin, password, product, category, orders };
}
module.exports = { fixtures, address };



