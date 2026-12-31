const { randomBytes, timingSafeEqual } = require("node:crypto");

// Synchronizer tokens live in the server-side session and rotate at sign-in.
function generateToken(req) {
  return req.session.csrfToken ||= randomBytes(32).toString("hex");
}

function verifyToken(req, res, next) {
  const expected = req.session.csrfToken;
  const supplied = req.get("x-csrf-token") || req.body?._csrf;
  if (typeof expected !== "string" || typeof supplied !== "string" ||
      !/^[a-f0-9]{64}$/.test(supplied) || expected.length !== supplied.length ||
      !timingSafeEqual(Buffer.from(expected), Buffer.from(supplied))) {
    return res.status(403).json({ error: "Session expired. Refresh the page and try again." });
  }
  next();
}

function csrfProtection(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    // Only rendered pages require a token. Static assets and readiness skip sessions.
    if (!req.path.startsWith("/api/")) res.locals.csrfToken = generateToken(req);
    return next();
  }
  res.locals.csrfToken = req.session.csrfToken;
  // Only the native product forms send tokens as fields rather than headers.
  // They verify the token immediately
  // after bounded parsing, before storage or any mutation.
  if (req.method === "POST" && req.is("multipart/form-data") &&
      /^\/admin\/products\/(?:create|edit\/[a-f\d]{24})\/?$/i.test(req.path)) return next();
  return verifyToken(req, res, next);
}

module.exports = { generateToken, verifyToken, csrfProtection };
