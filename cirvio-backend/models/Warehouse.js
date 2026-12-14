const mongoose = require('mongoose');

const warehouseSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true, maxlength: 160 },
    contactPerson: { type: String, trim: true, maxlength: 120, default: '' },
    phone: { type: String, trim: true, maxlength: 20, default: '' },
    buildingName: { type: String, trim: true, maxlength: 160, default: '' },
    unit: { type: String, trim: true, maxlength: 80, default: '' },
    floor: { type: String, trim: true, maxlength: 40, default: '' },
    line1: { type: String, required: true, trim: true, maxlength: 180 },
    line2: { type: String, trim: true, maxlength: 180, default: '' },
    landmark: { type: String, trim: true, maxlength: 120, default: '' },
    city: { type: String, required: true, trim: true, maxlength: 100 },
    district: { type: String, trim: true, maxlength: 100, default: '' },
    state: { type: String, required: true, trim: true, maxlength: 100 },
    country: { type: String, trim: true, maxlength: 80, default: 'India' },
    pinCode: { type: String, required: true, trim: true, match: /^\d{6}$/ },
    latitude: { type: Number, min: -90, max: 90, required: true },
    longitude: { type: Number, min: -180, max: 180, required: true },
    formattedAddress: { type: String, trim: true, maxlength: 700, default: '' },
    verificationStatus: { type: String, enum: ['pending', 'verified', 'needs-review'], default: 'pending' },
    isDefault: { type: Boolean, default: false, index: true }
}, { timestamps: true });

module.exports = mongoose.model('Warehouse', warehouseSchema);
