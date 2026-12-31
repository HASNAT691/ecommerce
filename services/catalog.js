const Category = require("../model/category.model");
const Product = require("../model/products.models");
const mongoose = require("mongoose");
const { literalSearch } = require("./validation");

const catalogCategories = ["Kids", "Stitched", "Unstitched", "Footwear",
  "Summer Collection", "Winter Collection", "Formal Fabrics", "Occasion Wear"];
const footwearAudiences = ["Men", "Women"];
const stitchedPattern = /^(?:stitched|ready[ -]?to[ -]?wear)$/i;
const footwearPattern = /^footwear$/i;

function canonicalCategoryName(name) {
  if (stitchedPattern.test(name)) return "Stitched";
  if (footwearPattern.test(name)) return "Footwear";
  if (/^un-?stitched$/i.test(name)) return "Unstitched";
  return catalogCategories.find(value => value.toLowerCase() === name.toLowerCase()) || name;
}

function categoryNamePattern(name) {
  const canonical = canonicalCategoryName(name);
  if (canonical === "Stitched") return stitchedPattern;
  if (canonical === "Unstitched") return /^un-?stitched$/i;
  if (canonical === "Footwear") return footwearPattern;
  return literalSearch(canonical, true);
}

// Exact audience matching keeps Women's products out of Men's results.
function footwearAudience(value) {
  if (/^men(?:['’]s)?$/i.test(value)) return "Men";
  if (/^women(?:['’]s)?$/i.test(value)) return "Women";
  return "";
}

function footwearAudiencePattern(value) {
  return footwearAudience(value) === "Men" ? /^men(?:['’]s)?$/i :
    footwearAudience(value) === "Women" ? /^women(?:['’]s)?$/i : null;
}

function catalogSearchPattern(value) {
  return stitchedPattern.test(value) ? stitchedPattern : literalSearch(value);
}

function productCategorySubcategories(category) {
  return canonicalCategoryName(category.categoryName) === "Footwear"
    ? footwearAudiences : category.subcategories;
}

// Merge category documents atomically, preserving product IDs and all existing
// subcategory labels. An old Ready-to-Wear item always remains clothing.
async function ensureCatalogCategories() {
  await Promise.all([Category.init(), Product.init()]);
  await mongoose.connection.transaction(async session => {
    for (const name of ["Stitched", "Footwear"]) {
      const matching = await Category.find({ categoryName: categoryNamePattern(name) }).sort({ _id: 1 }).session(session);
      const primary = matching.find(cat => cat.categoryName === name) || matching[0] || new Category({ categoryName: name });
      const requiredSubs = name === "Footwear" ? footwearAudiences : [];
      const subs = [...new Set([...requiredSubs, ...matching.flatMap(cat => cat.subcategories || [])])];
      if (primary.isNew || primary.categoryName !== name ||
          JSON.stringify(primary.subcategories) !== JSON.stringify(subs)) {
        primary.categoryName = name;
        primary.subcategories = subs;
        await primary.save({ session });
      }
      const duplicates = matching.filter(cat => !cat._id.equals(primary._id)).map(cat => cat._id);
      if (duplicates.length) {
        await Product.updateMany({ category: { $in: duplicates } }, { $set: { category: primary._id } }, { session });
        await Category.deleteMany({ _id: { $in: duplicates } }, { session });
      }
    }
  });
}

module.exports = { catalogCategories, footwearAudiences, canonicalCategoryName, categoryNamePattern,
  footwearAudience, footwearAudiencePattern, catalogSearchPattern, productCategorySubcategories, ensureCatalogCategories };
