const mongoose = require("mongoose");
const Order = require("../model/order.model");
const User = require("../model/user.model");
const Product = require("../model/products.models");
const { enqueueOrderEmail, mailSettings } = require("./order-email");

const transitions = {
  Pending: ["Confirmed", "Cancelled"],
  Confirmed: ["Shipped", "Cancelled"],
  Shipped: ["Delivered"],
  Delivered: [],
  Cancelled: []
};
function paymentState(order) {
  if (order.status === "Cancelled") {
    return order.paymentMethod === "EasyPaisa" || order.paymentCollectedAt ? "Refund review required" : "Cancelled";
  }
  if (order.paymentMethod === "EasyPaisa")
    return order.paymentVerifiedAt ? "Verified" : (order.status === "Pending" ? "Awaiting verification" : "Legacy confirmation");
  return order.paymentCollectedAt ? "Collected" : (order.status === "Delivered" ? "Legacy delivery" : "Due on delivery");
}
const permitted = order => transitions[order.status] || [];
function courierFrom(body) {
  const name = typeof body.courier === "string" && body.courier.trim();
  const number = typeof body.trackingNumber === "string" && body.trackingNumber.trim();
  if (!name || name.length > 80 || /[\r\n\x00-\x1f]/.test(name) || !number ||
      number.length > 100 || !/^[A-Za-z0-9][A-Za-z0-9 ./_-]*$/.test(number)) return null;
  return { name, trackingNumber: number, shippedAt: new Date() };
}
async function updateFulfillment(id, body, adminId, settings = mailSettings()) {
  const status = body.status;
  if (typeof status !== "string" || !Object.hasOwn(transitions, status))
    return { code: 400, error: "Invalid order status." };
  try { return await mongoose.connection.transaction(async session => {
    const order = await Order.findById(id).session(session);
    if (!order) return { code: 404, error: "Order not found." };
    if (order.status === status) return { newStatus: status };
    if (body.expectedStatus && order.status !== body.expectedStatus)
      return { code: 409, error: "Another administrator updated this order. Reload and review the current status." };
    if (!permitted(order).includes(status))
      return { code: 409, error: "That status change is not allowed from " + order.status + "." };
    const at = new Date();
    if (status === "Confirmed" && order.paymentMethod === "EasyPaisa") {
      if (!order.paymentScreenshot || body.paymentVerified !== true)
        return { code: 400, error: "Check the receipt against the merchant account and confirm payment verification." };
      order.paymentVerifiedAt = at;
    }
    if (status === "Shipped") {
      const courier = courierFrom(body);
      if (!courier) return { code: 400, error: "Enter a courier name and valid tracking number." };
      order.courier = courier;
    }
    if (status === "Delivered" && order.paymentMethod === "COD") {
      if (body.paymentCollected !== true)
        return { code: 400, error: "Confirm that the COD payment was collected before completing the order." };
      order.paymentCollectedAt = at;
    }
    if (status === "Cancelled") {
      for (const line of order.items) {
        const result = await Product.updateOne({ _id: line.productId }, { $inc: { inStock: line.quantity } }, { session });
        if (result?.matchedCount === 0) throw Object.assign(new Error("Missing catalog product"), { status: 409, fulfillmentConflict: true });
      }
    }
    if (!order.history?.length) order.history = [{ status: order.status, at: order.orderDate }];
    order.history.push({ status, at, adminId });
    order.status = status;
    await order.save({ session });
    if (settings) {
      const owner = await User.findById(order.userId).select("email").session(session);
      await enqueueOrderEmail(order, status, owner?.email, session, settings);
    }
    return { newStatus: status };
  }); } catch (error) {
    if (error.fulfillmentConflict) return { code: 409, error: "A product was removed from the catalog. Restore the product before cancelling." };
    throw error;
  }
}
module.exports = { permitted, paymentState, courierFrom, updateFulfillment };
