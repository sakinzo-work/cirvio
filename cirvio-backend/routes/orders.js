const express = require('express');
const Product = require('../models/Product');
const Order = require('../models/Order');
const User = require('../models/User');
const { protect } = require('../middleware/auth');
const mongoose = require('mongoose');
const listingNotifications = require('../services/listing-notifications');
const { createOtp, readOtp } = require('../services/order-otp');
const { calculateDelivery } = require('../services/delivery-pricing');
const { routeDetails } = require('../services/delivery-distance');
const { getDeliveryRules } = require('../services/delivery-settings');
const Shipment = require('../models/Shipment');

const router = express.Router();

function orderObject(order) { return order.toObject ? order.toObject() : order; }
function positiveWeight(value) {
    const weight = Number(value);
    return Number.isFinite(weight) && weight >= 0.05 && weight <= 50 ? weight : 0.5;
}
function pinForProduct(product) { return String(product.pickupPinCode || '').trim(); }
function pickupAddressForProduct(product) { return String(product.pickupAddress || product.location || '').trim(); }
function deliveryAddressText(address = {}) {
    return [address.buildingName, address.line1, address.line2, address.landmark, address.city, address.state]
        .filter(Boolean).join(', ').trim();
}
function validPinCode(value) { return /^\d{6}$/.test(String(value || '').trim()); }
function exactCoordinates(latitude, longitude) {
    if (latitude === null || latitude === undefined || String(latitude).trim() === '' || longitude === null || longitude === undefined || String(longitude).trim() === '') return null;
    const lat = Number(latitude); const lon = Number(longitude);
    return Number.isFinite(lat) && lat >= -90 && lat <= 90 && Number.isFinite(lon) && lon >= -180 && lon <= 180
        ? { latitude: lat, longitude: lon } : null;
}
async function pickupSnapshot(product) {
    const listingAddress = pickupAddressForProduct(product);
    const listingPinCode = pinForProduct(product);
    const listingPoint = exactCoordinates(product.pickupLatitude, product.pickupLongitude);
    // New listings always save their own pickup point. Older approved listings
    // may predate that field, so use the seller's saved delivery address instead
    // of blocking checkout and delivery-charge calculation.
    if (listingAddress.length >= 8 && validPinCode(listingPinCode)) {
        return { address: listingAddress, pinCode: listingPinCode, ...(listingPoint || {}) };
    }
    const seller = await User.findById(product.seller).select('deliveryAddress').lean();
    const saved = seller?.deliveryAddress || {};
    const savedPoint = exactCoordinates(saved.latitude, saved.longitude);
    return {
        address: listingAddress.length >= 8 ? listingAddress : deliveryAddressText(saved),
        pinCode: validPinCode(listingPinCode) ? listingPinCode : String(saved.pinCode || '').trim(),
        ...(listingPoint || savedPoint || {})
    };
}
function requestedDelivery(body = {}) {
    const delivery = body.delivery && typeof body.delivery === 'object' ? body.delivery : {};
    const point = exactCoordinates(delivery.latitude, delivery.longitude);
    return {
        address: String(delivery.address ?? body.deliveryAddress ?? '').trim(),
        pinCode: String(delivery.pinCode ?? body.deliveryPinCode ?? '').trim(),
        ...(point || {})
    };
}
function savedDeliveryAddress(user = {}) {
    const address = user.deliveryAddress || {};
    const line = [address.buildingName, address.line1, address.line2, address.landmark, address.city, address.state].filter(Boolean).join(', ');
    return { address: line, pinCode: String(address.pinCode || '').trim(), latitude: address.latitude, longitude: address.longitude };
}
function hasExactDeliveryAddress(delivery = {}) {
    return String(delivery.address || '').trim().length >= 8 && validPinCode(delivery.pinCode) && Boolean(exactCoordinates(delivery.latitude, delivery.longitude));
}
function orderDeliveryAddress(body, user) {
    const requested = requestedDelivery(body);
    const rawDelivery = body?.delivery && typeof body.delivery === 'object' ? body.delivery : {};
    const requestIncludesMapPin = Object.prototype.hasOwnProperty.call(rawDelivery, 'latitude') || Object.prototype.hasOwnProperty.call(rawDelivery, 'longitude');
    if (requestIncludesMapPin) {
        if (!hasExactDeliveryAddress(requested)) throw Object.assign(new Error('Choose a complete delivery address, 6-digit PIN code and exact map pin before continuing'), { status: 400 });
        return requested;
    }
    const saved = savedDeliveryAddress(user);
    if (!hasExactDeliveryAddress(saved)) throw Object.assign(new Error('Choose your exact delivery pin, then save your complete address and PIN code before continuing'), { status: 400 });
    return saved;
}
async function priceQuote(orderItems, delivery) {
    if (!delivery.address || delivery.address.length < 8) throw Object.assign(new Error('Enter a complete delivery address with area and landmark'), { status: 400 });
    const shipments = new Map();
    orderItems.forEach(item => {
        const key = String(item.seller);
        const current = shipments.get(key) || { seller: item.seller, pickupAddress: item.sourcePickupAddress, pickupPinCode: item.sourcePinCode, pickupLatitude: item.sourcePickupLatitude, pickupLongitude: item.sourcePickupLongitude, shipmentWeightKg: 0 };
        current.shipmentWeightKg += positiveWeight(item.shippingWeightKg) * Number(item.qty || 1);
        shipments.set(key, current);
    });
    const routeSegments = await Promise.all([...shipments.values()].map(async shipment => {
        if (!shipment.pickupAddress || shipment.pickupAddress.length < 8) throw Object.assign(new Error('This listing needs a complete seller pickup address before it can be ordered'), { status: 400 });
        if (!/^\d{6}$/.test(shipment.pickupPinCode || '')) throw Object.assign(new Error('This listing needs a seller pickup PIN code before it can be ordered'), { status: 400 });
        const route = await routeDetails({
            originAddress: shipment.pickupAddress, originPinCode: shipment.pickupPinCode,
            destinationAddress: delivery.address, destinationPinCode: delivery.pinCode,
            originLatitude: shipment.pickupLatitude, originLongitude: shipment.pickupLongitude,
            destinationLatitude: delivery.latitude, destinationLongitude: delivery.longitude
        });
        return { seller: shipment.seller, shipmentWeightKg: shipment.shipmentWeightKg, distanceKm: route.distanceKm, routeEstimated: Boolean(route.estimated), routeDurationSeconds: route.durationSeconds || null, routingProvider: route.provider || '' };
    }));
    const rules = await getDeliveryRules();
    const quote = calculateDelivery({
        subtotal: orderItems.reduce((total, item) => total + Number(item.price || 0) * Number(item.qty || 1), 0),
        shipmentWeightKg: orderItems.reduce((total, item) => total + positiveWeight(item.shippingWeightKg) * Number(item.qty || 1), 0),
        deliveryPinCode: delivery.pinCode,
        routeSegments, rules
    });
    const durations = routeSegments.map(segment => Number(segment.routeDurationSeconds)).filter(Number.isFinite);
    const providers = [...new Set(routeSegments.map(segment => String(segment.routingProvider || '')).filter(Boolean))];
    return { ...quote, destinationLatitude: delivery.latitude, destinationLongitude: delivery.longitude, routeDurationSeconds: durations.length ? durations.reduce((sum, duration) => sum + duration, 0) : null, routingProvider: providers.join(',') || '', rateSnapshot: rules };
}

