const Order = require("../model/order.model");
const ranges = [7,30,90,365,0];
const dateKey = date => new Date(+date + 5*3600000).toISOString().slice(0,10);
function rangeFor(value, now = new Date()) {
  const days = value === "all" ? 0 : typeof value === "string" && ranges.includes(Number(value)) && Number(value)>0 ? Number(value) : 30;
  const key = dateKey(now);
  const midnight = new Date(key + "T00:00:00+05:00");
  const start = days ? new Date(+midnight - (days-1)*86400000) : null;
  return { days, start, end: new Date(+midnight+86400000), groupFormat: days && days <= 30 ? "%Y-%m-%d" : "%Y-%m" };
}
const paid = {$and:[{$eq:["$status","Delivered"]},{$or:[
  {$and:[{$eq:["$paymentMethod","COD"]},{$ne:[{$ifNull:["$paymentCollectedAt",null]},null]}]},
  {$and:[{$eq:["$paymentMethod","EasyPaisa"]},{$ne:[{$ifNull:["$paymentVerifiedAt",null]},null]}]}
]}]};
const paidAmount = {$cond:[paid,{$ifNull:["$total",0]},0]};
const refund = {$cond:[{$eq:["$returnRequest.status","Refunded"]},{$ifNull:["$returnRequest.refundAmount",0]},0]};
const sumPaid = {$sum:paidAmount};
const sumRefund = {$sum:refund};
async function salesAnalytics(value, now = new Date()) {
  const period = rangeFor(value, now);
  const match = {orderDate: {$lt:period.end,...(period.start ? {$gte:period.start} : {})}};
  const [stats] = await Order.aggregate([
    {$match:match},
    {$project:{status:1,orderDate:1,total:1,paymentMethod:1,paymentCollectedAt:1,paymentVerifiedAt:1,"returnRequest.status":1,"returnRequest.refundAmount":1,items:1}},
    {$facet:{
      totals:[{$group:{_id:null,orders:{$sum:1},orderValue:{$sum:{$cond:[{$ne:["$status","Cancelled"]},{$ifNull:["$total",0]},0]}},grossDelivered:{$sum:{$cond:[{$eq:["$status","Delivered"]},{$ifNull:["$total",0]},0]}},paid:sumPaid,refunds:sumRefund,activeReturns:{$sum:{$cond:[{$in:["$returnRequest.status",["Requested","Approved","Received"]]},1,0]}}}}],
      statuses:[{$group:{_id:"$status",count:{$sum:1}}}],
      trend:[{$group:{_id:{$dateToString:{date:"$orderDate",format:period.groupFormat,timezone:"Asia/Karachi"}},paid:sumPaid,refunds:sumRefund,orders:{$sum:1}}},{$sort:{_id:1}}],
      products:[{$match:{status:"Delivered"}},{$unwind:"$items"},
        {$group:{_id:"$items.productId",title:{$first:"$items.title"},quantity:{$sum:"$items.quantity"},revenue:{$sum:{$multiply:["$items.price","$items.quantity"]}}}},
        {$sort:{quantity:-1,revenue:-1,_id:1}},{$limit:10}]
    }}
  ]).option({maxTimeMS:10000});
  const data = stats || {};
  const totals = data.totals?.[0] || {};
  const counts = Object.fromEntries(["Pending","Confirmed","Shipped","Delivered","Cancelled"].map(s=>[s,0]));
  for (const status of data.statuses || []) if (Object.hasOwn(counts,status._id)) counts[status._id] = status.count;
  const grossPaid = totals.paid || 0;
  const refunds = totals.refunds || 0;
  const trend = (data.trend || []).map(d=>({label:d._id,orders:d.orders,revenue:d.paid-d.refunds}));
  // Fill gaps for fixed ranges (no fabricated data, an absent bucket contains zero orders).
  if (period.start) {
    const map = new Map(trend.map(d=>[d.label,d]));
    const labels = new Set();
    for (let i=0;i<period.days;i++) labels.add(dateKey(new Date(+period.start+i*86400000)).slice(0,period.groupFormat==="%Y-%m" ? 7 : 10));
    trend.splice(0,trend.length,...[...labels].map(label=>map.get(label)||{label,orders:0,revenue:0}));
  }
  return {
    days:period.days, start:period.start ? dateKey(period.start) : null, end:dateKey(now),
    totalOrders:totals.orders||0, orderValue:totals.orderValue||0, grossDelivered:totals.grossDelivered||0,
    grossPaid, refunds, netRevenue:grossPaid-refunds, unrecordedDelivered:(totals.grossDelivered||0)-grossPaid,
    activeReturns:totals.activeReturns||0, counts, trend, products:data.products||[]
  };
}
module.exports = { rangeFor, salesAnalytics };

