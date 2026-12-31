const mongoose = require("mongoose");
const express = require("express");
const router = express.Router();
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const { validateStringFields } = require("../../middlewares/validation.middleware");
const { isAdminAuthenticated, signIn } = require("../../middlewares/auth");
const { parseImages, saveProductImage, sendReceipt } = require("../../services/uploads");
const { updateFulfillment, paymentState, permitted } = require("../../services/order-fulfillment");
const OrderEmail = require("../../model/order-email.model");
const { mailSettings } = require("../../services/order-email");
const { literalSearch, validId, passwordAllowed } = require("../../services/validation");

const Admin = require("../../model/login.model");
const Product = require("../../model/products.models"); // Assuming your model file is products.model.js
const Category = require("../../model/category.model");
const Order = require("../../model/order.model"); // Ensure Order model is imported
const User = require("../../model/user.model"); // Ensure User model is imported

router.param("id", (req, res, next, id) => {
  if (!validId(id)) return res.status(404).send("Record not found.");
  next();
});

// --- ADMIN ROUTES ---

// Dashboard
router.get("/admin/dashboard", isAdminAuthenticated, async (req, res) => {
  try {
    const productCount = await Product.countDocuments();

    // Pagination parameters for recent orders on dashboard
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = 5; // Items per page
    const skip = (page - 1) * limit;

    // Fetch complete order data
    const orders = await Order.find()
      .sort({ orderDate: -1 }) // Sort by newest first
      .skip(skip)
      .limit(limit)
      .lean(); // .lean() for plain JS objects, faster if not modifying Mongoose docs

    const totalOrders = await Order.countDocuments();
    const totalPages = Math.ceil(totalOrders / limit);

    // Enhanced order sanitization for dashboard display
    const sanitizedOrders = orders.map((order) => {
      return {
        _id: order._id,
        readableOrderId: order.readableOrderId,
        total: order.total || 0, // Use stored total from Order model
        subtotal: order.subtotal || 0, // Use stored subtotal from Order model
        shippingCharge: order.shippingCharge || 0, // Use stored shippingCharge
        orderDate: order.orderDate || new Date(),
        status: order.status, // Use stored status
        shippingAddress: {
          name: order.shippingAddress?.name || "Customer",
          addressLine1: order.shippingAddress?.addressLine1 || "N/A", // Added for consistency
          city: order.shippingAddress?.city || "N/A",
          phone: order.shippingAddress?.phone || "N/A",
        },
        paymentMethod: order.paymentMethod,
        paymentScreenshot: order.paymentScreenshot,
        deliveryMethod: order.deliveryMethod,
        items: (order.items || []).map((item) => ({
          productId: item.productId || "",
          title: item.title || "Product",
          price: Number(item.price) || 0,
          quantity: Number(item.quantity) || 1,
        })),
      };
    });

    const [sales] = await Order.aggregate([
      { $match: { status: { $ne: "Cancelled" } } },
      { $group: { _id: null, total: { $sum: "$total" } } },
    ]);
    const totalRevenue = sales?.total || 0;

    const completedOrdersCount = await Order.countDocuments({ status: "Delivered" }); // Use "Delivered" as final state
    const completedPercentage =
      totalOrders > 0 ? Math.round((completedOrdersCount / totalOrders) * 100) : 0;

    res.render("pages/Admin_Pages/dashboard", {
      layout: "admin-layout.ejs",
      productCount,
      orders: sanitizedOrders,
      pagination: {
        page,
        limit,
        totalOrders,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      },
      stats: {
        totalRevenue,
        totalOrders,
        completedPercentage,
        totalCustomers: await User.countDocuments(),
      },
    });
  } catch (error) {
    console.error("Dashboard Error:", error.name);
    res.status(500).send("Error loading dashboard");
  }
});

// Analytics page render
router.get("/admin/analytics", isAdminAuthenticated, (req, res) => {
  res.render("pages/Admin_Pages/analytics", { layout: "admin-layout.ejs" });
});

