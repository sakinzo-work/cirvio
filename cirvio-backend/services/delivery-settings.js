const DeliverySettings = require('../models/DeliverySettings');
const mongoose = require('mongoose');

const DEFAULT_RULES = Object.freeze({
    localRates: [{ upToKm: 2, fee: 49 }, { upToKm: 5, fee: 69 }, { upToKm: 8, fee: 89 }, { upToKm: 12, fee: 119 }, { upToKm: 15, fee: 149 }],
    courierRates: [{ upToKg: 0.5, fee: 69 }, { upToKg: 1, fee: 99 }, { upToKg: 2, fee: 139 }, { upToKg: 5, fee: 199 }],
    courierHandlingFee: 30, midOrderDiscount: 30, midOrderThreshold: 500, freeDeliveryThreshold: 1000, freeDeliveryMaxWeightKg: 2, maximumServiceableDistanceKm: 500, rounding: 'two-decimal'
});
function positive(value, fallback) { const n = Number(value); return Number.isFinite(n) && n >= 0 ? n : fallback; }
function cleanSlabs(value, key) { const rows = Array.isArray(value) ? value.map(row => ({ [key]: Number(row?.[key]), fee: Number(row?.fee) })).filter(row => Number.isFinite(row[key]) && row[key] > 0 && Number.isFinite(row.fee) && row.fee >= 0).sort((a, b) => a[key] - b[key]) : []; return rows.length ? rows : null; }
function normaliseRules(source = {}) {
    return {
        localRates: cleanSlabs(source.localRates, 'upToKm') || DEFAULT_RULES.localRates,
        courierRates: cleanSlabs(source.courierRates, 'upToKg') || DEFAULT_RULES.courierRates,
        courierHandlingFee: positive(source.courierHandlingFee, DEFAULT_RULES.courierHandlingFee), midOrderDiscount: positive(source.midOrderDiscount, DEFAULT_RULES.midOrderDiscount),
        midOrderThreshold: positive(source.midOrderThreshold, DEFAULT_RULES.midOrderThreshold), freeDeliveryThreshold: positive(source.freeDeliveryThreshold, DEFAULT_RULES.freeDeliveryThreshold),
        freeDeliveryMaxWeightKg: positive(source.freeDeliveryMaxWeightKg, DEFAULT_RULES.freeDeliveryMaxWeightKg), maximumServiceableDistanceKm: Math.max(1, positive(source.maximumServiceableDistanceKm, DEFAULT_RULES.maximumServiceableDistanceKm)),
        rounding: source.rounding === 'nearest-rupee' ? 'nearest-rupee' : 'two-decimal'
    };
}
async function getDeliveryRules() {
    // Checkout still has safe default rules during a database reconnection. This
    // also keeps route calculation deterministic in offline integration tests.
    if (mongoose.connection.readyState !== 1) return normaliseRules(DEFAULT_RULES);
    const settings = await DeliverySettings.findOne({ key: 'default' }).lean(); return normaliseRules(settings || {});
}
async function saveDeliveryRules(input = {}) { const rules = normaliseRules(input); const settings = await DeliverySettings.findOneAndUpdate({ key: 'default' }, { $set: rules, $setOnInsert: { key: 'default' } }, { new: true, upsert: true, setDefaultsOnInsert: true }).lean(); return normaliseRules(settings); }

module.exports = { DEFAULT_RULES, normaliseRules, getDeliveryRules, saveDeliveryRules };
