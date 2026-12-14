const mongoose = require('mongoose');

const classificationSchema = new mongoose.Schema(Object.fromEntries(
    ['level', 'className', 'stream', 'streamOther', 'course', 'courseOther', 'year', 'board', 'subject', 'itemType', 'itemOther']
        .map(key => [key, { type: String, trim: true, maxlength: 100 }])
), { _id: false });

const productSchema = new mongoose.Schema(
    {
        title: { type: String, required: true, trim: true },
        category: { type: String, required: true }, // books / notes / calculators / stationery ...
        classification: { type: classificationSchema, default: () => ({}) },
        condition: { type: String, required: true }, // new / like-new / good / fair
        type: { type: String, enum: ['sell', 'rent', 'donate', 'free'], default: 'sell' },
        price: { type: Number, default: 0, min: 0 },
        originalPrice: { type: Number, default: 0, min: 0 },
        rentalTerm: { type: String, enum: ['', 'week', 'semester'], default: '' },
        description: { type: String, default: '' },
        location: { type: String, required: true },
        // Pickup address and PIN are private: they are visible only to the seller and CIRVIO staff.
        pickupAddress: { type: String, default: '', trim: true, maxlength: 500 },
        pickupAddressId: { type: mongoose.Schema.Types.ObjectId, ref: 'Address', default: null },
        pickupPinCode: { type: String, default: '', trim: true, maxlength: 6 },
        pickupLatitude: { type: Number, default: null },
        pickupLongitude: { type: Number, default: null },
        // Kept temporarily so older records can still be read. New listings use pickupPinCode.
        deliveryCity: { type: String, default: '', trim: true, maxlength: 100 },
        shippingWeightKg: { type: Number, default: 0.5, min: 0.05, max: 50 },
        college: { type: String, default: '' },
        images: [{ type: String }], // base64 data URLs stored with the listing

        seller: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },

        status: {
            type: String,
            enum: ['pending', 'approved', 'rejected', 'sold'],
            default: 'pending'
        },
        rejectReason: { type: String, default: '' },
        decidedAt: { type: Date },
        reviewViewedAt: { type: Date },
        reviewViewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        reviewRevision: { type: Number, default: 0, min: 0 },
        decisionRevision: { type: Number, default: 0, min: 0 },
        selectedOrder: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
        selectedBuyer: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        buyerSelectedAt: { type: Date },

        views: { type: Number, default: 0 }
    },
    { timestamps: true }
);

productSchema.index({ title: 'text', description: 'text', category: 'text' });

module.exports = mongoose.model('Product', productSchema);
