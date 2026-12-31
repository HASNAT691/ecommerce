const router = require("express").Router();
const rateLimit = require("express-rate-limit");
const Product = require("../model/products.models");
const { isAuthenticated } = require("../middlewares/auth");
const { parseImages } = require("../services/uploads");
const { addressFrom, validId } = require("../services/validation");
const { availableSize, makeCart, catalogItem, itemCount, shipping, placeOrder, CartConflict } = require("../services/checkout");

const checkoutLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 5, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => String(req.session.userId),
  message: { error: "Too many checkout requests. Please try again in 15 minutes." },
});

const cartMutationLimiter = rateLimit({
  windowMs: 60000, max: 60, standardHeaders: true, legacyHeaders: false,
  message: { error: "Too many cart updates. Please wait a minute." },
});

function saveCart(req, res, items) {
  const cart = makeCart(items);
  req.session.cart = cart;
  res.json({ success: true, cartCount: itemCount(items), cart: { items, total: cart.total } });
}

function changeCart(action) {
  return async (req, res, next) => {
    try {
      if (!validId(req.body.productId)) return res.status(400).json({ error: "Invalid product ID." });
      const productId = req.body.productId.toLowerCase();
      const items = req.session.cart?.items || [];
      const size = req.body.size ?? null;
      if (size !== null && (typeof size !== "string" || !size.trim() || size.length > 64)) {
        return res.status(400).json({ error: "Choose an available size." });
      }
      const index = items.findIndex(item => item.productId === productId && (item.size ?? null) === size);
      if (action !== "add" && index < 0) {
        return res.status(404).json({ error: "Product not found in cart." });
      }
      if (action === "remove") return saveCart(req, res, items.filter((_, i) => i !== index));
      const increment = req.body.quantity === undefined ? 1 : req.body.quantity;
      if (!Number.isSafeInteger(increment) || increment < 1) {
        return res.status(400).json({ error: "Use a positive whole quantity." });
      }
      const quantity = action === "add" ? (items[index]?.quantity || 0) + increment : req.body.quantity;
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        return res.status(400).json({ error: "Use a whole number of at least one." });
      }
      const product = await Product.findById(productId);
      if (!product) return res.status(404).json({ error: "Product unavailable." });
      if (!availableSize(product, size)) {
        return res.status(400).json({ error: "Choose a size on the product page.", chooseSize: true });
      }
      const reserved = itemCount(items.filter((row, i) => row.productId === productId && i !== index));
      if (quantity + reserved > product.inStock) {
        return res.status(409).json({ error: "Available stock: " + product.inStock });
      }
      const line = catalogItem(product, quantity, size);
      if (index >= 0) items[index] = line;
      else items.push(line);
      saveCart(req, res, items);
    } catch (err) { next(err); }
  };
}

router.post("/add-to-cart", cartMutationLimiter, changeCart("add"));
router.post("/remove-from-cart", cartMutationLimiter, changeCart("remove"));
router.post("/update-cart-quantity", cartMutationLimiter, changeCart("update"));

router.get("/api/check-auth-status", (req, res) => {
  res.json({ isAuthenticated: Boolean(req.session.userId) });
});

router.get(["/cart", "/checkout"], isAuthenticated, async (req, res, next) => {
  try {
    let cart = req.session.cart || makeCart([]);
    const checkout = req.path.toLowerCase().startsWith("/checkout");
    if (checkout && !cart.items.length) return res.redirect("/cart");
    let unavailable = false;
    if (cart.items.length) {
      const products = await Product.find({ _id: { $in: cart.items.map(item => item.productId) } });
      const current = new Map(products.map(product => [String(product._id), product]));
      const items = cart.items.map(item => {
        const product = current.get(item.productId);
        const line = product ? catalogItem(product, item.quantity, item.size) : { ...item };
        const units = itemCount(cart.items.filter(row => row.productId === item.productId));
        line.unavailable = !product || !availableSize(product, item.size) || product.inStock < units;
        unavailable ||= line.unavailable;
        return line;
      });
      if (!cart.checkoutKey || JSON.stringify(items) !== JSON.stringify(cart.items)) {
        cart = req.session.cart = makeCart(items);
      }
    }
    if (checkout && unavailable) return res.redirect("/cart");
    const user = req.user;
    res.render("pages/Main_Site_pages/" + (checkout ? "checkout" : "cart"), {
      cart, unavailable, user, defaultAddress: user.addresses.find(addr => addr.isDefault) || user.addresses[0],
      standardShippingFee: shipping(cart.items, "Standard"),
      expressShippingFee: shipping(cart.items, "Express"),
    });
  } catch (err) { next(err); }
});

router.post("/checkout", isAuthenticated, checkoutLimiter, parseImages("receipt"), async (req, res, next) => {
  try {
    const cart = req.session.cart;
    if (!cart?.items.length || !cart.checkoutKey || req.body.checkoutKey !== cart.checkoutKey) {
      return res.status(409).json({ error: "Your cart changed or the order was placed. Review your cart and orders." });
    }
    const { deliveryMethod, paymentMethod } = req.body;
    const shippingAddress = addressFrom(req.body);
    if (!shippingAddress || !shippingAddress.zipCode || !shippingAddress.state) {
      return res.status(400).json({ error: "Check the shipping address and phone number." });
    }
    if (!["Standard", "Express"].includes(deliveryMethod) || !["COD", "EasyPaisa"].includes(paymentMethod)) {
      return res.status(400).json({ error: "Choose a delivery and payment method." });
    }
    if ((paymentMethod === "EasyPaisa") !== Boolean(req.images.length)) {
      return res.status(400).json({ error: "Only EasyPaisa requires a payment screenshot." });
    }
    const order = await placeOrder({
      cart, userId: req.user._id, customerEmail: req.user.email, deliveryMethod, paymentMethod, shippingAddress, receipt: req.images[0],
    });
    delete req.session.cart;
    res.json({
      success: true, orderId: order._id, readableOrderId: order.readableOrderId,
      total: order.total, paymentMethod: order.paymentMethod,
    });
  } catch (err) {
    if (err instanceof CartConflict || err.code === 11000) {
      return res.status(409).json({ error: "Stock, price or order status changed. Review your cart and orders." });
    }
    next(err);
  }
});
module.exports = router;