// Analytics API for dynamic Chart.js stats
router.get("/admin/api/analytics", isAdminAuthenticated, async (req, res) => {
  try {
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setDate(1);
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5);
    sixMonthsAgo.setHours(0, 0, 0, 0);

    // 1. Sales Performance (Last 6 months)
    const salesData = await Order.aggregate([
      { $match: { orderDate: { $gte: sixMonthsAgo }, status: { $ne: 'Cancelled' } } },
      {
        $group: {
          _id: { year: { $year: '$orderDate' }, month: { $month: '$orderDate' } },
          revenue: { $sum: '$total' },
          count: { $sum: 1 }
        }
      },
      { $sort: { '_id.year': 1, '_id.month': 1 } }
    ]);

    // 2. User Growth (Last 6 months)
    const userData = await User.aggregate([
      { $match: { createdAt: { $gte: sixMonthsAgo } } },
      {
        $group: {
          _id: { year: { $year: '$createdAt' }, month: { $month: '$createdAt' } },
          count: { $sum: 1 }
        }
      },
      { $sort: { '_id.year': 1, '_id.month': 1 } }
    ]);

    // 3. Product Categories Performance
    const categoryData = await Order.aggregate([
      { $match: { status: { $ne: 'Cancelled' } } },
      { $unwind: '$items' },
      {
        $lookup: {
          from: 'products',
          localField: 'items.productId',
          foreignField: '_id',
          as: 'productDetails'
        }
      },
      { $unwind: '$productDetails' },
      {
        $lookup: {
          from: 'categories',
          localField: 'productDetails.category',
          foreignField: '_id',
          as: 'categoryDetails'
        }
      },
      { $unwind: '$categoryDetails' },
      {
        $group: {
          _id: '$categoryDetails.categoryName',
          productCount: { $addToSet: '$items.productId' },
          revenue: { $sum: { $multiply: ['$items.price', '$items.quantity'] } },
          quantitySold: { $sum: '$items.quantity' }
        }
      }
    ]);

    // 4. Sales Data List (recent items sold)
    const recentSales = await Order.find({ status: { $ne: 'Cancelled' } })
      .sort({ orderDate: -1 })
      .limit(10)
      .lean();

    const salesList = [];
    recentSales.forEach(order => {
      order.items.forEach(item => {
        salesList.push({
          title: item.title,
          quantity: item.quantity,
          revenue: item.price * item.quantity,
          region: order.shippingAddress.city || "Pakistan"
        });
      });
    });

    // 5. Build dynamic monthly labels and sync records
    const labels = [];
    const salesValues = [];
    const userValues = [];

    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setDate(1);
      d.setMonth(d.getMonth() - i);
      const label = d.toLocaleString('en-US', { month: 'short' });
      labels.push(label);

      const matchYear = d.getFullYear();
      const matchMonth = d.getMonth() + 1;

      const saleMatch = salesData.find(s => s._id.year === matchYear && s._id.month === matchMonth);
      salesValues.push(saleMatch ? saleMatch.revenue : 0);

      const userMatch = userData.find(u => u._id.year === matchYear && u._id.month === matchMonth);
      userValues.push(userMatch ? userMatch.count : 0);
    }

    // 6. Format Category List
    const allCategories = await Category.find().lean();
    const categoriesList = allCategories.map(cat => {
      const match = categoryData.find(c => c._id === cat.categoryName);
      return {
        name: cat.categoryName,
        productCount: match ? match.productCount.length : 0,
        revenue: match ? match.revenue : 0
      };
    });

    res.json({
      success: true,
      labels,
      salesValues,
      userValues,
      categoriesList,
      salesList
    });

  } catch (error) {
    console.error("API Analytics Error:", error.name);
    res.status(500).json({ error: "Failed to gather analytics data" });
  }
});

// --- ADMIN PRODUCTS MANAGEMENT ---