async function createOutboundShipments(order, orderItems, deliveryInput, delivery) {
    // The production model is always available. This guard keeps the checkout
    // transaction testable with lightweight in-memory model adapters as well.
    if (typeof Shipment.findOneAndUpdate !== 'function' || mongoose.connection.readyState !== 1) return;
    const perSeller = new Map();
    orderItems.forEach(item => {
        const sellerId = String(item.seller);
        const current = perSeller.get(sellerId) || { seller: item.seller, item, weight: 0 };
        current.weight += positiveWeight(item.shippingWeightKg) * Number(item.qty || 1);
        perSeller.set(sellerId, current);
    });
    const writes = [...perSeller.values()].map(async group => {
        const segment = (delivery.segments || []).find(value => String(value.seller) === String(group.seller)) || {};
        const item = group.item;
        return Shipment.findOneAndUpdate(
            { direction: 'outbound', order: order._id, seller: group.seller },
            { $setOnInsert: {
                direction: 'outbound', order: order._id, seller: group.seller, buyer: order.buyer,
                pickupSnapshot: { address: item.sourcePickupAddress, pinCode: item.sourcePinCode, latitude: item.sourcePickupLatitude, longitude: item.sourcePickupLongitude },
                deliverySnapshot: { address: deliveryInput.address, pinCode: deliveryInput.pinCode, latitude: deliveryInput.latitude, longitude: deliveryInput.longitude },
                routeDistanceKm: segment.routeDistanceKm || 0, routeEstimated: Boolean(segment.routeEstimated), routeDurationSeconds: segment.routeDurationSeconds || null, routingProvider: segment.routingProvider || '', routeCalculatedAt: delivery.calculatedAt || new Date(), shipmentWeightKg: group.weight,
                rateSnapshot: { rules: delivery.rateSnapshot, segment }, estimatedCost: segment.baseFee, handlingFee: segment.handlingFee || 0,
                deliveryAmountCollected: segment.finalFee || 0, deliveryDiscount: segment.deliveryDiscount || 0, finalCharge: segment.finalFee,
                calculationStatus: segment.quoteStatus || 'calculated', shipmentStatus: 'pending'
            } }, { upsert: true, new: true }
        );
    });
    await Promise.all(writes);
}

