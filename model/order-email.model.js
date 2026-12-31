const mongoose = require("mongoose");

// Transactional email queue. Contains the minimum information required to send an order update.
const schema = new mongoose.Schema({
  orderId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  event: { type: String, required: true },
  audience: { type: String, enum: ["customer", "admin"], required: true },
  to: { type: String, required: true },
  subject: { type: String, required: true },
  text: { type: String, required: true },
  html: String,
  state: { type: String, enum: ["Queued", "Sending", "Accepted", "Failed"], default: "Queued" },
  attempts: { type: Number, default: 0 },
  nextAttemptAt: { type: Date, default: Date.now },
  lease: String,
  createdAt: { type: Date, default: Date.now },
  purgeAt: Date
});
schema.index({ orderId: 1, event: 1, audience: 1 }, { unique: true });
schema.index({ state: 1, nextAttemptAt: 1 });
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });
module.exports = mongoose.model("OrderEmail", schema);

