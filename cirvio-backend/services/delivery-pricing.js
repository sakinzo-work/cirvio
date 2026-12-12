const DELIVERY_DISCOUNT_MID_ORDER = 30;
const FREE_DELIVERY_THRESHOLD = 1000;
const FREE_DELIVERY_MAX_WEIGHT_KG = 2;
const HEAVY_ORDER_MAX_DISCOUNT = 0;
const COURIER_HANDLING_FEE = 30;

function money(value) { return Math.round((Number(value) || 0) * 100) / 100; }
function positive(value) { const number = Number(value); return Number.isFinite(number) && number > 0 ? number : 0; }
function normalizePinCode(value) { return String(value || '').trim().replace(/\s+/g, ''); }
function validPinCode(value) { return /^\d{6}$/.test(normalizePinCode(value)); }
function readableDistance(value) { return money(value); }

function localBaseFee(distanceKm) {
    const distance = positive(distanceKm);
    if (!distance) throw new Error('Route distance is required to calculate local delivery');
    if (distance <= 2) return 49;
    if (distance <= 5) return 69;
    if (distance <= 8) return 89;
    if (distance <= 12) return 119;
    if (distance <= 15) return 149;
    return null;
}

function courierBaseFee(weightKg) {
    const weight = positive(weightKg);
    if (!weight) throw new Error('Shipment weight is required to calculate courier delivery');
    if (weight <= 0.5) return { baseFee: 69, quoteStatus: 'calculated' };
    if (weight <= 1) return { baseFee: 99, quoteStatus: 'calculated' };
    if (weight <= 2) return { baseFee: 139, quoteStatus: 'calculated' };
    if (weight <= 5) return { baseFee: 199, quoteStatus: 'calculated' };
    return { baseFee: null, quoteStatus: 'needs-courier-quote' };
}

function discountFor({ subtotal, weightKg, charge }) {
    if (!Number.isFinite(charge)) return 0;
    if (subtotal >= FREE_DELIVERY_THRESHOLD) return weightKg <= FREE_DELIVERY_MAX_WEIGHT_KG ? charge : Math.min(HEAVY_ORDER_MAX_DISCOUNT, charge);
    if (subtotal >= 500) return Math.min(DELIVERY_DISCOUNT_MID_ORDER, charge);
    return 0;
}

function quoteSegment(segment) {
    const distanceKm = readableDistance(segment.distanceKm);
    const shipmentWeightKg = money(segment.shipmentWeightKg);
    if (!positive(distanceKm)) throw new Error('Route distance is required to calculate delivery');
    if (!positive(shipmentWeightKg)) throw new Error('Shipment weight is required to calculate delivery');
    const localFee = localBaseFee(distanceKm);
    if (localFee !== null) {
        return {
            seller: segment.seller || null, type: 'local', quoteStatus: 'calculated', routeDistanceKm: distanceKm,
            shipmentWeightKg, routeEstimated: Boolean(segment.routeEstimated), baseFee: localFee, handlingFee: 0, actualCourierRate: null, deliveryDiscount: 0, finalFee: localFee
        };
    }
    const courier = courierBaseFee(shipmentWeightKg);
    if (courier.quoteStatus === 'needs-courier-quote') {
        return {
            seller: segment.seller || null, type: 'courier', quoteStatus: 'needs-courier-quote', routeDistanceKm: distanceKm,
            shipmentWeightKg, routeEstimated: Boolean(segment.routeEstimated), baseFee: null, handlingFee: COURIER_HANDLING_FEE, actualCourierRate: null, deliveryDiscount: 0, finalFee: null
        };
    }
    return {
        seller: segment.seller || null, type: 'courier', quoteStatus: 'calculated', routeDistanceKm: distanceKm,
        shipmentWeightKg, routeEstimated: Boolean(segment.routeEstimated), baseFee: courier.baseFee, handlingFee: 0, actualCourierRate: null, deliveryDiscount: 0, finalFee: courier.baseFee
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
function calculateDelivery({ subtotal, shipmentWeightKg, deliveryPinCode, routeSegments = [] }) {
    const amount = money(subtotal);
    const buyerPin = normalizePinCode(deliveryPinCode);
    const weightKg = money(shipmentWeightKg);
    if (!validPinCode(buyerPin)) throw new Error('Enter a valid 6-digit delivery PIN code');
    if (!positive(weightKg)) throw new Error('Shipment weight is required to calculate delivery');
    if (!Array.isArray(routeSegments) || !routeSegments.length) throw new Error('Seller pickup address is required to calculate delivery');

    const initialSegments = routeSegments.map(quoteSegment);
    const needsCourierQuote = initialSegments.some(segment => segment.quoteStatus === 'needs-courier-quote');
    const chargedSegments = initialSegments.filter(segment => Number.isFinite(segment.finalFee));
    const baseFee = needsCourierQuote ? null : money(chargedSegments.reduce((sum, segment) => sum + segment.baseFee, 0));
    const handlingFee = money(initialSegments.reduce((sum, segment) => sum + Number(segment.handlingFee || 0), 0));
    const knownCharge = needsCourierQuote ? null : money(chargedSegments.reduce((sum, segment) => sum + segment.finalFee, 0));
    const discount = knownCharge === null ? 0 : discountFor({ subtotal: amount, weightKg, charge: knownCharge });
    const segments = knownCharge === null ? initialSegments : spreadDiscount(initialSegments, discount);
    const localOnly = initialSegments.every(segment => segment.type === 'local');
    const routeEstimated = initialSegments.some(segment => segment.routeEstimated);
    const routeDistanceKm = money(initialSegments.reduce((sum, segment) => sum + segment.routeDistanceKm, 0));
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

    const finalFee = money(knownCharge - discount);
    const discountMessage = discount === knownCharge ? 'Free delivery applied for this order.' : (discount ? `Rs ${discount} delivery discount applied.` : '');
    return {
        type: localOnly ? 'local' : 'courier', quoteStatus: 'calculated', deliveryPinCode: buyerPin,
        shipmentWeightKg: weightKg, routeDistanceKm, baseFee, handlingFee, actualCourierRate: null,
        routeEstimated, deliveryDiscount: discount, finalFee, segments, calculatedAt: new Date(),
        customerMessage: `${routeLabel}${routeEstimated ? ' (temporary route estimate).' : '.'} ${localOnly ? 'Local distance slab applied.' : 'Routes over 15 km use the packed-weight courier rate.'} ${discountMessage}`.trim()
    };
}

function applyCourierQuote(delivery, subtotal, actualCourierRate) {
    if (!delivery || delivery.quoteStatus !== 'needs-courier-quote') throw new Error('This order does not need a courier quote');
    const rate = positive(actualCourierRate);
    if (!rate) throw new Error('Enter the actual courier rate');
    const weightKg = positive(delivery.shipmentWeightKg);
    const charge = money(rate + Number(delivery.handlingFee || COURIER_HANDLING_FEE));
    const discount = discountFor({ subtotal: money(subtotal), weightKg, charge });
    return { ...delivery, quoteStatus: 'calculated', actualCourierRate: rate, baseFee: rate, handlingFee: Number(delivery.handlingFee || COURIER_HANDLING_FEE), deliveryDiscount: discount, finalFee: money(charge - discount), calculatedAt: new Date(), customerMessage: discount ? `Rs ${discount} delivery discount applied.` : 'Courier rate confirmed by CIRVIO.' };
}

module.exports = { calculateDelivery, applyCourierQuote, courierBaseFee, localBaseFee, normalizePinCode, validPinCode, COURIER_HANDLING_FEE };
