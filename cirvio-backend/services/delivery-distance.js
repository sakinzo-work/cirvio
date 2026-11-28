const GEOCODE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const geocodeCache = new Map();

function tidy(value) { return String(value || '').trim().replace(/\s+/g, ' '); }
function validCoordinate(value) { return Number.isFinite(Number(value)); }
function createDeliveryError(message, status = 400) {
    const error = new Error(message); error.status = status; return error;
}
function cacheKey(address, pinCode) { return `${tidy(address).toLowerCase()}|${String(pinCode || '').trim()}`; }

async function requestJson(url, options = {}) {
    if (typeof fetch !== 'function') throw createDeliveryError('Delivery route service is unavailable. Please try again shortly.', 503);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8500);
    try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        if (!response.ok) throw createDeliveryError('Delivery route service is unavailable. Please try again shortly.', 503);
        return response.json();
    } catch (error) {
        if (error.status) throw error;
        throw createDeliveryError('Delivery route service is unavailable. Please try again shortly.', 503);
    } finally { clearTimeout(timeout); }
}

async function geocodeAddress(address, pinCode) {
    const fullAddress = tidy(address);
    if (fullAddress.length < 8) throw createDeliveryError('Enter a complete delivery address with area and landmark');
    const key = cacheKey(fullAddress, pinCode);
    const cached = geocodeCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.point;
    const endpoint = String(process.env.DELIVERY_GEOCODER_URL || 'https://nominatim.openstreetmap.org/search').replace(/\/$/, '');
    const params = new URLSearchParams({ format: 'jsonv2', limit: '1', countrycodes: 'in', q: `${fullAddress}, ${pinCode}, India` });
    const results = await requestJson(`${endpoint}?${params.toString()}`, { headers: { Accept: 'application/json', 'User-Agent': process.env.DELIVERY_USER_AGENT || 'CIRVIO delivery calculator' } });
    const result = Array.isArray(results) ? results[0] : null;
    if (!result || !validCoordinate(result.lat) || !validCoordinate(result.lon)) throw createDeliveryError('We could not locate this address. Check the area, landmark and PIN code.');
    const point = { lat: Number(result.lat), lon: Number(result.lon) };
    geocodeCache.set(key, { point, expiresAt: Date.now() + GEOCODE_CACHE_TTL_MS });
    return point;
}

async function routeDistanceKm({ originAddress, originPinCode, destinationAddress, destinationPinCode }) {
    const testDistance = Number(process.env.CIRVIO_TEST_ROUTE_DISTANCE_KM);
    if (process.env.NODE_ENV === 'test' && Number.isFinite(testDistance) && testDistance > 0) return Math.round(testDistance * 100) / 100;
    const [origin, destination] = await Promise.all([
        geocodeAddress(originAddress, originPinCode),
        geocodeAddress(destinationAddress, destinationPinCode)
    ]);
    const endpoint = String(process.env.DELIVERY_ROUTER_URL || 'https://router.project-osrm.org/route/v1/driving').replace(/\/$/, '');
    const route = await requestJson(`${endpoint}/${origin.lon},${origin.lat};${destination.lon},${destination.lat}?overview=false&alternatives=false&steps=false`);
    const meters = Number(route?.routes?.[0]?.distance);
    if (!Number.isFinite(meters) || meters <= 0) throw createDeliveryError('A delivery route could not be calculated for these addresses. Check both addresses and try again.');
    return Math.round((meters / 1000) * 100) / 100;
}

module.exports = { routeDistanceKm, geocodeAddress };