function validId(value) {
  return typeof value === "string" && /^[0-9a-f]{24}$/i.test(value);
}

function addressFrom(body) {
  const result = {};
  const required = ["name", "addressLine1", "city", "phone"];
  for (const field of [...required, "addressLine2", "state", "zipCode", "country"]) {
    const value = body[field] ?? "";
    if (typeof value !== "string" || value.length > 200) return null;
    result[field] = value.trim();
    if (required.includes(field) && !result[field]) return null;
  }
  if (!/^[+\d][\d ()-]{6,24}$/.test(result.phone)) return null;
  if (result.country && result.country !== "Pakistan") return null;
  result.country = "Pakistan";
  return result;
}

function passwordAllowed(password) {
  return typeof password === "string" && password.length >= 8 && Buffer.byteLength(password) <= 72;
}

function literalSearch(value, exact = false) {
  const escaped = value.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&");
  return new RegExp(exact ? "^" + escaped + "$" : escaped, "i");
}
module.exports = { validId, addressFrom, passwordAllowed, literalSearch };
