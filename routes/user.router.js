const express = require("express");
const router = express.Router();
const bcrypt = require("bcryptjs"); // Added bcrypt for password hashing/comparison
const rateLimit = require("express-rate-limit");
const { validateStringFields } = require("../middlewares/validation.middleware");
const User = require("../model/user.model"); // Adjust path as per your project structure
const { paymentState } = require("../services/order-fulfillment");
const { carrierTrackingUrl } = require("../services/courier-tracking");
const Order = require("../model/order.model"); // Adjust path

// Limit auth requests to prevent brute-force
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // Limit each IP to 20 attempts
  message: "Too many login or registration attempts, please try again after 15 minutes.",
  standardHeaders: true,
  legacyHeaders: false,
});

const { isAuthenticated, signIn } = require("../middlewares/auth");
const { imageUrl } = require("../middlewares/security");
const { addressFrom, validId, passwordAllowed } = require("../services/validation");

// Login page render
router.get("/user/login", (req, res) => {
  res.render("pages/Main_Site_pages/user-login", {
    layout: "layout", // Assuming your login page doesn't use the main layout
    error: null,
  });
});

// Login post handler
router.post("/user/login", authLimiter, validateStringFields(["email", "password"]), async (req, res, next) => {
  try {
    const { password } = req.body;
    const user = await User.findOne({ email: req.body.email.trim().toLowerCase() });

    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.render("pages/Main_Site_pages/user-login", {
        layout: "layout",
        error: "Invalid email or password",
      });
    }

    signIn(req, res, next, user._id);
  } catch (error) {
    console.error("Login error:", error.name);
    res.render("pages/Main_Site_pages/user-login", {
      layout: "layout",
      error: "An error occurred during login",
    });
  }
});

// Registration page route
router.get("/user/register", (req, res) => {
  res.render("pages/Main_Site_pages/user-register", {
    layout: "layout", // Assuming your registration page doesn't use the main layout
    error: null,
  });
});

// Registration post handler
router.post("/user/register", authLimiter, validateStringFields(["email", "password", "name"]), async (req, res, next) => {
  try {
    const { password, name } = req.body;
    const email = req.body.email.trim().toLowerCase();
    if (!passwordAllowed(password) || name.length > 100 || email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).render("pages/Main_Site_pages/user-register", {
        error: "Use a valid email, a name up to 100 characters and a password of at least 8 characters (maximum 72 bytes).",
      });
    }

    // Check if user already exists
    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.render("pages/Main_Site_pages/user-register", {
        layout: "layout",
        error: "Email already registered",
      });
    }

    // Create new user
    const hashedPassword = await bcrypt.hash(password, 10);
    const user = new User({
      email,
      password: hashedPassword,
      name,
    });

    await user.save();

    signIn(req, res, next, user._id);
  } catch (error) {
    console.error("Registration error:", error.name);
    res.render("pages/Main_Site_pages/user-register", {
      layout: "layout",
      error: "Error during registration. Please try again.",
    });
  }
});

router.post(["/logout", "/user/logout", "/admin/logout"], (req, res, next) => {
  req.session.destroy(err => {
    if (err) return next(err);
    res.clearCookie("connect.sid");
    if (req.accepts(["json", "html"]) === "html") return res.redirect(303, "/");
    res.json({ message: "Logged out successfully." });
  });
});

// --- User Profile & API Routes ---

// GET /profile - Renders the user profile page
router.get("/profile", isAuthenticated, async (req, res) => {
  try {
    const user = req.user;
    const orders = await Order.find({ userId: user._id.toString() }).sort({
      orderDate: -1,
    });

    res.render("pages/Main_Site_pages/profile", {
      user: user.toObject(), // Pass user object (toObject() for plain JS object)
      orders: orders.map((order) => order.toObject()), // Pass orders as plain JS objects
      showLoginModal: false, // User is logged in, no need to show modal
    });
  } catch (error) {
    console.error("Error fetching user profile:", error.name);
    res.status(500).send("Server Error");
  }
});

// API: PUT /api/profile/update - Update user's personal details
router.put("/api/profile/update", isAuthenticated, async (req, res) => {
  try {
    const { name, phone } = req.body;
    const user = req.user;
    if (typeof name !== "string" || !name.trim() || name.length > 100 ||
        typeof phone !== "string" || phone.length > 25) {
      return res.status(400).json({ error: "Check your name and phone number." });
    }

    user.name = name;
    user.phone = phone;
    await user.save();

    res.status(200).json({ message: "Profile updated successfully!" });
  } catch (error) {
    console.error("Error updating profile:", error.name);
    res.status(500).json({ error: "Failed to update profile." });
  }
});

// API: POST /api/addresses/add - Add a new address
router.post("/api/addresses/add", isAuthenticated, async (req, res) => {
  try {
    const newAddress = addressFrom(req.body);
    if (!newAddress) return res.status(400).json({ error: "Check the address and phone number." });
    const user = req.user;
    newAddress.isDefault = !user.addresses.length || req.body.isDefault === true;

    // Handle default address logic: if new address is default, set all others to non-default
    if (newAddress.isDefault) {
      user.addresses.forEach((addr) => {
        addr.isDefault = false;
      });
    }

    user.addresses.push(newAddress);
    await user.save();

    res.status(201).json({
      message: "Address added successfully!",
      address: user.addresses[user.addresses.length - 1],
    });
  } catch (error) {
    console.error("Error adding address:", error.name);
    res.status(500).json({ error: "Failed to add address." });
  }
});

