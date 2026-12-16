const assert = require('node:assert/strict');
const { routeDetails } = require('../cirvio-backend/services/delivery-distance');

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

        global.fetch = async () => { throw new Error('all route hosts unavailable'); };
        const estimated = await routeDetails({ originLatitude: 19.05, originLongitude: 72.80, destinationLatitude: 19.09, destinationLongitude: 72.85 });
        assert.equal(estimated.estimated, true);
        assert.ok(estimated.distanceKm > 0);
        assert.equal(estimated.geometry.length, 2);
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
