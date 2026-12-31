const { randomBytes, randomUUID } = require("node:crypto");
const mongoose = require("mongoose");
const Product = require("../model/products.models");
const Order = require("../model/order.model");
const { enqueueOrderEmail, mailSettings } = require("./order-email");
const { validId } = require("./validation");

function itemCount(items) {
  return items.reduce((sum, item) => sum + item.quantity, 0);
}

function shipping(items, method) {
  const subtotal = items.reduce((sum, row) => sum + Math.round(row.price * 100) * row.quantity, 0);
  if (method === "Standard" && subtotal >= 500000) return 0;
  return (method === "Standard" ? 190 : 500) + Math.max(0, itemCount(items) - 1) * 50;
}

function makeCart(items) {
  const cents = items.reduce((sum, item) => sum + Math.round(item.price * 100) * item.quantity, 0);
  return { items, total: cents / 100, checkoutKey: randomUUID() };
}

function availableSize(product, size) {
  return product.sizes?.length ? product.sizes.includes(size) : size == null;
}

function catalogItem(product, quantity, size = null) {
  return {
    productId: String(product._id), title: product.title, price: product.price,
    quantity, size, picture: product.images || [],
  };
}

class CartConflict extends Error {}

// Use the session's reviewed cart, and reserve each line at the reviewed price.
// A thrown conflict aborts the entire transaction, including previous lines.
async function placeOrder({ userId, cart, deliveryMethod, paymentMethod, shippingAddress, receipt, customerEmail, emailSettings = mailSettings() }) {
  const readableOrderId = randomBytes(8).toString("hex").toUpperCase();
  return mongoose.connection.transaction(async session => {
    const items = [];
    for (const line of cart.items) {
      const { productId, quantity, price } = line;
      if (!validId(productId) || !Number.isSafeInteger(quantity) || quantity < 1 ||
          !Number.isFinite(price) || price < 0) throw new CartConflict();
      const product = await Product.findOneAndUpdate(
        { _id: productId, price, inStock: { $gte: quantity } },
        { $inc: { inStock: -quantity } },
        { session, new: true }
      );
      if (!product || !availableSize(product, line.size)) throw new CartConflict();
      const item = catalogItem(product, quantity, line.size);
      item.picture = (Array.isArray(item.picture) ? item.picture[0] : item.picture) || "";
      items.push(item);
    }
    const subtotal = makeCart(items).total;
    const shippingCharge = shipping(items, deliveryMethod);
    if (Math.abs(cart.total - subtotal) > 0.001) throw new CartConflict();
    const order = new Order({
      userId, readableOrderId, checkoutKey: cart.checkoutKey, items, subtotal, shippingCharge,
      total: (Math.round(subtotal * 100) + shippingCharge * 100) / 100,
      deliveryMethod, paymentMethod, shippingAddress, status: "Pending",
      paymentScreenshot: receipt ? "private" : null,
      receiptData: receipt?.data,
      history: [{ status: "Pending" }],
    });
    await order.save({ session });
    await enqueueOrderEmail(order, "Received", customerEmail, session, emailSettings);
    return order;
  });
}

module.exports = { availableSize, itemCount, shipping, makeCart, catalogItem, placeOrder, CartConflict };
