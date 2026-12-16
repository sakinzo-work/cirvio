const { DEFAULT_RULES, normaliseRules } = require('./delivery-settings');
const COURIER_HANDLING_FEE = DEFAULT_RULES.courierHandlingFee;

function money(value, rules = DEFAULT_RULES) { const number = Number(value) || 0; return rules.rounding === 'nearest-rupee' ? Math.round(number) : Math.round(number * 100) / 100; }
function positive(value) { const number = Number(value); return Number.isFinite(number) && number > 0 ? number : 0; }
function hasRouteDistance(value) { return value !== null && value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0; }
function normalizePinCode(value) { return String(value || '').trim().replace(/\s+/g, ''); }
function validPinCode(value) { return /^\d{6}$/.test(normalizePinCode(value)); }
function readableDistance(value) { return money(value); }

function localBaseFee(distanceKm, rules = DEFAULT_RULES) {
    if (!hasRouteDistance(distanceKm)) throw new Error('Route distance is required to calculate local delivery');
    const distance = Number(distanceKm);
    const slab = rules.localRates.find(item => distance <= item.upToKm);
    if (slab) return slab.fee;
    return null;
}

function courierBaseFee(weightKg, rules = DEFAULT_RULES) {
    const weight = positive(weightKg);
    if (!weight) throw new Error('Shipment weight is required to calculate courier delivery');
    const slab = rules.courierRates.find(item => weight <= item.upToKg);
    if (slab) return { baseFee: slab.fee, quoteStatus: 'calculated' };
    return { baseFee: null, quoteStatus: 'needs-courier-quote' };
}

function discountFor({ subtotal, weightKg, charge, rules = DEFAULT_RULES, allowPromotion = true }) {
    if (!Number.isFinite(charge)) return 0;
    // Long routes use a packed-weight courier charge. Do not erase that charge
    // with an item-value promotion: a Rs 1,500 item still has a real courier
    // cost when it travels 40 km. Promotions are only for local delivery slabs.
    if (!allowPromotion) return 0;
    if (subtotal >= rules.freeDeliveryThreshold) return weightKg <= rules.freeDeliveryMaxWeightKg ? charge : 0;
    if (subtotal >= rules.midOrderThreshold) return Math.min(rules.midOrderDiscount, charge);
    return 0;
}

function quoteSegment(segment, rules) {
    if (!hasRouteDistance(segment.distanceKm)) throw new Error('Route distance is required to calculate delivery');
    const distanceKm = readableDistance(segment.distanceKm);
    const shipmentWeightKg = money(segment.shipmentWeightKg);
    if (!positive(shipmentWeightKg)) throw new Error('Shipment weight is required to calculate delivery');
    const localFee = localBaseFee(distanceKm, rules);
    if (localFee !== null) {
        return {
            seller: segment.seller || null, type: 'local', quoteStatus: 'calculated', routeDistanceKm: distanceKm,
            shipmentWeightKg, routeEstimated: Boolean(segment.routeEstimated), routeDurationSeconds: Number(segment.routeDurationSeconds) || null, routingProvider: String(segment.routingProvider || ''), baseFee: localFee, handlingFee: 0, actualCourierRate: null, deliveryDiscount: 0, finalFee: localFee
        };
    }
    const courier = courierBaseFee(shipmentWeightKg, rules);
    if (courier.quoteStatus === 'needs-courier-quote') {
        return {
            seller: segment.seller || null, type: 'courier', quoteStatus: 'needs-courier-quote', routeDistanceKm: distanceKm,
            shipmentWeightKg, routeEstimated: Boolean(segment.routeEstimated), routeDurationSeconds: Number(segment.routeDurationSeconds) || null, routingProvider: String(segment.routingProvider || ''), baseFee: null, handlingFee: rules.courierHandlingFee, actualCourierRate: null, deliveryDiscount: 0, finalFee: null
        };
    }
    return {
        seller: segment.seller || null, type: 'courier', quoteStatus: 'calculated', routeDistanceKm: distanceKm,
        shipmentWeightKg, routeEstimated: Boolean(segment.routeEstimated), routeDurationSeconds: Number(segment.routeDurationSeconds) || null, routingProvider: String(segment.routingProvider || ''), baseFee: courier.baseFee, handlingFee: 0, actualCourierRate: null, deliveryDiscount: 0, finalFee: courier.baseFee
    };
}

function spreadDiscount(segments, discount) {
    if (!discount || !segments.length) return segments;
    const charge = segments.reduce((sum, item) => sum + Number(item.finalFee || 0), 0);
    let remaining = money(discount);
    return segments.map((segment, index) => {
        const allocation = index === segments.length - 1
            ? remaining
            : money(Math.min(remaining, (segment.finalFee / charge) * discount));
        remaining = money(remaining - allocation);
        return { ...segment, deliveryDiscount: allocation, finalFee: money(segment.finalFee - allocation) };
    });
}