async function collectOrderItems(items, buyerId) {
    if (!Array.isArray(items) || items.length === 0) throw Object.assign(new Error('Cart is empty'), { status: 400 });
    if (items.length > 50) throw Object.assign(new Error('An order can contain at most 50 listings'), { status: 400 });
    const orderItems = [];
    const seen = new Set();
    for (const line of items) {
        if (!line?.productId || !mongoose.Types.ObjectId.isValid(line.productId)) throw Object.assign(new Error('Choose a valid listing'), { status: 400 });
        const key = String(line.productId);
        if (seen.has(key)) throw Object.assign(new Error('Each listing can appear only once in an order'), { status: 400 });
        seen.add(key);
        if (line.qty !== undefined && Number(line.qty) !== 1) throw Object.assign(new Error('Each listing has one available copy'), { status: 400 });
        const product = await Product.findById(line.productId);
        if (!product) throw Object.assign(new Error(`Product ${line.productId} not found`), { status: 404 });
        if (product.status !== 'approved') throw Object.assign(new Error(`"${product.title}" is not available for purchase`), { status: 400 });
        if (product.type === 'rent') throw Object.assign(new Error(`"${product.title}" is available for rent. Contact the owner to arrange the rental.`), { status: 400 });
        if (String(product.seller) === String(buyerId)) throw Object.assign(new Error(`You can't buy your own listing "${product.title}"`), { status: 400 });
        const pickup = await pickupSnapshot(product);
        orderItems.push({
            product: product._id,
            seller: product.seller,
            title: product.title,
            price: product.price,
            qty: 1,
            img: product.images && product.images[0] ? product.images[0] : '',
            shippingWeightKg: positiveWeight(product.shippingWeightKg),
            sourcePinCode: pickup.pinCode,
            sourcePickupAddress: pickup.address,
            sourcePickupLatitude: pickup.latitude ?? null,
            sourcePickupLongitude: pickup.longitude ?? null
        });
    }
    return orderItems;
}