/* GET all products with sort / filter / search */
router.get("/admin/products", isAdminAuthenticated, async (req, res, next) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = 10;
    const skip = (page - 1) * limit;

    const sortDir = req.query.sort === "desc" ? -1 : 1;
    const categoryId = req.query.category;
    const searchStr = req.query.search;
    if ((categoryId && !validId(categoryId)) ||
        (searchStr && (typeof searchStr !== "string" || searchStr.length > 100))) {
      return res.status(400).send("Invalid product filters.");
    }
    let q = {}; // Build query object
    if (categoryId) q.category = categoryId;
    if (searchStr) {
      const rx = literalSearch(searchStr);
      q.$or = [
        { title: rx },
        { description: rx },
        { subcategories: rx },
      ];
    }

    const [products, total] = await Promise.all([
      Product.find(q)
        .populate("category")
        .sort({ price: sortDir }) // Sorting by price as per your original code
        .skip(skip)
        .limit(limit),
      Product.countDocuments(q),
    ]);

    const categories = await Category.find();
    const totalPages = Math.ceil(total / limit);

    // To keep filters while paging
    const urlParams = new URLSearchParams(req.query);
    urlParams.delete("page");
    const queryString = urlParams.toString();

    res.render("pages/Admin_Pages/products", {
      layout: "admin-layout.ejs",
      products,
      categories,
      page,
      totalPages,
      queryString,
      currentCategory: categoryId,
      currentSort: req.query.sort,
      search: searchStr,
    });
  } catch (err) { next(err); }
});

/* GET create product form */
router.get("/admin/products/create", isAdminAuthenticated, async (req, res) => {
  try {
    const categories = await Category.find();
    res.render("pages/Admin_Pages/create", { // Assuming the EJS file is create-product.ejs
      layout: "admin-layout.ejs",
      categories,
    });
  } catch (err) {
    console.error("Database operation failed", err.name);
    res.status(500).send("Error loading create product form");
  }
});

function asList(value) {
  return value === undefined ? [] : [].concat(value);
}

async function saveProduct(req, res, next) {
  try {
    const product = req.params.id ? await Product.findById(req.params.id) : new Product();
    if (!product) return res.status(404).send("Product not found.");
    const { title, description, price, inStock, category, isFeatured } = req.body;
    const subs = asList(req.body.subcategories);
    const extra = asList(req.body.newSubcategories);
    const sizes = [...new Set(asList(req.body.sizes).flatMap(value =>
      typeof value === "string" ? value.split(",").map(s => s.trim()).filter(Boolean) : [null]))];
    if (sizes.length > 50 || sizes.some(size => !size || size.length > 64)) {
      return res.status(400).send("Please check the product sizes.");
    }
    if (req.body.sizes !== undefined) product.sizes = sizes;
    if (typeof title !== "string" || !title.trim() || title.length > 100 ||
        typeof description !== "string" || !description.trim() || !validId(category) ||
        typeof price !== "string" || !/^\d{1,10}(?:\.\d{1,2})?$/.test(price) ||
        typeof inStock !== "string" || !/^\d{1,9}$/.test(inStock) ||
        subs.length > 1 || [...subs, ...extra].some(v => typeof v !== "string" || !v.trim() || v.length > 100)) {
      return res.status(400).send("Please check product details, stock, price and category.");
    }
    const cat = await Category.findById(category);
    if (!cat) return res.status(400).send("Please select an existing category.");
    const remove = asList(req.body.removeImages);
    const images = product.images.map(image => remove.includes(image) ? null : image);
    const replacements = req.images.filter(file => file.name !== "files");
    const additions = req.images.filter(file => file.name === "files");
    if (new Set(replacements.map(file => file.name)).size !== replacements.length ||
        replacements.some(file => !images[Number(file.name.slice(8))]) ||
        images.filter(Boolean).length + additions.length > 20) {
      return res.status(400).send("Check the image selections. A product can have up to 20 images.");
    }
    Object.assign(product, { title, description, price: Number(price), inStock: Number(inStock),
      category, subcategories: subs, isFeatured: Boolean(isFeatured) });
    await product.validate();
    // Preserve the original indices until all replacements have been applied.
    for (const image of replacements) images[Number(image.name.slice(8))] = await saveProductImage(image);
    for (const image of additions) images.push(await saveProductImage(image));
    product.images = images.filter(Boolean);
    if (extra.length) {
      cat.subcategories.addToSet(...extra);
      await cat.save();
    }
    await product.save();
    res.redirect("/admin/products");
  } catch (err) { next(err); }
}

