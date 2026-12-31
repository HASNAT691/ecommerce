const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    readableOrderId: { // New field for a user-friendly order ID
        type: String,
        unique: true,
        required: true
    },
    items: [{
        productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
        title: String,
        price: Number,
        picture: String, // Storing only the first image path for simplicity
        quantity: Number,
        size: { type: String, default: null }
    }],
    total: { type: Number, required: true },
    subtotal: { type: Number, required: true },
    shippingCharge: {
        type: Number,
        default: 0
    },
    deliveryMethod: {
        type: String,
        enum: ['Standard', 'Express'],
        required: true
    },
    paymentMethod: {
        type: String,
        enum: ['COD', 'EasyPaisa'],
        required: true
    },
    paymentScreenshot: {
        type: String,
        default: null // "private" for new receipts, a path on legacy orders
    },
    receiptData: { type: Buffer, select: false },
    checkoutKey: { type: String, select: false, unique: true, sparse: true },
    shippingAddress: {
        name: { type: String, required: true },
        addressLine1: { type: String, required: true },
        addressLine2: { type: String },
        city: { type: String, required: true },
        state: { type: String },
        zipCode: { type: String },
        country: { type: String, default: "Pakistan" },
        phone: { type: String, required: true }
    },
    courier: {
        name: { type: String, maxlength: 80 },
        trackingNumber: { type: String, maxlength: 100 },
        shippedAt: Date
    },
    returnRequest: {
        type: { type: String, enum: ["Refund","Exchange"] },
        reason: { type: String, maxlength: 1000 },
        lines: [{ itemId: { type: mongoose.Schema.Types.ObjectId, required: true }, quantity: { type: Number, required: true, min: 1 } }],
        status: { type: String, enum: ["Requested","Approved","Received","Refunded","Rejected","Exchanged"] },
        requestedAt: Date,
        resolvedAt: Date,
        refundAmount: { type: Number, min: 0 },
        resolutionReference: { type: String, maxlength: 500, select: false },
        restockedAt: Date,
        history: [{
            status: { type: String, required: true },
            at: Date,
            adminId: { type: mongoose.Schema.Types.ObjectId, select: false },
            note: { type: String, maxlength: 500 }
        }]
    },
    paymentVerifiedAt: Date,
    paymentCollectedAt: Date,
    history: [{
        status: { type: String, enum: ['Pending','Confirmed','Shipped','Delivered','Cancelled'], required: true },
        at: { type: Date, default: Date.now },
        adminId: { type: mongoose.Schema.Types.ObjectId, select: false }
    }],
    orderDate: {
        type: Date,
        default: Date.now
    },
    status: {
        type: String,
        enum: ['Pending', 'Confirmed', 'Shipped', 'Delivered', 'Cancelled'],
        default: 'Pending'
    }
});

orderSchema.index({ userId: 1, orderDate: -1 });
orderSchema.index({ status: 1 });
orderSchema.index({ status: 1, orderDate: -1 });
orderSchema.index({ orderDate: -1 });
orderSchema.index({ 'returnRequest.status': 1, 'returnRequest.requestedAt': -1 });

module.exports = mongoose.model('Order', orderSchema);

