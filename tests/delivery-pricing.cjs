const assert = require('node:assert/strict');
const { calculateDelivery, applyCourierQuote, localBaseFee } = require('../cirvio-backend/services/delivery-pricing');
function quote(input) {
    return calculateDelivery({
        subtotal: 350, shipmentWeightKg: 0.5, deliveryPinCode: '400001',
        routeSegments: [{ seller: 'seller-a', shipmentWeightKg: 0.5, distanceKm: 1.5 }], ...input
    });
}
const local = quote({});
assert.equal(local.type, 'local'); assert.equal(local.baseFee, 49); assert.equal(local.finalFee, 49);
assert.equal(local.routeDistanceKm, 1.5);
const sameLocation = quote({ routeSegments: [{ seller: 'seller-a', shipmentWeightKg: 0.5, distanceKm: 0 }] });
assert.equal(sameLocation.finalFee, 49); assert.equal(sameLocation.routeDistanceKm, 0);
assert.equal(localBaseFee(2.01), 69); assert.equal(localBaseFee(6.4), 89); assert.equal(localBaseFee(14.8), 149);
const midLocal = quote({ routeSegments: [{ seller: 'seller-a', shipmentWeightKg: 0.5, distanceKm: 6.4 }] });
assert.equal(midLocal.type, 'local'); assert.equal(midLocal.baseFee, 89);
const midCourier = calculateDelivery({ subtotal: 750, shipmentWeightKg: 1.3, deliveryPinCode: '411001', routeSegments: [{ seller: 'seller-a', shipmentWeightKg: 1.3, distanceKm: 42.1 }] });
assert.equal(midCourier.type, 'courier'); assert.equal(midCourier.baseFee, 139); assert.equal(midCourier.deliveryDiscount, 0); assert.equal(midCourier.finalFee, 139);
const freeCourier = calculateDelivery({ subtotal: 1200, shipmentWeightKg: 1.5, deliveryPinCode: '411001', routeSegments: [{ seller: 'seller-a', shipmentWeightKg: 1.5, distanceKm: 42.1 }] });
assert.equal(freeCourier.baseFee, 139); assert.equal(freeCourier.deliveryDiscount, 0); assert.equal(freeCourier.finalFee, 139);
const distantHalfKg = calculateDelivery({ subtotal: 1500, shipmentWeightKg: 0.5, deliveryPinCode: '400018', routeSegments: [{ seller: 'seller-a', shipmentWeightKg: 0.5, distanceKm: 41 }] });
assert.equal(distantHalfKg.baseFee, 69); assert.equal(distantHalfKg.deliveryDiscount, 0); assert.equal(distantHalfKg.finalFee, 69);
const heavy = calculateDelivery({ subtotal: 1200, shipmentWeightKg: 5.1, deliveryPinCode: '411001', routeSegments: [{ seller: 'seller-a', shipmentWeightKg: 5.1, distanceKm: 42.1 }] });
assert.equal(heavy.quoteStatus, 'needs-courier-quote');
const confirmed = applyCourierQuote(heavy, 1200, 240);
assert.equal(confirmed.handlingFee, 30); assert.equal(confirmed.finalFee, 270, 'Heavy shipments require their courier rate plus handling');
assert.throws(() => quote({ deliveryPinCode: 'bad' }), /6-digit/);
console.log('PASS route-distance delivery slabs, courier fallback, discounts and heavy courier quote handling');