// A route is local only up to 15 km. Longer routes use the courier weight slab.
// routeSegments are calculated server-side from the seller pickup and buyer delivery addresses.
function calculateDelivery({ subtotal, shipmentWeightKg, deliveryPinCode, routeSegments = [], rules: suppliedRules }) {
    const rules = normaliseRules(suppliedRules || DEFAULT_RULES);
    const amount = money(subtotal, rules);
    const buyerPin = normalizePinCode(deliveryPinCode);
    const weightKg = money(shipmentWeightKg, rules);
    if (!validPinCode(buyerPin)) throw new Error('Enter a valid 6-digit delivery PIN code');
    if (!positive(weightKg)) throw new Error('Shipment weight is required to calculate delivery');
    if (!Array.isArray(routeSegments) || !routeSegments.length) throw new Error('Seller pickup address is required to calculate delivery');

    if (routeSegments.some(segment => Number(segment.distanceKm) > rules.maximumServiceableDistanceKm)) throw new Error('This delivery location is outside the serviceable distance configured by CIRVIO');
    const initialSegments = routeSegments.map(segment => quoteSegment(segment, rules));
    const needsCourierQuote = initialSegments.some(segment => segment.quoteStatus === 'needs-courier-quote');
    const chargedSegments = initialSegments.filter(segment => Number.isFinite(segment.finalFee));
    const baseFee = needsCourierQuote ? null : money(chargedSegments.reduce((sum, segment) => sum + segment.baseFee, 0), rules);
    const handlingFee = money(initialSegments.reduce((sum, segment) => sum + Number(segment.handlingFee || 0), 0), rules);
    const knownCharge = needsCourierQuote ? null : money(chargedSegments.reduce((sum, segment) => sum + segment.finalFee, 0), rules);
    const localOnly = initialSegments.every(segment => segment.type === 'local');
    const discount = knownCharge === null ? 0 : discountFor({ subtotal: amount, weightKg, charge: knownCharge, rules, allowPromotion: localOnly });
    const segments = knownCharge === null ? initialSegments : spreadDiscount(initialSegments, discount);
    const routeEstimated = initialSegments.some(segment => segment.routeEstimated);
    const routeDistanceKm = money(initialSegments.reduce((sum, segment) => sum + segment.routeDistanceKm, 0), rules);
    const routeLabel = initialSegments.length === 1
        ? `${initialSegments[0].routeDistanceKm.toFixed(1)} km from the seller pickup address`
        : `${initialSegments.length} seller routes, ${routeDistanceKm.toFixed(1)} km combined`;

    if (needsCourierQuote) {
        return {
            type: localOnly ? 'local' : 'courier', quoteStatus: 'needs-courier-quote', deliveryPinCode: buyerPin,
            shipmentWeightKg: weightKg, routeDistanceKm, baseFee, handlingFee, actualCourierRate: null,
            routeEstimated, deliveryDiscount: 0, finalFee: null, segments, calculatedAt: new Date(),
            customerMessage: `${routeLabel}. A shipment above 5 kg needs a courier quote; Rs 30 handling applies.`
        };
    }

    const finalFee = money(knownCharge - discount, rules);
    const discountMessage = discount === knownCharge ? 'Free delivery applied for this order.' : (discount ? `Rs ${discount} delivery discount applied.` : '');
    return {
        type: localOnly ? 'local' : 'courier', quoteStatus: 'calculated', deliveryPinCode: buyerPin,
        shipmentWeightKg: weightKg, routeDistanceKm, baseFee, handlingFee, actualCourierRate: null,
        routeEstimated, deliveryDiscount: discount, finalFee, segments, calculatedAt: new Date(),
        customerMessage: `${routeLabel}${routeEstimated ? ' (temporary route estimate).' : '.'} ${localOnly ? 'Local distance slab applied.' : 'Routes over 15 km use the packed-weight courier rate.'} ${discountMessage}`.trim()
    };
}

function applyCourierQuote(delivery, subtotal, actualCourierRate, suppliedRules) {
    const rules = normaliseRules(suppliedRules || DEFAULT_RULES);
    if (!delivery || delivery.quoteStatus !== 'needs-courier-quote') throw new Error('This order does not need a courier quote');
    const rate = positive(actualCourierRate);
    if (!rate) throw new Error('Enter the actual courier rate');
    const weightKg = positive(delivery.shipmentWeightKg);
    const charge = money(rate + Number(delivery.handlingFee || rules.courierHandlingFee), rules);
    const discount = discountFor({ subtotal: money(subtotal, rules), weightKg, charge, rules, allowPromotion: false });
    return { ...delivery, quoteStatus: 'calculated', actualCourierRate: rate, baseFee: rate, handlingFee: Number(delivery.handlingFee || rules.courierHandlingFee), deliveryDiscount: discount, finalFee: money(charge - discount, rules), calculatedAt: new Date(), customerMessage: discount ? `Rs ${discount} delivery discount applied.` : 'Courier rate confirmed by CIRVIO.' };
}

module.exports = { calculateDelivery, applyCourierQuote, courierBaseFee, localBaseFee, normalizePinCode, validPinCode, COURIER_HANDLING_FEE };