router.post("/admin/products/create", isAdminAuthenticated, parseImages("product"), saveProduct);
router.post("/admin/products/edit/:id", isAdminAuthenticated, parseImages("product"), saveProduct);

/* GET edit product form */
router.get("/admin/products/edit/:id", isAdminAuthenticated, async (req, res) => {
  try {
    const product = await Product.findById(req.params.id).populate("category");

    if (!product) return res.status(404).send("Product not found");

    const categories = await Category.find();
    res.render("pages/Admin_Pages/editform", { // Assuming the EJS file is edit-product.ejs
      layout: "admin-layout.ejs",
      product,
      categories,
    });
  } catch (err) {
    console.error("Database operation failed", err.name);
    res.status(500).send("Error loading product edit form");
  }
});

router.post("/admin/products/delete/:id", isAdminAuthenticated, async (req, res, next) => {
  try {
    // Retain images referenced by order history.
    const product = await Product.findByIdAndDelete(req.params.id);
    if (!product) return res.status(404).send("Product not found.");
    res.redirect("/admin/products");
  } catch (err) { next(err); }
});

// --- ADMIN CATEGORIES MANAGEMENT ---

router.get("/admin/categories", isAdminAuthenticated, async (req, res) => {
  try {
    let categories = await Category.find();
    res.render("pages/Admin_Pages/category", { // Assuming your EJS file is category.ejs
      layout: "admin-layout.ejs",
      categories,
    });
  } catch (error) {
    console.error("Error fetching categories:", error.name);
    res.status(500).send("Error loading categories page.");
  }
});

router.get("/admin/categories/create", isAdminAuthenticated, (req, res) => {
  res.render("pages/Admin_Pages/createCategory", { // Assuming your EJS file is create-category.ejs
    layout: "admin-layout.ejs",
  });
});

router.post("/admin/categories/create", isAdminAuthenticated, async (req, res) => {
  try {
    const { categoryName, subcategories } = req.body;
    const category = new Category({ categoryName, subcategories: asList(subcategories).filter(Boolean) });
    await category.save();
    res.redirect("/admin/categories");
  } catch (error) {
    console.error("Error creating category:", error.name);
    res.status(500).send("Error creating category.");
  }
});

router.post("/admin/categories/delete/:id", isAdminAuthenticated, async (req, res) => {
  try {
    if (await Product.exists({ category: req.params.id })) {
      return res.status(409).send("Move the products in this category before deleting it.");
    }
    await Category.findByIdAndDelete(req.params.id);
    return res.redirect("/admin/categories");
  } catch (error) {
    console.error("Error deleting category:", error.name);
    res.status(500).send("Error deleting category.");
  }
});

router.get("/admin/categories/edit/:id", isAdminAuthenticated, async (req, res) => {
  try {
    let category = await Category.findById(req.params.id);
    if (!category) {
      return res.status(404).send("Category not found");
    }
    res.render("pages/Admin_Pages/editCategory", { // Assuming your EJS file is edit-category.ejs
      layout: "admin-layout.ejs",
      category,
    });
  } catch (error) {
    console.error("Edit Category Error:", error.name);
    res.status(500).send("Error loading category.");
  }
});

router.post("/admin/categories/edit/:id", isAdminAuthenticated, async (req, res) => {
  try {
    const category = await Category.findById(req.params.id);
    if (!category) {
      return res.status(404).send("Category not found");
    }

    category.categoryName = req.body.categoryName; // Assuming field is categoryName

    // Ensure subcategories is an array and filter out empty strings
    if (Array.isArray(req.body.subcategories)) {
      category.subcategories = req.body.subcategories.filter(
        (sub) => sub.trim() !== ""
      );
    } else if (typeof req.body.subcategories === "string" && req.body.subcategories.trim() !== "") {
      // Handle comma-separated string input for subcategories
      category.subcategories = req.body.subcategories.split(',').map(s => s.trim()).filter(Boolean);
    } else {
      category.subcategories = [];
    }

    await category.save();
    return res.redirect("/admin/categories");
  } catch (error) {
    console.error("Update Category Error:", error.name);
    res.status(500).send("Error updating category.");
  }
});

