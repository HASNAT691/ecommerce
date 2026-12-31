// Browser forms and fetch requests must come from this exact origin, including the port.
function requireSameOrigin(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const source = req.get("Origin") || req.get("Referer");
  const site = req.get("Sec-Fetch-Site");
  try {
    const expected = new URL(req.protocol + "://" + req.get("Host")).origin;
    if ((!site || site === "same-origin") &&
        (source ? new URL(source).origin === expected : site === "same-origin")) {
      return next();
    }
  } catch {
    // Malformed or opaque origin.
  }
  res.status(403).json({ error: "Please reload the store and submit this request again." });
}

function imageUrl(picture) {
  const file = Array.isArray(picture) ? picture[0] : picture;
  if (typeof file === "string") {
    if (/^https:\/\/res\.cloudinary\.com\//i.test(file)) return file;
    const name = file.replace(/^\/?(?:uploads\/)?/, "");
    if (/^[^/\\:\0]+\.(?:png|webp|jpe?g)$/i.test(name)) return "/uploads/" + encodeURIComponent(name);
  }
  return "/images/no-product.svg";
}
module.exports = { requireSameOrigin, imageUrl };
