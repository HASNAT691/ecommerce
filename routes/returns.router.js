const express = require("express");
const router = express.Router();
const Order = require("../model/order.model");
const { isAdminAuthenticated, isAuthenticated } = require("../middlewares/auth");
const { validId } = require("../services/validation");
const { eligible, deliveryDate, refundLimit, paymentRecorded, requestReturn, updateReturn, returnStates, transitions } = require("../services/order-returns");
router.param("id",(req,res,next,id)=>validId(id)?next():res.sendStatus(404));
async function viewCustomer(req,res,next,error=null) {
  try {
    const order = await Order.findOne({_id:req.params.id,userId:req.user._id}).lean();
    if (!order) return res.sendStatus(404);
    return res.render("pages/Main_Site_pages/return-request",{order,eligible:Boolean(eligible(order)),deliveryDate:deliveryDate(order),error});
  } catch(err){next(err);}
}
router.get("/orders/:id/return",isAuthenticated,(req,res,next)=>viewCustomer(req,res,next));
router.post("/orders/:id/return",isAuthenticated,async(req,res,next)=>{
  try {
    const result = await requestReturn(req.params.id,req.user._id,req.body);
    if (result.error) {res.status(result.code);return viewCustomer(req,res,next,result.error);}
    res.redirect(303,"/orders/"+req.params.id+"/return");
  } catch(err){next(err);}
});
router.get("/admin/returns",isAdminAuthenticated,async(req,res,next)=>{
  try {
    const filter=typeof req.query.status==="string" && returnStates.includes(req.query.status)?req.query.status:"";
    const query={"returnRequest.status":filter||{$in:returnStates}};
    const rows=await Order.countDocuments(query);
    const pages=Math.max(1,Math.ceil(rows/15));
    const page=Math.min(pages,Math.max(1,parseInt(req.query.page,10)||1));
    const orders=await Order.find(query).select("readableOrderId shippingAddress.name returnRequest.status returnRequest.type returnRequest.requestedAt returnRequest.refundAmount")
      .sort({"returnRequest.requestedAt":-1,_id:-1}).skip((page-1)*15).limit(15).lean();
    res.render("pages/Admin_Pages/returns",{layout:"admin-layout.ejs",orders,filter,returnStates,page,pages,rows});
  } catch(err){next(err);}
});
async function viewAdmin(req,res,next,error=null) {
  try {
    const order=await Order.findById(req.params.id).select("+returnRequest.resolutionReference").lean();
    if (!order?.returnRequest?.status) return res.sendStatus(404);
    res.render("pages/Admin_Pages/return-detail",{layout:"admin-layout.ejs",order,error,
      allowed:transitions[order.returnRequest.status]||[],refundLimit:refundLimit(order),paymentRecorded:paymentRecorded(order)});
  } catch(err){next(err);}
}
router.get("/admin/orders/:id/return",isAdminAuthenticated,(req,res,next)=>viewAdmin(req,res,next));
router.post("/admin/orders/:id/return",isAdminAuthenticated,async(req,res,next)=>{
  try {
    const result=await updateReturn(req.params.id,req.body,req.session.adminId);
    if(result.error){res.status(result.code);return viewAdmin(req,res,next,result.error);}
    res.redirect(303,"/admin/orders/"+req.params.id+"/return");
  }catch(err){next(err);}
});
module.exports=router;