// --- ADMIN AUTHENTICATION (Login/Register) ---

router.get("/admin/login", (req, res) => {
  res.render("pages/Admin_Pages/admin-login", { layout: false });
});

// Rate limiting for admin authentication
const adminAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // Limit admin attempts to 10 per 15 minutes
  message: "Too many admin login attempts, please try again later.",
  standardHeaders: true,
  legacyHeaders: false,
});

router.post("/admin/login", adminAuthLimiter, validateStringFields(["username", "password"]), async (req, res, next) => {
  const { username, password } = req.body;
  try {
    const admin = await Admin.findOne({ username });
    if (!admin) {
      return res.status(400).render("pages/Admin_Pages/admin-login", { layout: false, error: "Invalid username or password!" });
    }
    const isMatch = await bcrypt.compare(password, admin.password);
    if (!isMatch) {
      return res.status(400).render("pages/Admin_Pages/admin-login", { layout: false, error: "Invalid username or password!" });
    }
    signIn(req, res, next, admin._id, true);
  } catch (error) {
    console.error("Admin Login Error:", error.name);
    res.status(500).send("Error logging in admin!");
  }
});

router.get("/admin/register", (req, res) => {
  if (!process.env.ADMIN_REGISTRATION_SECRET) return res.sendStatus(403);
  res.render("pages/Admin_Pages/admin-register", { layout: false });
});

