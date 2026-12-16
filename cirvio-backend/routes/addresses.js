const express = require('express');
const mongoose = require('mongoose');
const Address = require('../models/Address');
const User = require('../models/User');
const { protect } = require('../middleware/auth');

const router = express.Router();
const TYPES = new Set(['home', 'office', 'other', 'business', 'pickup', 'return', 'receiving']);
const KINDS = new Set(['buyer', 'seller']);
const PIN_SOURCES = new Set(['gps_suggestion', 'geocoding_suggestion', 'manual_entry', 'verified_manual']);
const clean = (value, max = 180) => String(value || '').trim().replace(/\s+/g, ' ').slice(0, max);
function coordinate(value, min, max) { const n = Number(value); return Number.isFinite(n) && n >= min && n <= max ? n : null; }
function asText(address = {}) { return [address.buildingName, address.unit, address.line1, address.line2, address.landmark, address.city, address.district, address.state, address.pinCode, address.country].filter(Boolean).join(', '); }
function normalise(input = {}, existing = null) {
    const kind = KINDS.has(input.kind) ? input.kind : (existing?.kind || 'buyer');
    const addressType = TYPES.has(input.addressType) ? input.addressType : (existing?.addressType || (kind === 'seller' ? 'pickup' : 'home'));
    const pinCode = clean(input.pinCode, 6);
    if (!/^\d{6}$/.test(pinCode)) throw Object.assign(new Error('Enter a valid 6-digit PIN code'), { status: 400 });
    const latitude = coordinate(input.latitude, -90, 90); const longitude = coordinate(input.longitude, -180, 180);
    if (latitude === null || longitude === null) throw Object.assign(new Error('Choose an exact location on the map before saving this address'), { status: 400 });
    const phone = clean(input.phone, 20);
    if (phone && !/^[+\d][\d\s-]{6,19}$/.test(phone)) throw Object.assign(new Error('Enter a valid contact phone number'), { status: 400 });
    if (clean(input.line1).length < 5 || !clean(input.city, 100) || !clean(input.state, 100)) throw Object.assign(new Error('Enter building or street, city, state and PIN code'), { status: 400 });
    const requestedSource = PIN_SOURCES.has(input.pinCodeSource) ? input.pinCodeSource : 'manual_entry';
    const preserveVerifiedPin = existing?.pinCodeVerified && existing.pinCode && existing.pinCode !== pinCode && requestedSource !== 'verified_manual';
    const source = preserveVerifiedPin ? existing.pinCodeSource : requestedSource;
    const result = {
        kind, label: clean(input.label || existing?.label || (addressType === 'office' ? 'Office' : addressType === 'pickup' ? 'Pickup' : 'Home'), 60), addressType,
        fullName: clean(input.fullName, 120), phone, businessName: clean(input.businessName, 160), buildingName: clean(input.buildingName, 160), unit: clean(input.unit, 80), floor: clean(input.floor, 40),
        line1: clean(input.line1), line2: clean(input.line2), landmark: clean(input.landmark, 120), city: clean(input.city, 100), district: clean(input.district, 100), state: clean(input.state, 100), country: clean(input.country || 'India', 80),
        pinCode: preserveVerifiedPin ? existing.pinCode : pinCode, pinCodeSource: source, pinCodeVerified: requestedSource === 'verified_manual' || Boolean(input.pinCodeVerified),
        latitude, longitude, formattedAddress: clean(input.formattedAddress, 700) || asText({ ...input, pinCode: preserveVerifiedPin ? existing.pinCode : pinCode }),
        placeId: clean(input.placeId, 220), nearbyLocation: clean(input.nearbyLocation, 160), deliveryInstructions: clean(input.deliveryInstructions, 500),
        verificationStatus: input.verificationStatus === 'verified' ? 'verified' : (existing?.verificationStatus || 'pending')
    };
    if (result.pinCodeVerified) result.pinCodeVerifiedAt = existing?.pinCodeVerifiedAt || new Date();
    return result;
}
async function syncLegacyDefault(userId, address) {
    const deliveryAddress = {
        buildingName: address.buildingName, line1: address.line1, line2: address.line2, landmark: address.landmark, city: address.city, district: address.district, state: address.state, country: address.country,
        pinCode: address.pinCode, pinCodeSource: address.pinCodeSource, pinCodeVerified: address.pinCodeVerified, pinCodeVerifiedAt: address.pinCodeVerifiedAt || null, latitude: address.latitude, longitude: address.longitude, geocodedAt: new Date()
    };
    await User.findByIdAndUpdate(userId, { $set: { deliveryAddress, city: address.city } });
}
async function makeDefault(address) {
    await Address.updateMany({ owner: address.owner, kind: address.kind, _id: { $ne: address._id } }, { $set: { isDefault: false } });
    address.isDefault = true; await address.save(); await syncLegacyDefault(address.owner, address);
    return address;
}

