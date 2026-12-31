const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, ch => ({
  "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
})[ch]);
const money = value => "PKR " + Number(value || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const storeUrl = "https://ecommerce-z5gg.onrender.com";

function brandEmail({ heading, description, order, actions, facts = [], showItems = false }) {
  const e = escapeHtml;
  const actionHtml = actions.map(({label, url}) =>
    '<a href="' + e(url) + '" style="display:inline-block;margin:6px 8px 6px 0;padding:14px 20px;background:#123f34;color:#fff;text-decoration:none;border-radius:4px;font:bold 14px Arial,sans-serif">' + e(label) + '</a>').join("");
  const rows = facts.map(([label, value]) =>
    '<tr><td style="padding:10px 0;color:#53675d;border-bottom:1px solid #e5decc">' + e(label) +
    '</td><td align="right" style="padding:10px 0 10px 8px;color:#123f34;font-weight:bold;border-bottom:1px solid #e5decc;word-break:break-word">' + e(value) + '</td></tr>').join("");
  const items = showItems ? (order.items || []).map(item =>
    '<tr><td style="padding:8px 0;border-bottom:1px solid #e5decc">' + e(item.title) +
    ' &times; ' + e(item.quantity) + (item.size ? ' (' + e(item.size) + ')' : '') +
    '</td><td align="right" style="padding:8px 0;border-bottom:1px solid #e5decc">' + e(money(item.price * item.quantity)) + '</td></tr>').join("") : "";
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + e(heading) + '</title></head>' +
    '<body style="margin:0;background:#f7f3e8;color:#203b32;font:15px/1.6 Arial,sans-serif">' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f7f3e8"><tr><td align="center" style="padding:24px 12px">' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#fffdf7;border:1px solid #d9c8a5">' +
    '<tr><td align="center" style="background:#103a30;padding:28px 18px;color:#fff9eb;border-top:5px solid #b58b47">' +
    '<div style="color:#d8ba78;font-size:20px;letter-spacing:8px">&#9670; &#10022; &#9670;</div>' +
    '<div style="font-family:Georgia,serif;font-size:30px;letter-spacing:2px">AL-REHAN</div>' +
    '<div style="font-size:10px;letter-spacing:5px;color:#e2c995">GARMENTS</div></td></tr>' +
    '<tr><td style="padding:28px 24px">' +
    '<p style="margin:0 0 6px;color:#8f6b32;font-size:12px;letter-spacing:1px">ORDER #' + e(order.readableOrderId) + '</p>' +
    '<h1 style="font-family:Georgia,serif;font-weight:normal;font-size:30px;line-height:1.2;color:#143f34;margin:0 0 14px">' + e(heading) + '</h1>' +
    '<p style="margin:0 0 24px">' + e(description) + '</p>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f7f3e8;border-top:2px solid #b58b47"><tr><td style="padding:14px">' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:14px">' + rows + items + '</table></td></tr></table>' +
    '<div style="padding-top:18px">' + actionHtml + '</div></td></tr>' +
    '<tr><td align="center" style="padding:22px;background:#f0eadc;border-top:1px solid #d9c8a5;color:#526359;font-size:12px">Al-Rehan Garments &middot; Pakistan<br>' +
    '<a href="' + storeUrl + '" style="color:#123f34">Visit the store</a> &nbsp; | &nbsp; <a href="' + storeUrl + '/return-policy" style="color:#123f34">Returns policy</a><br>This is an automated order notification.</td></tr>' +
    '</table></td></tr></table></body></html>';
}
module.exports = { brandEmail, escapeHtml, money, storeUrl };

