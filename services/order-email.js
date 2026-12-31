const { randomUUID } = require("node:crypto");
const OrderEmail = require("../model/order-email.model");

const emailAddress = value => typeof value === "string" && value.length <= 254 && /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(value);
const { brandEmail, money, storeUrl } = require("./email-template");
const { carrierTrackingUrl } = require("./courier-tracking");
const DAY = 86400000;

function mailSettings(env = process.env) {
  const sender = env.ORDER_EMAIL_FROM?.trim();
  if (!env.RESEND_API_KEY || !sender || /[\r\n]/.test(sender)) return null;
  return {
    key: env.RESEND_API_KEY, sender,
    admin: emailAddress(env.ADMIN_ORDER_EMAIL) ? env.ADMIN_ORDER_EMAIL : null,
  };
}

function emailJobs(order, event, customerEmail, settings) {
  if (!settings) return [];
  const id = order.readableOrderId;
  const reference = "Order #" + id;
  const state = event === "Received" ? "received" : event.toLowerCase();
  const returnEvent = event.startsWith("Return");
  const returnStatus = returnEvent ? event.slice(6) : null;
  const heading = returnEvent ? "Return " + returnStatus.toLowerCase() : ({
    Received:"Order received", Confirmed:"Order confirmed", Shipped:"Your parcel is on its way",
    Delivered:"Order delivered", Cancelled:"Order cancelled"
  })[event] || reference;
  const description = returnEvent
    ? "Your " + (order.returnRequest?.type || "return").toLowerCase() + " request for " + reference + " is now " + returnStatus.toLowerCase() + ". Sign in to review the details."
    : "Your Al-Rehan Garments " + reference + " has been " + state + "." +
      (event === "Received" && order.paymentMethod === "EasyPaisa" ? " Your payment receipt is awaiting verification." : "");
  const actions = [
    {label:"View your order",url:storeUrl + "/profile#orders"},
    {label:"Track order",url:storeUrl + "/track-order#" + encodeURIComponent(id)}
  ];
  const facts = [
    ["Order total", money(order.total)],
    ["Payment method", order.paymentMethod === "COD" ? "Cash on delivery" : "EasyPaisa"],
    ["Order status", order.status || event]
  ];
  if (order.courier?.trackingNumber && !returnEvent) {
    facts.push(["Courier",order.courier.name], ["Tracking number",order.courier.trackingNumber]);
    const url = carrierTrackingUrl(order.courier.name);
    if (url && event==="Shipped") actions.push({label:"Open carrier tracking",url});
  }
  if (returnEvent) {
    facts.push(["Return status",returnStatus]);
    if (returnStatus === "Refunded") facts.push(["Refund recorded", money(order.returnRequest.refundAmount)]);
  }
  const message = [description, ...facts.map(([label,value]) => label + ": " + value), ...actions.map(action => action.label + ": " + action.url)].join("\n\n");
  const jobs = [];
  if (emailAddress(customerEmail)) jobs.push({ orderId: order._id, event, audience: "customer",
    to: customerEmail, subject: "Al-Rehan Garments | " + reference + " " + (returnEvent ? "return " + returnStatus.toLowerCase() : state),
    text: message, html:brandEmail({heading,description,order,actions,facts,showItems:event==="Received"}) });
  if ((event === "Received" || event === "ReturnRequested") && settings.admin) {
    const adminHeading = returnEvent ? "New return request" : "New order";
    const adminDescription = reference + " requires review.";
    const adminActions = [{label:"Review in admin",url:storeUrl + "/admin/orders/" + order._id}];
    jobs.push({ orderId: order._id, event, audience: "admin",
      to: settings.admin, subject: adminHeading + " | " + reference,
      text: [adminDescription, ...facts.map(([label,value]) => label + ": " + value), ...adminActions.map(action => action.label + ": " + action.url)].join("\n\n"),
      html: brandEmail({heading:adminHeading,description:adminDescription,order,actions:adminActions,facts,showItems:event==="Received"}) });
  }
  return jobs;
}
async function enqueueOrderEmail(order, event, customerEmail, session, settings = mailSettings()) {
  const jobs = emailJobs(order, event, customerEmail, settings);
  if (jobs.length) await OrderEmail.insertMany(jobs, { session });
}

async function processEmail(settings, send = fetch, now = () => new Date()) {
  const started = now();
  const lease = randomUUID();
  const job = await OrderEmail.findOneAndUpdate({
    state: { $in: ["Queued", "Sending"] }, nextAttemptAt: { $lte: started },
  }, { $set: { state: "Sending", lease, nextAttemptAt: new Date(+started + 120000) }, $inc: { attempts: 1 } },
  { sort: { nextAttemptAt: 1 }, new: true });
  if (!job) return false;
  let accepted = false, retry = false;
  // Provider idempotency is time-limited. Avoid sending a duplicate after the retry window.
  if (+started - +job.createdAt < DAY - 3600000 && job.attempts <= 6) {
    try {
      const response = await send("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + settings.key, "Content-Type": "application/json",
          "Idempotency-Key": "al-rehan-order-" + job._id },
        body: JSON.stringify({ from: settings.sender, to: [job.to], subject: job.subject, text: job.text, ...(job.html ? { html: job.html } : {}) }),
        signal: AbortSignal.timeout(15000),
      });
      accepted = response.ok;
      retry = !accepted && (response.status === 429 || response.status === 409 || response.status >= 500);
    } catch { retry = true; }
  }
  const due = new Date(+now() + Math.min(3600000, 60000 * 2 ** (Math.min(job.attempts, 6) - 1)));
  const queued = retry && job.attempts < 6 && +due - +job.createdAt < DAY - 3600000;
  const update = accepted || !queued
    ? { state: accepted ? "Accepted" : "Failed", purgeAt: new Date(+now() + 30 * DAY) }
    : { state: "Queued", nextAttemptAt: due };
  await OrderEmail.updateOne({ _id: job._id, lease }, { $set: update, $unset: { lease: 1 } });
  return true;
}

function startEmailWorker(settings = mailSettings()) {
  if (!settings) return async () => {};
  let stopped = false, running = null;
  const tick = () => {
    if (stopped || running) return;
    running = (async () => {
      // Slow the drain to respect provider rate limits.
      await processEmail(settings);
    })().catch(error => console.error("Order email queue error", error.name))
      .finally(() => { running = null; });
  };
  const timer = setInterval(tick, 5000);
  timer.unref();
  tick();
  return async () => { stopped = true; clearInterval(timer); await running; };
}

module.exports = { mailSettings, emailJobs, enqueueOrderEmail, processEmail, startEmailWorker };



