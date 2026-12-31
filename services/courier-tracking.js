const LEOPARDS_TRACKING_URL = "https://pk.leopardscourier.com/shipment_tracking_view";
// API access remains disabled until the merchant provides the official
// tracking endpoint, authentication contract and status definitions.
function isLeopards(name) { return typeof name === "string" && /^leopards(?:\s+courier(?:\s+services)?)?$/i.test(name.trim()); }
function carrierTrackingUrl(name) { return isLeopards(name) ? LEOPARDS_TRACKING_URL : null; }
module.exports = { isLeopards, carrierTrackingUrl };