router.get('/', protect, async (req, res, next) => { try {
    const filter = { owner: req.user._id }; if (req.query.kind && KINDS.has(req.query.kind)) filter.kind = req.query.kind;
    const addresses = await Address.find(filter).sort({ isDefault: -1, updatedAt: -1 }).lean();
    res.json({ addresses });
} catch (error) { next(error); } });
router.post('/validate', protect, async (req, res) => { try { res.json({ address: normalise(req.body), valid: true }); } catch (error) { res.status(error.status || 400).json({ message: error.message }); } });
router.post('/serviceability', protect, async (req, res) => {
    const pinCode = clean(req.body.pinCode, 6); const latitude = coordinate(req.body.latitude, -90, 90); const longitude = coordinate(req.body.longitude, -180, 180);
    if (!/^\d{6}$/.test(pinCode) || latitude === null || longitude === null) return res.status(400).json({ message: 'Enter a valid PIN code and exact map location' });
    res.json({ serviceable: true, pinCode, message: 'This location can be used to request a delivery quote.' });
});
router.post('/', protect, async (req, res, next) => { try {
    const address = new Address({ owner: req.user._id, ...normalise(req.body) }); await address.save();
    const count = await Address.countDocuments({ owner: req.user._id, kind: address.kind });
    if (req.body.isDefault === true || count === 1) await makeDefault(address);
    res.status(201).json({ address });
} catch (error) { if (error.status) return res.status(error.status).json({ message: error.message }); next(error); } });
router.get('/:id', protect, async (req, res, next) => { try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ message: 'Address not found' });
    const address = await Address.findOne({ _id: req.params.id, owner: req.user._id }); if (!address) return res.status(404).json({ message: 'Address not found' }); res.json({ address });
} catch (error) { next(error); } });
router.put('/:id', protect, async (req, res, next) => { try {
    const address = await Address.findOne({ _id: req.params.id, owner: req.user._id }); if (!address) return res.status(404).json({ message: 'Address not found' });
    Object.assign(address, normalise({ ...address.toObject(), ...req.body }, address)); await address.save(); if (address.isDefault) await syncLegacyDefault(req.user._id, address); res.json({ address });
} catch (error) { if (error.status) return res.status(error.status).json({ message: error.message }); next(error); } });
router.delete('/:id', protect, async (req, res, next) => { try {
    const address = await Address.findOne({ _id: req.params.id, owner: req.user._id }); if (!address) return res.status(404).json({ message: 'Address not found' });
    const wasDefault = address.isDefault; await address.deleteOne();
    if (wasDefault) { const replacement = await Address.findOne({ owner: req.user._id, kind: address.kind }).sort({ updatedAt: -1 }); if (replacement) await makeDefault(replacement); }
    res.json({ ok: true });
} catch (error) { next(error); } });
router.post('/:id/set-default', protect, async (req, res, next) => { try {
    const address = await Address.findOne({ _id: req.params.id, owner: req.user._id }); if (!address) return res.status(404).json({ message: 'Address not found' });
    await makeDefault(address); res.json({ address });
} catch (error) { next(error); } });

module.exports = router;
