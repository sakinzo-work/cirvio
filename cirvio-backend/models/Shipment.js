const mongoose = require('mongoose');

const shipmentSchema = new mongoose.Schema({
    direction: { type: String, enum: ['inbound', 'outbound'], required: true, index: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null, index: true },
    warehouse: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', default: null },
    seller: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    buyer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    pickupSnapshot: { address: String, pinCode: String, latitude: Number, longitude: Number },
    deliverySnapshot: { address: String, pinCode: String, latitude: Number, longitude: Number },
    routeDistanceKm: { type: Number, default: 0 },
    routeEstimated: { type: Boolean, default: false },
    routeDurationSeconds: { type: Number, default: null },
    routingProvider: { type: String, default: '' },
    routeCalculatedAt: { type: Date, default: null },
    shipmentWeightKg: { type: Number, min: 0.05, default: 0.5 },
    rateSnapshot: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    estimatedCost: { type: Number, default: null },
    actualCourierCost: { type: Number, default: null },
    handlingFee: { type: Number, default: 0 },
    deliveryAmountCollected: { type: Number, default: 0 },
    deliveryDiscount: { type: Number, default: 0 },
    finalCharge: { type: Number, default: null },
    calculationStatus: { type: String, enum: ['calculated', 'needs-courier-quote'], default: 'calculated' },
    shipmentStatus: { type: String, enum: ['pending', 'packed', 'picked-up', 'in-transit', 'delivered', 'returned', 'cancelled'], default: 'pending' },
    courier: { type: String, trim: true, maxlength: 120, default: '' },
    trackingId: { type: String, trim: true, maxlength: 120, default: '' }
}, { timestamps: true });

shipmentSchema.index({ order: 1, seller: 1, direction: 1 }, { unique: true, partialFilterExpression: { direction: 'outbound', order: { $type: 'objectId' } } });

module.exports = mongoose.model('Shipment', shipmentSchema);
