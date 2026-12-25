const mongoose = require('mongoose');

const addressSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    kind: { type: String, enum: ['buyer', 'seller'], default: 'buyer', index: true },
    label: { type: String, trim: true, maxlength: 60, default: 'Home' },
    addressType: { type: String, enum: ['home', 'office', 'other', 'business', 'pickup', 'return', 'receiving'], default: 'home' },
    fullName: { type: String, trim: true, maxlength: 120, default: '' },
    phone: { type: String, trim: true, maxlength: 20, default: '' },
    businessName: { type: String, trim: true, maxlength: 160, default: '' },
    buildingName: { type: String, trim: true, maxlength: 160, default: '' },
    unit: { type: String, trim: true, maxlength: 80, default: '' },
    floor: { type: String, trim: true, maxlength: 40, default: '' },
    line1: { type: String, trim: true, maxlength: 180, required: true },
    line2: { type: String, trim: true, maxlength: 180, default: '' },
    landmark: { type: String, trim: true, maxlength: 120, default: '' },
    city: { type: String, trim: true, maxlength: 100, required: true },
    district: { type: String, trim: true, maxlength: 100, default: '' },
    state: { type: String, trim: true, maxlength: 100, required: true },
    country: { type: String, trim: true, maxlength: 80, default: 'India' },
    pinCode: { type: String, trim: true, match: /^\d{6}$/, required: true },
    pinCodeSource: { type: String, enum: ['gps_suggestion', 'geocoding_suggestion', 'manual_entry', 'verified_manual'], default: 'manual_entry' },
    pinCodeVerified: { type: Boolean, default: false },
    pinCodeVerifiedAt: { type: Date, default: null },
    // A typed address can be saved before the user chooses an exact pin.
    // Route and delivery-quote endpoints still require both coordinates.
    latitude: { type: Number, min: -90, max: 90, default: null },
    longitude: { type: Number, min: -180, max: 180, default: null },
    formattedAddress: { type: String, trim: true, maxlength: 700, default: '' },
    placeId: { type: String, trim: true, maxlength: 220, default: '' },
    nearbyLocation: { type: String, trim: true, maxlength: 160, default: '' },
    deliveryInstructions: { type: String, trim: true, maxlength: 500, default: '' },
    verificationStatus: { type: String, enum: ['pending', 'verified', 'needs-review'], default: 'pending' },
    isDefault: { type: Boolean, default: false, index: true }
}, { timestamps: true });

addressSchema.index({ owner: 1, kind: 1, isDefault: 1 });

module.exports = mongoose.model('Address', addressSchema);