// API: PUT /api/addresses/:id - Edit an existing address
router.put("/api/addresses/:id", isAuthenticated, async (req, res) => {
  try {
    const addressId = req.params.id;
    const updatedAddressData = addressFrom(req.body);
    if (!updatedAddressData) return res.status(400).json({ error: "Check the address and phone number." });
    const user = req.user;
    updatedAddressData.isDefault = req.body.isDefault === true;

    const addressIndex = user.addresses.findIndex(
      (addr) => addr._id.toString() === addressId
    );

    if (addressIndex === -1) {
      return res.status(404).json({ error: "Address not found." });
    }

    // Handle default address logic: if this address is set default, clear others
    if (updatedAddressData.isDefault) {
      user.addresses.forEach((addr) => {
        if (addr._id.toString() !== addressId) {
          addr.isDefault = false;
        }
      });
    }

    // Update the specific address
    // Use .toObject() to ensure it's a plain JS object before spreading,
    // preserving the existing _id of the subdocument
    user.addresses[addressIndex] = {
      ...user.addresses[addressIndex].toObject(),
      ...updatedAddressData,
    };
    if (!user.addresses.some(addr => addr.isDefault)) user.addresses[0].isDefault = true;
    await user.save();
    res.status(200).json({ message: "Address updated successfully!" });
  } catch (error) {
    console.error("Error updating address:", error.name);
    res.status(500).json({ error: "Failed to update address." });
  }
});

// API: PUT /api/addresses/:id/set-default - Set an address as default
router.put(
  "/api/addresses/:id/set-default",
  isAuthenticated,
  async (req, res) => {
    try {
      const addressIdToSetDefault = req.params.id;
      const user = req.user;

      let addressFound = false;
      user.addresses.forEach((addr) => {
        if (addr._id.toString() === addressIdToSetDefault) {
          addr.isDefault = true;
          addressFound = true;
        } else {
          addr.isDefault = false; // Unset default for others
        }
      });

      if (!addressFound) {
        return res.status(404).json({ error: "Address not found." });
      }

      await user.save();
      res.status(200).json({ message: "Default address set successfully!" });
    } catch (error) {
      console.error("Error setting default address:", error.name);
      res.status(500).json({ error: "Failed to set default address." });
    }
  }
);

// API: DELETE /api/addresses/:id - Delete an address
router.delete("/api/addresses/:id", isAuthenticated, async (req, res) => {
  try {
    const addressId = req.params.id;
    const user = req.user;

    const initialLength = user.addresses.length;
    user.addresses = user.addresses.filter(
      (addr) => addr._id.toString() !== addressId
    );

    if (user.addresses.length === initialLength) {
      return res.status(404).json({ error: "Address not found." });
    }

    // If the deleted address was the only default, and there are other addresses,
    // set the first remaining one as default to maintain consistency.
    if (
      initialLength > user.addresses.length &&
      !user.addresses.some((addr) => addr.isDefault) &&
      user.addresses.length > 0
    ) {
      user.addresses[0].isDefault = true;
    }

    await user.save();
    res.status(200).json({ message: "Address deleted successfully!" });
  } catch (error) {
    console.error("Error deleting address:", error.name);
    res.status(500).json({ error: "Failed to delete address." });
  }
});

// API: GET /api/orders/:id - Get single order details for modal
router.get("/api/orders/:id", isAuthenticated, async (req, res) => {
  try {
    const id = req.params.id;
    const order = validId(id) && await Order.findOne({ _id: id, userId: req.user._id })
      .select("-paymentScreenshot -userId").lean();
    if (!order) return res.status(404).json({ error: "Order not found." });
    const { readableOrderId, status, items, total, subtotal, shippingCharge, orderDate, shippingAddress } = order;
    res.json({ order: {
      readableOrderId, status, total, subtotal, shippingCharge, orderDate, shippingAddress,
      paymentMethod: order.paymentMethod, paymentState: paymentState(order),
      courier: order.courier?.trackingNumber ? { name: order.courier.name, trackingNumber: order.courier.trackingNumber, ...(carrierTrackingUrl(order.courier.name) ? {trackingUrl:carrierTrackingUrl(order.courier.name)} : {}) } : null,
      items: items.map(({ title, price, quantity, picture, size }) => ({
        title, price, quantity, size, picture: imageUrl(picture),
      })),
    } });
  } catch (error) {
    console.error("Error fetching order details:", error.name);
    res.status(500).json({ error: "Failed to fetch order details." });
  }
});


router.get("/orders/:id/invoice", isAuthenticated, async (req, res, next) => {
  try {
    const order = validId(req.params.id) && await Order.findOne({ _id: req.params.id, userId: req.user._id }).lean();
    if (!order) return res.sendStatus(404);
    res.render("pages/Main_Site_pages/invoice", { layout: false, order, paymentState: paymentState(order), backUrl: "/profile#orders" });
  } catch (err) { next(err); }
});

// --- Public Static Policy & About Pages ---

router.get("/about-us", (req, res) => {
  res.render("pages/Main_Site_pages/about-us", { layout: "layout.ejs" });
});

router.get("/privacy-policy", (req, res) => {
  res.render("pages/Main_Site_pages/legal", { legalType: "privacy", layout: "layout.ejs" });
});

router.get("/terms-conditions", (req, res) => {
  res.render("pages/Main_Site_pages/legal", { legalType: "terms", layout: "layout.ejs" });
});

router.get("/shipping-policy", (req, res) => {
  res.render("pages/Main_Site_pages/legal", { legalType: "shipping", layout: "layout.ejs" });
});

router.get("/return-policy", (req, res) => {
  res.render("pages/Main_Site_pages/legal", { legalType: "returns", layout: "layout.ejs" });
});

module.exports = router;


