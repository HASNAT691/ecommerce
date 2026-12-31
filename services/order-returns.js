const mongoose = require("mongoose");
const Order = require("../model/order.model");
const Product = require("../model/products.models");
const User = require("../model/user.model");
const { enqueueOrderEmail, mailSettings } = require("./order-email");

const days = 7 * 86400000;
const returnStates = ["Requested", "Approved", "Received", "Refunded", "Rejected", "Exchanged"];
const transitions = { Requested:["Approved","Rejected"], Approved:["Received","Rejected"], Received:["Refunded","Exchanged","Rejected"] };
const clean = (value, max) => typeof value === "string" && value.trim().length <= max ? value.trim() : "";
const deliveryDate = order => (order.history || []).findLast(event => event.status === "Delivered")?.at;
const eligible = (order, now = new Date()) => {
  const delivered = deliveryDate(order);
  return order.status === "Delivered" && !order.returnRequest?.status && delivered &&
    +now >= +new Date(delivered) && +now - +new Date(delivered) <= days;
};
const cents = value => Math.round(Number(value) * 100);
const fail = (code, error) => ({code, error});
const paymentRecorded = order => order.paymentMethod === "COD" ? Boolean(order.paymentCollectedAt) : Boolean(order.paymentVerifiedAt);

function requestedLines(order, raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const result = [];
  for (const [key, value] of Object.entries(raw)) {
    if (!/^[a-f0-9]{24}$/i.test(key)) return null;
    const item = order.items.find(line => String(line._id) === key);
    if (!item || (typeof value !== "string" && typeof value !== "number") || !/^\d+$/.test(String(value))) return null;
    const quantity = Number(value);
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > item.quantity) return null;
    if (quantity > 0) {
      if (!Number.isFinite(item.price) || item.price < 0) return null;
      result.push({ itemId: item._id, quantity });
    }
  }
  return result.length ? result : null;
}
function refundLimit(order, lines = order.returnRequest?.lines || []) {
  return lines.reduce((sum, line) => {
    const item = order.items.find(i => String(i._id) === String(line.itemId));
    return sum + (item ? cents(item.price) * line.quantity : 0);
  }, 0) / 100;
}
async function requestReturn(id, userId, body, settings = mailSettings(), now = new Date()) {
  return mongoose.connection.transaction(async session => {
    const order = await Order.findOne({ _id:id, userId }).session(session);
    if (!order) return fail(404,"Order not found.");
    if (!eligible(order, now)) return fail(409,"This order is not eligible for a new online request. Contact support for assistance.");
    const type = body.type;
    const reason = clean(body.reason, 1000);
    const lines = requestedLines(order, body.quantities);
    if (!["Refund","Exchange"].includes(type) || reason.length < 10 || !lines || body.condition !== "yes")
      return fail(400,"Select items and quantities, describe the reason (10-1000 characters), and acknowledge the item condition.");
    order.returnRequest = { type, reason, lines, status:"Requested", requestedAt:now, history:[{status:"Requested",at:now}] };
    await order.save({session});
    if (settings) {
      const user = await User.findById(userId).select("email").session(session);
      await enqueueOrderEmail(order, "ReturnRequested", user?.email, session, settings);
    }
    return {status:"Requested"};
  });
}
async function updateReturn(id, body, adminId, settings = mailSettings()) {
  if (typeof body.status !== "string" || !returnStates.includes(body.status)) return fail(400,"Invalid return status.");
  try { return await mongoose.connection.transaction(async session => {
    const order = await Order.findById(id).session(session);
    if (!order || !order.returnRequest?.status) return fail(404,"Return not found.");
    const r = order.returnRequest;
    if (order.status !== "Delivered" || r.status !== body.expectedStatus || !(transitions[r.status] || []).includes(body.status))
      return fail(409,"The return changed or the requested action is not permitted. Reload the page.");
    const status = body.status;
    const at = new Date();
    const note = clean(body.note, 500);
    if (status === "Rejected" && note.length < 3) return fail(400,"Enter a reason for rejecting this request.");
    if (status === "Refunded" || status === "Exchanged") {
      if (status !== (r.type === "Refund" ? "Refunded" : "Exchanged")) return fail(400,"Complete the requested resolution type.");
      if (body.completed !== "yes" || !note) return fail(400,"Confirm the offline action and enter its reference or note.");
      if (status === "Refunded") {
        if (!paymentRecorded(order)) return fail(409,"No verified or collected payment is recorded. Reconcile payment with the store before refunding.");
        const amount = typeof body.amount === "string" && /^\d+(\.\d{1,2})?$/.test(body.amount) ? Number(body.amount) : NaN;
        if (!Number.isFinite(amount) || amount <= 0 || cents(amount) > cents(refundLimit(order)) || cents(amount) > cents(order.total))
          return fail(400,"Refund amount must be positive and no greater than the returned merchandise value.");
        r.refundAmount = cents(amount) / 100;
      }
      r.resolutionReference = note;
      r.resolvedAt = at;
      // Exchange replacements and transfers happen outside the application. Returned
      // items may be restocked only after inspection, and only once, within this transaction.
      if (body.restock === "yes") {
        for (const line of r.lines) {
          const item = order.items.find(i => String(i._id) === String(line.itemId));
          if (!item) throw new Error("Invalid return line");
          const result = await Product.updateOne({_id:item.productId}, {$inc:{inStock:line.quantity}}, {session});
          if (result?.matchedCount === 0) throw Object.assign(new Error("Missing product"), {returnConflict:true});
        }
        r.restockedAt = at;
      }
    }
    r.status = status;
    r.history.push({status, at, adminId, ...(status === "Rejected" ? {note} : {})});
    await order.save({session});
    if (settings) {
      const user = await User.findById(order.userId).select("email").session(session);
      await enqueueOrderEmail(order, "Return" + status, user?.email, session, settings);
    }
    return {status};
  }); } catch (err) {
    if (err.returnConflict) return fail(409,"A returned product no longer exists. Restore it in the catalog or leave restocking unchecked.");
    throw err;
  }
}
module.exports = { eligible, deliveryDate, requestedLines, refundLimit, paymentRecorded, requestReturn, updateReturn, returnStates, transitions };

