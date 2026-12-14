const mongoose = require('mongoose');

const deliverySettingsSchema = new mongoose.Schema({
    key: { type: String, default: 'default', unique: true },
    localRates: { type: [{ upToKm: Number, fee: Number }], default: () => ([{ upToKm: 2, fee: 49 }, { upToKm: 5, fee: 69 }, { upToKm: 8, fee: 89 }, { upToKm: 12, fee: 119 }, { upToKm: 15, fee: 149 }]) },
    courierRates: { type: [{ upToKg: Number, fee: Number }], default: () => ([{ upToKg: 0.5, fee: 69 }, { upToKg: 1, fee: 99 }, { upToKg: 2, fee: 139 }, { upToKg: 5, fee: 199 }]) },
    courierHandlingFee: { type: Number, min: 0, default: 30 },
    midOrderDiscount: { type: Number, min: 0, default: 30 },
    midOrderThreshold: { type: Number, min: 0, default: 500 },
    freeDeliveryThreshold: { type: Number, min: 0, default: 1000 },
    freeDeliveryMaxWeightKg: { type: Number, min: 0, default: 2 },
    maximumServiceableDistanceKm: { type: Number, min: 1, default: 500 },
    rounding: { type: String, enum: ['nearest-rupee', 'two-decimal'], default: 'two-decimal' }
}, { timestamps: true });

module.exports = mongoose.model('DeliverySettings', deliverySettingsSchema);