router.post("/admin/register", adminAuthLimiter, validateStringFields(["username", "password", "secret"]), async (req, res) => {
  const { username, password, secret } = req.body;
  try {
    if (!process.env.ADMIN_REGISTRATION_SECRET || secret !== process.env.ADMIN_REGISTRATION_SECRET) {
      return res.status(403).send("Admin registration is disabled or secret is incorrect!");
    }
    if (!passwordAllowed(password) || username.length > 100) {
      return res.status(400).send("Check your username and use at least 8 password characters (maximum 72 bytes).");
    }
    const existingAdmin = await Admin.findOne({ username });
    if (existingAdmin) {
      return res.status(400).send("Admin already exists!");
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    const newAdmin = new Admin({ username, password: hashedPassword });
    await newAdmin.save();
    res.redirect("/admin/login");
  } catch (error) {
    console.error("Admin Registration Error:", error.name);
    res.status(500).send("Error registering admin!");
  }
});


// --- NEW ADMIN ORDER MANAGEMENT ROUTES ---

// GET all orders for admin view
router.get("/admin/orders", isAdminAuthenticated, async (req, res, next) => {
  try {
    const statuses = Order.schema.path("status").enumValues;
    const status = typeof req.query.status === "string" && statuses.includes(req.query.status) ? req.query.status : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
    const query = status ? { status } : {};
    if (search) {
      const pattern = literalSearch(search.replace(/^#/, ""));
      query.$or = ["readableOrderId", "shippingAddress.name", "shippingAddress.phone", "courier.trackingNumber"]
        .map(key => ({ [key]: pattern }));
    }
    const limit = 10;
    const totalOrders = await Order.countDocuments(query);
    const totalPages = Math.max(1, Math.ceil(totalOrders / limit));
    const page = Math.min(totalPages, Math.max(1, parseInt(req.query.page, 10) || 1));
    const orders = await Order.find(query).select("readableOrderId items total status paymentMethod paymentScreenshot paymentVerifiedAt paymentCollectedAt deliveryMethod courier orderDate shippingAddress")
      .sort({ orderDate: -1, _id: -1 }).skip((page-1)*limit).limit(limit).lean();
    const counts = Object.fromEntries(await Promise.all(statuses.map(async state =>
      [state, await Order.countDocuments({ status: state })])));
    res.render("pages/Admin_Pages/admin-orders", { layout: "admin-layout.ejs", orders, counts, statuses, status, search,
      pagination: { page, totalPages, totalOrders }, paymentState });
  } catch (err) { next(err); }
});

router.get("/admin/api/order-alerts", isAdminAuthenticated, async (req, res, next) => {
  try {
    const [pending, latest] = await Promise.all([
      Order.countDocuments({ status: "Pending" }),
      Order.find({ status: "Pending" }).select("_id readableOrderId orderDate").sort({ orderDate: -1, _id: -1 }).limit(1).lean()
    ]);
    res.json({ pending, latest: latest[0] ? {
      id: String(latest[0]._id), reference: latest[0].readableOrderId
    } : null });
  } catch (err) { next(err); }
});

router.get("/admin/orders/:id", isAdminAuthenticated, async (req, res, next) => {
  try {
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.sendStatus(404);
    const [owner, emails] = await Promise.all([
      User.findById(order.userId).select("email").lean(),
      OrderEmail.find({ orderId: order._id }).select("event audience state").sort({ createdAt: -1 }).lean()
    ]);
    res.render("pages/Admin_Pages/admin-order-detail", { layout: "admin-layout.ejs", order, owner, emails,
      emailEnabled: Boolean(mailSettings()), nextStatuses: permitted(order), paymentState: paymentState(order) });
  } catch (err) { next(err); }
});

router.get("/admin/orders/:id/invoice", isAdminAuthenticated, async (req, res, next) => {
  try {
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.sendStatus(404);
    res.render("pages/Main_Site_pages/invoice", { layout: false, order, paymentState: paymentState(order),
      backUrl: "/admin/orders/" + order._id });
  } catch (err) { next(err); }
});

router.get("/admin/orders/:id/receipt", isAdminAuthenticated, async (req, res, next) => {
  try {
    const order = await Order.findById(req.params.id).select("paymentScreenshot receiptData");
    await sendReceipt(order, res);
  } catch (error) { next(error); }
});

router.post("/admin/orders/:id/update-status", isAdminAuthenticated, async (req, res, next) => {
  try {
    const result = await updateFulfillment(req.params.id, req.body, req.session.adminId);
    if (result.error) return res.status(result.code).json({ error: result.error });
    res.json({ success: true, newStatus: result.newStatus });
  } catch (err) { next(err); }
});

// --- NEW ADMIN CUSTOMER MANAGEMENT ROUTES ---

// GET all customers for admin view
router.get("/admin/customers", isAdminAuthenticated, async (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = 10; // Customers per page
        const skip = (page - 1) * limit;

        // Fetch users and their order counts
        const [customers, totalCustomers] = await Promise.all([
            User.aggregate([
                {
                    $lookup: {
                        from: 'orders', // The collection name for Order model (usually pluralized lowercase)
                        localField: '_id',
                        foreignField: 'userId',
                        pipeline: [{ $project: { _id: 1 } }],
                        as: 'orders'
                    }
                },
                {
                    $addFields: {
                        orderCount: { $size: '$orders' } // Count orders for each user
                    }
                },
                {
                    $project: {
                        password: 0, // Exclude sensitive info
                        orders: 0 // Exclude the orders array itself to keep response lighter
                    }
                }
            ])
            .sort({ createdAt: -1 }) // Sort by newest registered
            .skip(skip)
            .limit(limit),
            User.countDocuments()
        ]);

        const totalPages = Math.ceil(totalCustomers / limit);

        res.render("pages/Admin_Pages/admin-customer", {
            layout: "admin-layout.ejs",
            customers: customers,
            pagination: {
                page,
                totalPages,
                hasPrev: page > 1,
                hasNext: page < totalPages
            }
        });

    } catch (error) {
        console.error("Error fetching admin customers:", error.name);
        res.status(500).send("Error loading admin customers page.");
    }
});

// GET specific customer's order history
router.get("/admin/customers/:id/orders", isAdminAuthenticated, async (req, res) => {
    try {
        const customerId = req.params.id;

        const customer = await User.findById(customerId).select("-password").lean();
        if (!customer) {
            return res.status(404).send("Customer not found.");
        }

        const orders = await Order.find({ userId: customerId })
            .sort({ orderDate: -1 })
            .lean();

        res.render("pages/Admin_Pages/admin-customer-orders", {
            layout: "admin-layout.ejs",
            customer: customer,
            orders: orders
        });

    } catch (error) {
        console.error("Error fetching customer orders history:", error.name);
        res.status(500).send("Error loading customer order history.");
    }
});

// --- NEW PUBLIC TRACK ORDER ROUTES ---

// GET track order page
router.get("/track-order", (req, res) => {
    res.render("pages/Main_Site_pages/track-order", { layout: "layout.ejs" });
});

const trackingLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  message: { error: "Please wait before tracking again." },
});

