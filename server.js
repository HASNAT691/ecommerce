require("dotenv").config({ quiet: true });
const { randomBytes } = require("node:crypto");
const path = require("node:path");
const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const MongoStore = require("connect-mongo");
const mongoose = require("mongoose");
const { requireSameOrigin, imageUrl } = require("./middlewares/security");

const Product = require("./model/products.models");
const catalog = require("./services/catalog");

function configuration(env) {
  const production = env.NODE_ENV === "production" || env.RENDER === "true";
  const mongoUrl = env.MONGODB_CONNECTION_STRING || env.MONGO_URL;
  if (production && (!env.SESSION_SECRET || env.SESSION_SECRET.trim().length < 32)) {
    throw new Error("Set SESSION_SECRET to a random value of at least 32 characters.");
  }
  if (production && !mongoUrl) throw new Error("Set MONGODB_CONNECTION_STRING.");
  return {
    production,
    mongoUrl: mongoUrl || "mongodb://127.0.0.1:27017/al-rehan-garments",
    secret: env.SESSION_SECRET || randomBytes(32).toString("hex"),
    port: Number(env.PORT || 5000),
  };
}

function createApp({ production, secret, store }) {
  const app = express();
  if (production) app.set("trust proxy", 1);
  app.set("view engine", "ejs");
  app.set("views", path.join(__dirname, "views"));
  app.use(require("express-ejs-layouts"));
  app.set("layout", "layout");
  app.locals.imageUrl = imageUrl;
  app.locals.catalogCategories = catalog.catalogCategories;
  app.locals.footwearAudiences = catalog.footwearAudiences;
  app.locals.productCategorySubcategories = catalog.productCategorySubcategories;

  app.use((req, res, next) => {
    res.locals.nonce = randomBytes(18).toString("base64");
    next();
  });
  app.use(helmet({
    // Include the origin on same-site HTML form submissions, omit it for external links.
    referrerPolicy: { policy: "same-origin" },
    strictTransportSecurity: production ? undefined : false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        scriptSrc: ["'self'", (req, res) => "'nonce-" + res.locals.nonce + "'"],
        scriptSrcAttr: ["'none'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net", "https://cdnjs.cloudflare.com", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "data:", "https://fonts.gstatic.com", "https://cdn.jsdelivr.net", "https://cdnjs.cloudflare.com"],
        imgSrc: ["'self'", "data:", "blob:", "https://res.cloudinary.com", "https://placehold.co"],
        upgradeInsecureRequests: production ? [] : null,
      },
    },
  }));

  app.get(["/health", "/healthz"], (req, res) => {
    const ready = mongoose.connection.readyState === 1;
    res.status(ready ? 200 : 503).json({ ready });
  });
  app.use(express.static(path.join(__dirname, "public"), { index: false }));
  // Only flat product image filenames are public. Receipts have a separate admin handler.
  app.get("/uploads/:filename", async (req, res, next) => {
    const file = req.params.filename;
    if (!/^[^/\\:\0]+\.(?:jpe?g|webp|png)$/i.test(file)) return next();
    try {
      const linked = await Product.exists({ images: { $in: [file, "uploads/" + file, "/uploads/" + file] } });
      if (!linked) return res.sendStatus(404);
      res.sendFile(file, { root: path.join(__dirname, "uploads"), dotfiles: "deny" });
    } catch (error) { next(error); }
  });
  app.use(requireSameOrigin);
  app.use(express.urlencoded({ extended: true, limit: "32kb", parameterLimit: 100 }));
  app.use(express.json({ limit: "32kb" }));
  app.use(session({
    secret, store, resave: false, saveUninitialized: false,
    cookie: { maxAge: 86400000, httpOnly: true, secure: production, sameSite: "lax" },
  }));
  app.use((req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    res.locals.currentPath = req.path;
    res.locals.pageLabel = ({
      "/secondpage": req.query.search ? "Search" : (typeof req.query.category === "string" && catalog.canonicalCategoryName(req.query.category)) || "Collections",
      "/user/login": "Sign in", "/user/register": "Create account", "/profile": "My account",
      "/cart": "Shopping bag", "/checkout": "Checkout", "/wishlist": "Wishlist", "/track-order": "Track order",
      "/about-us": "Our story", "/privacy-policy": "Privacy", "/terms-conditions": "Terms",
      "/shipping-policy": "Shipping", "/return-policy": "Returns"
    })[req.path];
    res.locals.cartCount = req.session.cart?.items?.reduce((n, item) => n + item.quantity, 0) || 0;
    next();
  });

  app.use(require("./middlewares/csrf.middleware").csrfProtection);
  app.use(require("./routes/cart.router"));
  app.use(require("./routes/wishlist.router"));
  app.use(require("./routes/user.router"));
  app.use(require("./routes/returns.router"));
  app.use(require("./routes/admin/products.router"));
  app.get("/", async (req, res, next) => {
    try {
      const featuredProducts = await Product.find().sort({ createdAt: -1 }).limit(8).lean();
      res.render("pages/Main_Site_pages/landingPage", { featuredProducts });
    } catch (err) { next(err); }
  });
  app.use((req, res) => res.status(404).render("pages/Main_Site_pages/error", {
    title: "Page Not Found", message: "The page you are looking for does not exist or has been moved.",
  }));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status === 413 ? 413 : err.status === 404 ? 404 :
      err.status === 400 || err.name === "CastError" || err.name === "ValidationError" ? 400 : 500;
    if (status === 500) console.error("Request failed", req.method, err.name);
    const message = err.publicMessage || ({
      400: "Please check the information you entered.",
      404: "This file was not found.",
      413: "The upload or request is too large.",
      500: "Something went wrong. Please try again later.",
    })[status];
    if (req.method !== "GET" || req.path.startsWith("/api/")) {
      return res.status(status).json({ error: message });
    }
    res.status(status).type("text").send(message);
  });
  return app;
}

async function start() {
  const config = configuration(process.env);
  // Fail startup promptly on a missing Atlas host. Reuse the same client for sessions.
  await mongoose.connect(config.mongoUrl, { serverSelectionTimeoutMS: 15000 });
  const topology = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!topology.setName && topology.msg !== "isdbgrid") {
    throw new Error("Set MONGODB_CONNECTION_STRING to a replica set or sharded cluster for checkout.");
  }
  await catalog.ensureCatalogCategories();
  const store = MongoStore.create({ client: mongoose.connection.getClient(), ttl: 86400 });
  const app = createApp({ ...config, store });
  await Promise.all([require("./model/order.model").init(), require("./model/order-email.model").init()]);
  const stopEmail = require("./services/order-email").startEmailWorker();
  const server = app.listen(config.port, "0.0.0.0", () => console.log("Store listening on port", config.port));
  process.once("SIGTERM", () => {
    server.close(async () => {
      await stopEmail();
      await mongoose.disconnect().catch(() => { process.exitCode = 1; });
    });
  });
}

if (require.main === module) {
  start().catch(async err => {
    // Do not write database URIs, credentials or driver errors to deployment logs.
    console.error("Store startup failed.", err.message.startsWith("Set ") ? err.message : err.name,
      err.code === "ENOTFOUND" ? "Check Atlas DNS and cluster status." : "");
    await mongoose.disconnect();
    process.exitCode = 1;
  });
}
module.exports = { createApp, configuration };

