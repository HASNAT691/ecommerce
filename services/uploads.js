const busboy = require("busboy");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const MiB = 1024 * 1024;
const root = path.join(__dirname, "..", "uploads");
const types = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

function imageType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
      buffer.subarray(12, 16).toString() === "IHDR" &&
      buffer.subarray(-8, -4).toString() === "IEND") return "png";
  if (buffer.subarray(0, 3).toString("hex") === "ffd8ff" &&
      buffer.subarray(-2).toString("hex") === "ffd9") return "jpeg";
  if (buffer.subarray(0, 4).toString() === "RIFF" &&
      buffer.subarray(8, 12).toString() === "WEBP" &&
      buffer.readUInt32LE(4) + 8 === buffer.length) return "webp";
  return null;
}

// Keep uploads bounded and do not save files until the entire form is validated.
function parseImages(kind) {
  const receipt = kind === "receipt";
  const maxFiles = receipt ? 1 : 20;
  const totalLimit = (receipt ? 5 : 25) * MiB;
  return (req, res, next) => {
    req.images = [];
    if (!req.is("multipart/form-data")) return next();
    let parser;
    try {
      parser = busboy({ headers: req.headers, limits: {
        files: maxFiles, fileSize: 5 * MiB + 1, fields: 60, fieldSize: 8192, parts: maxFiles + 61,
      } });
    } catch {
      return res.status(400).json({ error: "Invalid upload." });
    }
    req.body = Object.create(null);
    let total = 0;
    let status = 0;
    let finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      if (status) {
        req.images = [];
        return res.status(status).json({
          error: status === 413 ? "Upload limit exceeded. Use images up to 5 MB each." :
            "Please upload a valid JPEG, PNG or WebP image.",
        });
      }
      if (receipt) return next();
      require("../middlewares/csrf.middleware").verifyToken(req, res, next);
    }
    parser.on("field", (name, value, info) => {
      if (info.valueTruncated || name.length > 100) status = 413;
      if (Object.hasOwn(req.body, name)) req.body[name] = [].concat(req.body[name], value);
      else req.body[name] = value;
    });
    parser.on("file", (name, file, info) => {
      file.on("error", () => { status ||= 400; });
      if (!info.filename) return file.resume();
      if (receipt ? name !== "screenshot" : !/^(files|replace_(?:[0-9]|1[0-9]))$/.test(name)) {
        status = 400;
        return file.resume();
      }
      const chunks = [];
      let size = 0;
      file.on("limit", () => { status = 413; });
      file.on("data", chunk => {
        size += chunk.length;
        total += chunk.length;
        if (size > 5 * MiB || total > totalLimit) status = 413;
        if (!status) chunks.push(chunk);
      });
      file.on("end", () => {
        if (status) return;
        const data = Buffer.concat(chunks);
        const type = imageType(data);
        if (!type || types[type] !== info.mimeType) { status = 400; return; }
        req.images.push({ name, type, data });
      });
    });
    for (const event of ["partsLimit", "fieldsLimit", "filesLimit"]) {
      parser.on(event, () => { status = 413; });
    }
    parser.on("error", () => { status = 400; finish(); });
    parser.on("close", finish);
    req.on("aborted", () => { finished = true; parser.destroy(); });
    req.pipe(parser);
  };
}

async function saveProductImage({ type, data }) {
  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = process.env;
  if (CLOUDINARY_CLOUD_NAME && CLOUDINARY_API_KEY && CLOUDINARY_API_SECRET) {
    const cloud = require("cloudinary").v2;
    cloud.config({ cloud_name: CLOUDINARY_CLOUD_NAME, api_key: CLOUDINARY_API_KEY, api_secret: CLOUDINARY_API_SECRET });
    return new Promise((resolve, reject) => {
      const stream = cloud.uploader.upload_stream({ folder: "products", resource_type: "image" },
        (error, result) => error ? reject(error) : resolve(result.secure_url));
      stream.on("error", reject);
      stream.end(data);
    });
  }
  if (process.env.RENDER === "true") throw new Error("Product image storage is unavailable.");
  await fs.mkdir(root, { recursive: true });
  const file = randomUUID() + "." + type;
  await fs.writeFile(path.join(root, file), data, { flag: "wx" });
  return file;
}

async function sendReceipt(order, res) {
  res.set("Cache-Control", "private, no-store");
  const missing = () => res.status(404).send("Receipt unavailable.");
  if (!order?.paymentScreenshot) return missing();
  let data = order.receiptData;
  if (!data) {
    // Legacy files only. Restrict both provider and filesystem locations.
    const value = order.paymentScreenshot.replaceAll("\\", "/");
    if (/^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/(?:v\d+\/)?screenshots\//.test(value)) {
      const url = new URL(value);
      if (url.pathname.includes("/screenshots/")) return res.redirect(url.href);
    }
    const match = /^\/?uploads\/screenshots\/([^/:\0]+\.(?:jpe?g|webp|png))$/i.exec(value);
    if (!match) return missing();
    data = await fs.readFile(path.join(root, "screenshots", match[1])).catch(() => null);
  }
  const type = imageType(data);
  if (!type) return missing();
  res.type(types[type]).send(data);
}
module.exports = { parseImages, saveProductImage, sendReceipt };
