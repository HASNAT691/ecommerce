const User = require("../model/user.model");
const Admin = require("../model/login.model");

async function isAuthenticated(req, res, next) {
  try {
    if (req.session.userId) {
      req.user = await User.findById(req.session.userId).select("-password");
      if (req.user) return next();
      delete req.session.userId;
      delete req.session.cart;
    }
    const message = "Please sign in to continue.";
    if (req.method !== "GET" || req.xhr || req.path.startsWith("/api/") || req.get("Accept")?.includes("json")) {
      return res.status(401).json({ success: false, error: message, message });
    }
    req.session.returnTo = req.path;
    res.redirect("/user/login");
  } catch (err) { next(err); }
}

async function isAdminAuthenticated(req, res, next) {
  try {
    if (req.session.adminId && await Admin.exists({ _id: req.session.adminId })) return next();
    delete req.session.adminId;
    if (req.method !== "GET" || req.path.startsWith("/admin/api/")) {
      return res.status(401).json({ error: "Please sign in as an administrator." });
    }
    res.redirect("/admin/login");
  } catch (err) { next(err); }
}

function signIn(req, res, next, id, admin = false) {
  const { cart, returnTo } = req.session;
  const destination = ["/cart", "/checkout", "/profile", "/wishlist"].includes(returnTo) ? returnTo : "/";
  req.session.regenerate(err => {
    if (err) return next(err);
    if (admin) req.session.adminId = String(id);
    else {
      req.session.userId = String(id);
      if (cart) req.session.cart = cart;
    }
    req.session.save(error => {
      if (error) return next(error);
      res.redirect(admin ? "/admin/dashboard" : destination);
    });
  });
}

module.exports = { isAuthenticated, isAdminAuthenticated, signIn };