function otpState(order, stage, { revealCode = false } = {}) {
    const prefix = stage === 'pickup' ? 'pickupOtp' : 'deliveryOtp';
    const hash = order[`${prefix}Hash`];
    const expiresAt = order[`${prefix}ExpiresAt`];
    const verifiedAt = order[`${prefix}VerifiedAt`];
    const expired = expiresAt ? new Date(expiresAt).getTime() < Date.now() : false;
    const state = {
        required: Boolean(hash), verified: Boolean(verifiedAt), verifiedAt: verifiedAt || null,
        expiresAt: expiresAt || null, expired,
        attemptsRemaining: hash ? Math.max(0, 5 - Number(order[`${prefix}Attempts`] || 0)) : 0
    };
    if (revealCode && state.required && !state.verified && !state.expired) state.code = readOtp(order[`${prefix}Cipher`]);
    return state;
}

function sellerDeliveryView(delivery, sellerId) {
    const segment = (delivery?.segments || []).find(item => String(item.seller?._id || item.seller) === String(sellerId));
    if (!segment) return null;
    return {
        type: segment.type, quoteStatus: segment.quoteStatus, routeDistanceKm: segment.routeDistanceKm,
        shipmentWeightKg: segment.shipmentWeightKg, baseFee: segment.baseFee, handlingFee: segment.handlingFee,
        deliveryDiscount: segment.deliveryDiscount, finalFee: segment.finalFee
    };
}

function safeSellingOrder(order, sellerId) {
    const obj = orderObject(order);
    const buyer = obj.buyer && typeof obj.buyer === 'object' ? { _id: obj.buyer._id, name: obj.buyer.name, college: obj.buyer.college } : obj.buyer;
    const items = obj.items.filter(item => String(item.seller?._id || item.seller) === String(sellerId));
    return {
        _id: obj._id, buyer, items, totalAmount: items.reduce((total, item) => total + item.price * item.qty, 0), status: obj.status,
        paymentStatus: obj.paymentStatus, dispatchStatus: obj.dispatchStatus, dispatchMode: obj.dispatchMode,
        trackingId: obj.trackingId, dispatchPartner: obj.dispatchPartner, createdAt: obj.createdAt, updatedAt: obj.updatedAt,
        delivery: sellerDeliveryView(obj.delivery, sellerId), pickupOtp: otpState(obj, 'pickup', { revealCode: true })
    };
}

function safeBuyerOrder(order) {
    const obj = orderObject(order);
    const { pickupOtpHash, pickupOtpCipher, pickupOtpAttempts, deliveryOtpHash, deliveryOtpCipher, deliveryOtpAttempts, items, ...safe } = obj;
    const delivery = { ...(obj.delivery || {}) };
    // A buyer can see their own delivery PIN but never seller pickup details or per-seller routes.
    delete delivery.originPinCodes;
    delete delivery.segments;
    const safeItems = (items || []).map(({ sourcePinCode, sourcePickupAddress, sourcePickupLatitude, sourcePickupLongitude, ...item }) => item);
    return { ...safe, items: safeItems, delivery, pickupOtp: otpState(obj, 'pickup'), deliveryOtp: otpState(obj, 'delivery', { revealCode: true }) };
}

// POST /api/orders/quote � server-side delivery preview. Product price and weight are always read from the database.
router.post('/quote', protect, async (req, res, next) => {
    try {
        const orderItems = await collectOrderItems(req.body.items, req.user._id);
        const delivery = orderDeliveryAddress(req.body, req.user);
        const quote = await priceQuote(orderItems, delivery);
        const subtotal = orderItems.reduce((total, item) => total + item.price * item.qty, 0);
        const buyerQuote = { ...quote }; delete buyerQuote.segments;
        res.json({ subtotal, delivery: buyerQuote, grandTotal: Number.isFinite(quote.finalFee) ? subtotal + quote.finalFee : null });
    } catch (error) {
        if (error.status || /delivery|shipment weight|route|address|pickup/i.test(error.message || '')) return res.status(error.status || 400).json({ message: error.message });
        next(error);
    }
});