// Public tracking shows fulfillment progress. Full order details require owner sign-in.
router.post("/api/track-order", trackingLimiter, async (req, res, next) => {
  try {
    const raw = req.body.readableOrderId;
    const id = typeof raw === "string" ? raw.trim().replace(/^#/, "").trim() : "";
    if (typeof id !== "string" || !/^(?:[A-Z0-9]{10}|[0-9A-F]{16})$/i.test(id.trim())) {
      return res.status(400).json({ error: "Enter a valid order ID." });
    }
    const order = await Order.findOne({ readableOrderId: id.trim().toUpperCase() })
      .select("readableOrderId status orderDate -_id").lean();
    if (!order) return res.status(404).json({ error: "Order not found." });
    const { readableOrderId, status, orderDate } = order;
    res.json({ success: true, order: { readableOrderId, status, orderDate } });
  } catch (err) { next(err); }
});

router.get(["/secondpage", "/api/products"], async (req, res, next) => {
  try {
    const { category = "", subcategory = "", sort = "newest", search = "" } = req.query;
    if ([category, subcategory, search, sort].some(v => typeof v !== "string" || v.length > 100)) {
      return res.status(400).json({ error: "Invalid product filters." });
    }
    const query = {};
    if (category) {
      const categoryName = /^un-?stitched$/i.test(category) ? /^un-?stitched$/i :
        /^ready[ -]?to[ -]?wear$/i.test(category) ? /^ready[ -]?to[ -]?wear$/i : literalSearch(category, true);
      const found = await Category.findOne({ categoryName });
      query.category = found?._id || { $in: [] };
    }
    if (subcategory) query.subcategories = literalSearch(subcategory);
    if (search.trim()) {
      const term = literalSearch(search.trim());
      query.$or = [{ title: term }, { description: term }, { subcategories: term }];
      const categories = await Category.find({ categoryName: term }).select("_id");
      if (categories.length) query.$or.push({ category: { $in: categories.map(c => c._id) } });
    }
    const sortBy = sort === "price_asc" ? { price: 1 } : sort === "price_desc" ? { price: -1 } : { createdAt: -1 };
    const result = Product.find(query).sort({ ...sortBy, _id: 1 });
    if (req.path.startsWith("/api/")) return res.json({ products: await result.populate("category").lean() });
    const totalProducts = await Product.countDocuments(query);
    const totalPages = Math.max(1, Math.ceil(totalProducts / 12));
    const currentPage = Math.min(totalPages, Math.max(1, parseInt(req.query.page, 10) || 1));
    res.render("pages/Main_Site_pages/secondpage", {
      totalProducts, totalPages, currentPage, isNew: req.query.sort === "newest",
      products: await result.skip((currentPage - 1) * 12).limit(12), category, subcategory, sort, search: search.trim(),
    });
  } catch (err) { next(err); }
});

// --- NEW ROUTE: PRODUCT DETAIL PAGE ---
router.get("/product/:id", async (req, res) => {
    try {
        const productId = req.params.id;

        // Fetch the main product
        const product = await Product.findById(productId).lean();

        if (!product) {
            return res.status(404).send("Product not found.");
        }

        // Fetch similar products (e.g., from the same category, excluding the current product)
        const similarProducts = await Product.find({
            category: product.category, // Same category
            _id: { $ne: productId } // Not the current product itself
        })
        .limit(4) // Limit to a few similar products
        .lean();

        res.render("pages/Main_Site_pages/product-detail", {
            layout: "layout.ejs",
            product: product,
            similarProducts: similarProducts
        });

    } catch (error) {
        console.error("Error fetching product details:", error.name);
        res.status(500).send("Error loading product details. Please try again.");
    }
});

module.exports = router;
