const mongoose = require('mongoose');

/* One order can hold items from multiple sellers (like a cart checkout).
   Each item snapshots product + seller + price so admin can always see
   "kis user ne kiska product khareeda" even if the product is edited later. */
const orderItemSchema = new mongoose.Schema(
    {
        product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
        seller: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        title: { type: String, required: true },
        price: { type: Number, required: true },
        qty: { type: Number, default: 1, min: 1 },
        img: { type: String, default: '' },
        shippingWeightKg: { type: Number, default: 0.5, min: 0.05 },
        sourcePinCode: { type: String, default: '' },
        // Private pickup snapshot, used only for route calculation and staff operations.
        sourcePickupAddress: { type: String, default: '' },
        // Exact seller pin snapshot. It is never returned to a buyer.
        sourcePickupLatitude: { type: Number, default: null },
        sourcePickupLongitude: { type: Number, default: null }
    },
    { _id: false }
);

const orderSchema = new mongoose.Schema(
    {
        buyer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        notificationPending: { type: Boolean, default: false, select: false },
        items: { type: [orderItemSchema], required: true },
        // totalAmount remains the item subtotal for backwards-compatible reporting.
        totalAmount: { type: Number, required: true },
        grandTotal: { type: Number, default: null },
        delivery: {
            type: { type: String, enum: ['local', 'courier'], default: 'courier' },
            quoteStatus: { type: String, enum: ['calculated', 'needs-courier-quote'], default: 'calculated' },
            deliveryPinCode: { type: String, default: '' },
            destinationLatitude: { type: Number, default: null },
            destinationLongitude: { type: Number, default: null },
            originPinCodes: [{ type: String }],
            shipmentWeightKg: { type: Number, default: 0 },
            routeDistanceKm: { type: Number, default: 0 },
            routeEstimated: { type: Boolean, default: false },
            routeDurationSeconds: { type: Number, default: null },
            routingProvider: { type: String, default: '' },
            segments: [{
                seller: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
                type: { type: String, enum: ['local', 'courier'], default: 'courier' },
                quoteStatus: { type: String, enum: ['calculated', 'needs-courier-quote'], default: 'calculated' },
                routeDistanceKm: { type: Number, default: 0 },
                routeEstimated: { type: Boolean, default: false },
                routeDurationSeconds: { type: Number, default: null },
                routingProvider: { type: String, default: '' },
                shipmentWeightKg: { type: Number, default: 0 },
                baseFee: { type: Number, default: null },
                handlingFee: { type: Number, default: 0 },
                actualCourierRate: { type: Number, default: null },
                deliveryDiscount: { type: Number, default: 0 },
                finalFee: { type: Number, default: null }
            }],
            baseFee: { type: Number, default: null },
            handlingFee: { type: Number, default: 0 },
            actualCourierRate: { type: Number, default: null },
            deliveryDiscount: { type: Number, default: 0 },
            finalFee: { type: Number, default: null },
            customerMessage: { type: String, default: '' },
            calculatedAt: { type: Date }
        },
        status: {
            type: String,
            enum: ['placed', 'confirmed', 'shipped', 'delivered', 'cancelled'],
            default: 'placed'
        },
        paymentStatus: {
            type: String,
            enum: ['pending', 'collected', 'failed', 'refunded'],
            default: 'pending'
        },
        paymentMode: {
            type: String,
            enum: ['manual', 'cash', 'upi', 'bank-transfer', 'other'],
            default: 'manual'
        },
        paymentReference: { type: String, default: '', trim: true },
        dispatchStatus: {
            type: String,
            enum: ['not-dispatched', 'packed', 'picked-up', 'in-transit', 'delivered', 'returned'],
            default: 'not-dispatched'
        },
        dispatchMode: {
            type: String,
            enum: ['pending', 'cirvio-runner', 'seller-drop', 'buyer-pickup', 'courier', 'other'],
            default: 'pending'
        },
        trackingId: { type: String, default: '', trim: true },
        dispatchPartner: { type: String, default: '', trim: true },
        dispatchDate: { type: Date },
        deliveredAt: { type: Date },
        // The OTPs are encrypted so a code can be shown only to the assigned buyer/seller.
        pickupOtpHash: { type: String, default: '', select: false },
        pickupOtpCipher: { type: String, default: '', select: false },
        pickupOtpExpiresAt: { type: Date },
        pickupOtpVerifiedAt: { type: Date },
        pickupOtpAttempts: { type: Number, default: 0, min: 0 },
        deliveryOtpHash: { type: String, default: '', select: false },
        deliveryOtpCipher: { type: String, default: '', select: false },
        deliveryOtpExpiresAt: { type: Date },
        deliveryOtpVerifiedAt: { type: Date },
        deliveryOtpAttempts: { type: Number, default: 0, min: 0 },
        adminNotes: { type: String, default: '', trim: true, maxlength: 3000 },
        lastUpdatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        deliveryAddress: { type: String, default: '', trim: true }
    },
    { timestamps: true }
);

orderSchema.index({ notificationPending: 1, createdAt: 1 });

module.exports = mongoose.model('Order', orderSchema);