// POST /api/orders - checkout the cart. Body: { items, delivery: { address, pinCode, latitude, longitude } }
router.post('/', protect, async (req, res) => {
    const orderId = new mongoose.Types.ObjectId();
    const reserved = [];
    let committed = false;
    async function release() {
        if (committed || !reserved.length) return;
        await Product.updateMany({ _id: { $in: reserved }, selectedOrder: orderId, status: 'sold' },
            { $set: { status: 'approved' }, $unset: { selectedOrder: 1, selectedBuyer: 1, buyerSelectedAt: 1 } });
    }
    try {
        const orderItems = await collectOrderItems(req.body.items, req.user._id);
        const deliveryInput = orderDeliveryAddress(req.body, req.user);
        const delivery = await priceQuote(orderItems, deliveryInput);
        const totalAmount = orderItems.reduce((total, item) => total + item.price * item.qty, 0);

        // Validate the entire cart before reserving. Only one buyer can claim each single-copy listing.
        for (const item of orderItems) {
            const product = await Product.findOneAndUpdate({ _id: item.product, status: 'approved', type: { $ne: 'rent' }, price: item.price, title: item.title, seller: item.seller },
                { $set: { status: 'sold', selectedOrder: orderId, selectedBuyer: req.user._id, buyerSelectedAt: new Date() } }, { new: true });
            if (!product) {
                await release();
                return res.status(409).json({ message: `"${item.title}" was just selected by another buyer. Please refresh your cart.` });
            }
            reserved.push(item.product);
        }

        const pickupOtp = createOtp();
        const deliveryOtp = createOtp();
        const order = await Order.create({
            _id: orderId, buyer: req.user._id, notificationPending: true, items: orderItems, totalAmount,
            grandTotal: Number.isFinite(delivery.finalFee) ? totalAmount + delivery.finalFee : null,
            delivery, paymentStatus: 'pending', paymentMode: 'manual', dispatchStatus: 'not-dispatched', dispatchMode: 'pending',
            deliveryAddress: deliveryInput.address,
            pickupOtpHash: pickupOtp.hash, pickupOtpCipher: pickupOtp.cipher, pickupOtpExpiresAt: pickupOtp.expiresAt,
            deliveryOtpHash: deliveryOtp.hash, deliveryOtpCipher: deliveryOtp.cipher, deliveryOtpExpiresAt: deliveryOtp.expiresAt
        });
        committed = true;
        // An order and its immutable delivery snapshot remain the source of truth.
        // Do not undo a confirmed listing reservation if an operations-only
        // shipment projection needs to be retried after a transient DB issue.
        try { await createOutboundShipments(order, orderItems, deliveryInput, delivery); } catch (error) { console.error('Could not create outbound shipment records', error.message); }
        try { await listingNotifications.recordOrderEvents(order); } catch { console.warn('Seller notifications will retry after checkout'); }
        res.status(201).json({ order: safeBuyerOrder(order) });
    } catch (err) {
        try { await release(); } catch { console.error('Could not release an incomplete checkout reservation'); }
        if (err.status || /delivery|shipment weight|route|address|pickup/i.test(err.message || '')) return res.status(err.status || 400).json({ message: err.message });
        res.status(500).json({ message: 'Failed to place order', error: err.message });
    }
});

router.get('/my', protect, async (req, res, next) => {
    try {
        const orders = await Order.find({ buyer: req.user._id }).select('+pickupOtpHash +pickupOtpCipher +deliveryOtpHash +deliveryOtpCipher').populate('items.seller', 'name college').sort({ createdAt: -1 });
        res.json({ count: orders.length, orders: orders.map(safeBuyerOrder) });
    } catch (error) { next(error); }
});

router.get('/selling', protect, async (req, res, next) => {
    try {
        const orders = await Order.find({ 'items.seller': req.user._id }).select('+pickupOtpHash +pickupOtpCipher +deliveryOtpHash +deliveryOtpCipher').populate('buyer', 'name college').sort({ createdAt: -1 });
        res.json({ count: orders.length, orders: orders.map(order => safeSellingOrder(order, req.user._id)) });
    } catch (error) { next(error); }
});

module.exports = router;
