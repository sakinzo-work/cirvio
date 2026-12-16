const assert = require('node:assert/strict');
const { routeDetails, searchLocations } = require('../cirvio-backend/services/delivery-distance');

async function run() {
    const originalFetch = global.fetch;
    const originalRouter = process.env.DELIVERY_ROUTER_URL;
    const originalEstimatedFallback = process.env.CIRVIO_ALLOW_ESTIMATED_ROUTE;
    try {
        process.env.CIRVIO_ALLOW_ESTIMATED_ROUTE = 'true';
        process.env.DELIVERY_ROUTER_URL = 'https://route-test.invalid/route/v1/driving';
        let calls = 0;
        global.fetch = async url => {
            calls += 1;
            if (String(url).startsWith('https://route-test.invalid/')) throw new Error('primary route host unavailable');
            return { ok: true, json: async () => ({ routes: [{ distance: 6400, geometry: { coordinates: [[72.80, 19.05], [72.85, 19.09]] } }] }) };
        };
        const routed = await routeDetails({ originLatitude: 19.05, originLongitude: 72.80, destinationLatitude: 19.09, destinationLongitude: 72.85 });
        assert.equal(routed.distanceKm, 6.4);
        assert.equal(routed.estimated, false);
        assert.equal(calls, 2, 'uses the alternate public router after a failed host');

        let sameLocationCalls = 0;
        global.fetch = async () => { sameLocationCalls += 1; throw new Error('same location should not call an external router'); };
        const sameLocation = await routeDetails({ originLatitude: 19.076, originLongitude: 72.8777, destinationLatitude: 19.076, destinationLongitude: 72.8777 });
        assert.equal(sameLocation.distanceKm, 0);
        assert.equal(sameLocation.provider, 'same-location');
        assert.equal(sameLocationCalls, 0);

        global.fetch = async () => { throw new Error('all route hosts unavailable'); };
        const estimated = await routeDetails({ originLatitude: 19.05, originLongitude: 72.80, destinationLatitude: 19.09, destinationLongitude: 72.85 });
        assert.equal(estimated.estimated, true);
        assert.ok(estimated.distanceKm > 0);
        assert.equal(estimated.geometry.length, 2);

        global.fetch = async url => {
            if (String(url).includes('nominatim.openstreetmap.org')) return { ok: true, json: async () => [] };
            if (String(url).includes('photon.komoot.io')) return { ok: true, json: async () => ({ features: [{ geometry: { coordinates: [73.024896, 19.175664] }, properties: { name: 'Mumbra Landmark', osm_key: 'amenity', street: 'Rajni Apartment Road', city: 'Mumbra', state: 'Maharashtra', postcode: '400612', country: 'India' } }] }) };
            throw new Error('Unexpected map search provider');
        };
        const landmark = await searchLocations('Mumbra Landmark');
        assert.equal(landmark[0].landmark, 'Mumbra Landmark');
        assert.equal(landmark[0].pinCode, '400612');
        console.log('PASS delivery route retries an alternate host and preserves an estimated checkout quote during outages');
    } finally {
        global.fetch = originalFetch;
        if (originalRouter === undefined) delete process.env.DELIVERY_ROUTER_URL;
        else process.env.DELIVERY_ROUTER_URL = originalRouter;
        if (originalEstimatedFallback === undefined) delete process.env.CIRVIO_ALLOW_ESTIMATED_ROUTE;
        else process.env.CIRVIO_ALLOW_ESTIMATED_ROUTE = originalEstimatedFallback;
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
