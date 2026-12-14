const GEOCODE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const geocodeCache = new Map();

function tidy(value) { return String(value || '').trim().replace(/\s+/g, ' '); }
function validCoordinate(value) { return value !== null && value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value)); }
function exactPoint(latitude, longitude) {
    if (!validCoordinate(latitude) || !validCoordinate(longitude)) return null;
    const lat = Number(latitude); const lon = Number(longitude);
    return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 ? { lat, lon } : null;
}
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

async function routeDetails({ originAddress, originPinCode, destinationAddress, destinationPinCode, originLatitude, originLongitude, destinationLatitude, destinationLongitude }) {
    const testDistance = Number(process.env.CIRVIO_TEST_ROUTE_DISTANCE_KM);
    if (process.env.NODE_ENV === 'test' && Number.isFinite(testDistance) && testDistance > 0) {
        return { distanceKm: Math.round(testDistance * 100) / 100, origin: null, destination: null, geometry: [] };
    }
    const [origin, destination] = await Promise.all([
        exactPoint(originLatitude, originLongitude) || geocodeAddress(originAddress, originPinCode),
        exactPoint(destinationLatitude, destinationLongitude) || geocodeAddress(destinationAddress, destinationPinCode)
    ]);
    // Public routing servers occasionally time out. Try an alternate OSRM service
    // before falling back to a clearly marked distance estimate, so checkout does
    // not fail just because one public route host is temporarily busy.
    const configured = String(process.env.DELIVERY_ROUTER_URL || '').replace(/\/$/, '');
    const endpoints = [...new Set([
        configured,
        'https://router.project-osrm.org/route/v1/driving',
        'https://routing.openstreetmap.de/routed-car/route/v1/driving'
    ].filter(Boolean))];
    let lastError;
    for (const endpoint of endpoints) {
        try {
            const route = await requestJson(`${endpoint}/${origin.lon},${origin.lat};${destination.lon},${destination.lat}?overview=full&geometries=geojson&alternatives=false&steps=false`);
            const meters = Number(route?.routes?.[0]?.distance);
            if (!Number.isFinite(meters) || meters <= 0) continue;
            const geometry = Array.isArray(route?.routes?.[0]?.geometry?.coordinates)
                ? route.routes[0].geometry.coordinates.filter(point => Array.isArray(point) && validCoordinate(point[0]) && validCoordinate(point[1])).map(([lon, lat]) => [Number(lon), Number(lat)])
                : [];
            return { distanceKm: Math.round((meters / 1000) * 100) / 100, origin, destination, geometry, estimated: false };
        } catch (error) { lastError = error; }
    }

    // Both pins are exact GPS coordinates. Keep an estimated route visible for
    // the customer and operations team until the external road router recovers.
    const toRadians = value => Number(value) * Math.PI / 180;
    const earthKm = 6371;
    const latDelta = toRadians(destination.lat - origin.lat);
    const lonDelta = toRadians(destination.lon - origin.lon);
    const haversine = Math.sin(latDelta / 2) ** 2 + Math.cos(toRadians(origin.lat)) * Math.cos(toRadians(destination.lat)) * Math.sin(lonDelta / 2) ** 2;
    const straightLineKm = earthKm * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
    if (Number.isFinite(straightLineKm) && straightLineKm > 0) {
        return {
            distanceKm: Math.round((straightLineKm * 1.3) * 100) / 100,
            origin, destination, geometry: [[origin.lon, origin.lat], [destination.lon, destination.lat]], estimated: true
        };
    }
    throw lastError || createDeliveryError('A delivery route could not be calculated for these addresses. Check both addresses and try again.');
}

async function routeDistanceKm(details) {
    return (await routeDetails(details)).distanceKm;
}

function normaliseGeocoderAddress(result = {}, latitude, longitude) {
    const address = result?.address || {};
    const firstText = (...values) => values.map(tidy).find(Boolean) || '';
    const placeholderText = value => /(^|[\s,])(xyz|test|unknown|unnamed)(?=$|[\s,])/i.test(tidy(value));
    const buildingName = firstText(address.house_name, result?.namedetails?.name, address.building === 'yes' ? '' : address.building, address.amenity === 'yes' ? '' : address.amenity);
    const rawLine1 = [address.house_number, address.road || address.pedestrian || address.footway || address.residential].filter(Boolean).join(', ') || firstText(buildingName, address.neighbourhood, result?.display_name?.split(',')?.[0]);
    // Community map data can contain temporary names such as "xyz". Never copy
    // those into a user's saved address; leave the field for manual confirmation.
    const line1 = placeholderText(rawLine1) ? '' : rawLine1;
    const city = address.city || address.town || address.village || address.municipality || address.county || '';
    const state = address.state || address.state_district || '';
    const pinCode = String(address.postcode || '').match(/\d{6}/)?.[0] || '';
    return {
        buildingName: placeholderText(buildingName) ? '' : buildingName, line1, line2: firstText(address.suburb, address.neighbourhood, address.quarter, address.city_district),
        landmark: firstText(address.amenity === 'yes' ? '' : address.amenity, address.shop, address.tourism, address.railway, address.bus_stop),
        city: String(city).trim(), district: String(address.state_district || address.county || '').trim(), state: String(state).trim(), country: String(address.country || 'India').trim(), pinCode,
        latitude: Number(latitude), longitude: Number(longitude), geocodedAt: new Date()
    };
}

async function searchLocations(query, { limit = 5 } = {}) {
    const search = tidy(query);
    if (search.length < 3) throw createDeliveryError('Enter at least 3 characters to search for a building, area or PIN code.');
    const endpoint = String(process.env.DELIVERY_GEOCODER_URL || 'https://nominatim.openstreetmap.org/search').replace(/\/$/, '');
    const params = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', namedetails: '1', limit: String(Math.min(Math.max(Number(limit) || 5, 1), 8)), countrycodes: 'in', q: `${search}, India` });
    const results = await requestJson(`${endpoint}?${params.toString()}`, { headers: { Accept: 'application/json', 'User-Agent': process.env.DELIVERY_USER_AGENT || 'CIRVIO delivery calculator' } });
    if (!Array.isArray(results)) return [];
    return results
        .filter(item => validCoordinate(item?.lat) && validCoordinate(item?.lon))
        .map(item => ({ ...normaliseGeocoderAddress(item, item.lat, item.lon), displayName: tidy(item.display_name) }))
        .filter(item => item.line1 || item.displayName)
        .filter(item => !/(^|[\s,])(xyz|test|unknown|unnamed)(?=$|[\s,])/i.test(item.displayName));
}

async function reverseGeocodeLocation(latitude, longitude) {
    const lat = Number(latitude);
    const lon = Number(longitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
        throw createDeliveryError('Your current location is invalid. Please try again.');
    }
    const endpoint = String(process.env.DELIVERY_REVERSE_GEOCODER_URL || 'https://nominatim.openstreetmap.org/reverse').replace(/\/$/, '');
    const params = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', namedetails: '1', zoom: '18', lat: String(lat), lon: String(lon) });
    const result = await requestJson(`${endpoint}?${params.toString()}`, { headers: { Accept: 'application/json', 'User-Agent': process.env.DELIVERY_USER_AGENT || 'CIRVIO delivery calculator' } });
    const deliveryAddress = normaliseGeocoderAddress(result, lat, lon);
    if (!deliveryAddress.line1) throw createDeliveryError('We could not identify an address for this location. Please enter it manually.');
    return deliveryAddress;
}

module.exports = { routeDistanceKm, routeDetails, geocodeAddress, reverseGeocodeLocation, searchLocations };
