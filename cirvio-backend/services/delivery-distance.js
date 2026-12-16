const GEOCODE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const geocodeCache = new Map();
const locationSearchCache = new Map();
const LOCATION_SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;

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
function googleServerKey() { return String(process.env.GOOGLE_MAPS_SERVER_KEY || '').trim(); }
function googleEnabled() { return Boolean(googleServerKey()); }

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
    if (googleEnabled()) {
        const params = new URLSearchParams({ address: `${fullAddress}, ${pinCode || ''}, India`, region: 'in', key: googleServerKey() });
        const google = await requestJson(`https://maps.googleapis.com/maps/api/geocode/json?${params.toString()}`);
        const point = google?.results?.[0]?.geometry?.location;
        if (point && validCoordinate(point.lat) && validCoordinate(point.lng)) {
            const result = { lat: Number(point.lat), lon: Number(point.lng) };
            geocodeCache.set(key, { point: result, expiresAt: Date.now() + GEOCODE_CACHE_TTL_MS });
            return result;
        }
        throw createDeliveryError('Google Maps could not locate this address. Check the area, landmark and PIN code.');
    }
    const endpoint = String(process.env.DELIVERY_GEOCODER_URL || 'https://nominatim.openstreetmap.org/search').replace(/\/$/, '');
    const params = new URLSearchParams({ format: 'jsonv2', limit: '1', countrycodes: 'in', q: `${fullAddress}, ${pinCode}, India` });
    const results = await requestJson(`${endpoint}?${params.toString()}`, { headers: { Accept: 'application/json', 'User-Agent': process.env.DELIVERY_USER_AGENT || 'CIRVIO delivery calculator' } });
    const result = Array.isArray(results) ? results[0] : null;
    if (!result || !validCoordinate(result.lat) || !validCoordinate(result.lon)) throw createDeliveryError('We could not locate this address. Check the area, landmark and PIN code.');
    const point = { lat: Number(result.lat), lon: Number(result.lon) };
    geocodeCache.set(key, { point, expiresAt: Date.now() + GEOCODE_CACHE_TTL_MS });
    return point;
}

function decodeGooglePolyline(encoded = '') {
    const points = []; let index = 0; let lat = 0; let lon = 0;
    while (index < encoded.length) {
        let shift = 0; let result = 0; let byte;
        do { byte = encoded.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20 && index < encoded.length);
        lat += result & 1 ? ~(result >> 1) : (result >> 1);
        shift = 0; result = 0;
        do { byte = encoded.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20 && index < encoded.length);
        lon += result & 1 ? ~(result >> 1) : (result >> 1);
        points.push([lon / 1e5, lat / 1e5]);
    }
    return points;
}

async function googleRouteDetails(origin, destination) {
    const response = await requestJson('https://routes.googleapis.com/directions/v2:computeRoutes', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': googleServerKey(),
            'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline'
        },
        body: JSON.stringify({
            origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lon } } },
            destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lon } } },
            travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', polylineQuality: 'HIGH_QUALITY', computeAlternativeRoutes: false
        })
    });
    const route = response?.routes?.[0]; const meters = Number(route?.distanceMeters);
    if (!Number.isFinite(meters) || meters <= 0) throw createDeliveryError('Google Maps could not find a drivable delivery route.', 503);
    const durationSeconds = Number(String(route.duration || '').replace('s', ''));
    return {
        distanceKm: Math.round((meters / 1000) * 100) / 100,
        durationSeconds: Number.isFinite(durationSeconds) ? Math.round(durationSeconds) : null,
        origin, destination, geometry: decodeGooglePolyline(route?.polyline?.encodedPolyline || ''), estimated: false, provider: 'google-routes'
    };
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
    // The buyer and seller can share one building entrance, or nearby pins can
    // snap to the same road point. That is a valid local delivery, not a
    // missing route: the minimum local slab should apply at checkout.
    if (Math.abs(origin.lat - destination.lat) < 0.000001 && Math.abs(origin.lon - destination.lon) < 0.000001) {
        return { distanceKm: 0, durationSeconds: 0, origin, destination, geometry: [[origin.lon, origin.lat]], estimated: false, provider: 'same-location' };
    }
    if (googleEnabled()) {
        try { return await googleRouteDetails(origin, destination); } catch (error) {
            // A verified road router is still better than a straight-line price if
            // Google is temporarily unavailable. The response stays labelled by provider.
            var googleRouteError = error;
        }
    }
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
            return { distanceKm: Math.round((meters / 1000) * 100) / 100, durationSeconds: null, origin, destination, geometry, estimated: false, provider: 'osrm-fallback' };
        } catch (error) { lastError = error; }
    }

    // Production pricing never uses a straight-line estimate. A test-only
    // opt-in keeps the router outage fixture deterministic without weakening
    // checkout accuracy in a deployed app.
    if (process.env.CIRVIO_ALLOW_ESTIMATED_ROUTE !== 'true') {
        throw lastError || googleRouteError || createDeliveryError('A verified road route could not be calculated. Delivery needs manual review.', 503);
    }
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
    throw lastError || googleRouteError || createDeliveryError('A delivery route could not be calculated for these addresses. Check both addresses and try again.');
}

function googleComponent(components = [], type) {
    return components.find(component => Array.isArray(component.types) && component.types.includes(type))?.long_name || '';
}
function normaliseGoogleAddress(result = {}, latitude, longitude) {
    const components = result.address_components || [];
    const streetNumber = googleComponent(components, 'street_number'); const route = googleComponent(components, 'route');
    const locality = googleComponent(components, 'locality') || googleComponent(components, 'sublocality_level_1') || googleComponent(components, 'administrative_area_level_2');
    return {
        buildingName: '', line1: [streetNumber, route].filter(Boolean).join(', ') || locality, line2: googleComponent(components, 'sublocality_level_1'), landmark: '',
        city: locality, district: googleComponent(components, 'administrative_area_level_2'), state: googleComponent(components, 'administrative_area_level_1'), country: googleComponent(components, 'country') || 'India',
        pinCode: googleComponent(components, 'postal_code'), latitude: Number(latitude), longitude: Number(longitude), placeId: tidy(result.place_id), formattedAddress: tidy(result.formatted_address), geocodedAt: new Date()
    };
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

function normalisePhotonAddress(feature = {}) {
    const properties = feature.properties || {};
    const coordinates = Array.isArray(feature.geometry?.coordinates) ? feature.geometry.coordinates : [];
    const [longitude, latitude] = coordinates;
    if (!validCoordinate(latitude) || !validCoordinate(longitude)) return null;
    const name = tidy(properties.name);
    const line1 = tidy([properties.housenumber, properties.street].filter(Boolean).join(', ')) || name || tidy(properties.locality) || tidy(properties.city);
    const city = tidy(properties.city || properties.locality || properties.district || properties.county);
    const type = tidy(properties.osm_key).toLowerCase();
    const landmark = ['amenity', 'shop', 'tourism', 'leisure', 'office', 'railway', 'building'].includes(type) ? name : '';
    const displayName = [name, line1 !== name ? line1 : '', properties.district, city, properties.state, properties.postcode].map(tidy).filter(Boolean).join(', ');
    return {
        buildingName: landmark, line1, line2: tidy(properties.district || properties.locality), landmark,
        city, district: tidy(properties.district || properties.county), state: tidy(properties.state), country: tidy(properties.country || 'India'),
        pinCode: String(properties.postcode || '').match(/\d{6}/)?.[0] || '', latitude: Number(latitude), longitude: Number(longitude),
        displayName: displayName || `${latitude}, ${longitude}`
    };
}

function uniqueLocationResults(results, limit) {
    const seen = new Set();
    return results.filter(item => {
        if (!item || !validCoordinate(item.latitude) || !validCoordinate(item.longitude)) return false;
        const key = `${Number(item.latitude).toFixed(5)},${Number(item.longitude).toFixed(5)}`;
        if (seen.has(key)) return false;
        seen.add(key); return true;
    }).slice(0, limit);
}

async function searchLocations(query, { limit = 8 } = {}) {
    const search = tidy(query);
    if (search.length < 3) throw createDeliveryError('Enter at least 3 characters to search for a building, area or PIN code.');
    const resultLimit = Math.min(Math.max(Number(limit) || 8, 1), 10);
    const cached = locationSearchCache.get(search.toLowerCase());
    if (cached && cached.expiresAt > Date.now()) return cached.results.slice(0, resultLimit);
    if (googleEnabled()) {
        const params = new URLSearchParams({ address: `${search}, India`, region: 'in', key: googleServerKey() });
        const google = await requestJson(`https://maps.googleapis.com/maps/api/geocode/json?${params.toString()}`);
        const results = (google?.results || []).slice(0, resultLimit).map(result => {
            const point = result?.geometry?.location || {}; return { ...normaliseGoogleAddress(result, point.lat, point.lng), displayName: tidy(result.formatted_address) };
        }).filter(item => validCoordinate(item.latitude) && validCoordinate(item.longitude) && item.displayName);
        locationSearchCache.set(search.toLowerCase(), { results, expiresAt: Date.now() + LOCATION_SEARCH_CACHE_TTL_MS });
        return results;
    }
    const endpoint = String(process.env.DELIVERY_GEOCODER_URL || 'https://nominatim.openstreetmap.org/search').replace(/\/$/, '');
    const params = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', namedetails: '1', extratags: '1', dedupe: '0', limit: String(resultLimit), countrycodes: 'in', q: search });
    let nominatim = [];
    try {
        const results = await requestJson(`${endpoint}?${params.toString()}`, { headers: { Accept: 'application/json', 'User-Agent': process.env.DELIVERY_USER_AGENT || 'CIRVIO delivery calculator' } });
        nominatim = Array.isArray(results) ? results
        .filter(item => validCoordinate(item?.lat) && validCoordinate(item?.lon))
        .map(item => ({ ...normaliseGeocoderAddress(item, item.lat, item.lon), displayName: tidy(item.display_name) }))
        .filter(item => item.line1 || item.displayName)
        .filter(item => !/(^|[\s,])(xyz|test|unknown|unnamed)(?=$|[\s,])/i.test(item.displayName)) : [];
    } catch (error) {
        // Photon below is a free POI fallback for small landmarks and shops.
        nominatim = [];
    }
    const directMatch = nominatim.some(item => String(item.displayName || '').toLowerCase().includes(search.toLowerCase()));
    let photon = [];
    if (nominatim.length < resultLimit || !directMatch) {
        try {
            const photonUrl = `https://photon.komoot.io/api/?${new URLSearchParams({ q: `${search}, India`, limit: String(resultLimit), lang: 'en' }).toString()}`;
            const response = await requestJson(photonUrl, { headers: { Accept: 'application/json', 'User-Agent': process.env.DELIVERY_USER_AGENT || 'CIRVIO delivery calculator' } });
            photon = (response?.features || []).map(normalisePhotonAddress).filter(Boolean);
        } catch (error) { photon = []; }
    }
    const finalResults = uniqueLocationResults([...nominatim, ...photon], resultLimit);
    if (!finalResults.length) throw createDeliveryError('No matching landmark or address found. Try the landmark with its area or PIN code.', 404);
    locationSearchCache.set(search.toLowerCase(), { results: finalResults, expiresAt: Date.now() + LOCATION_SEARCH_CACHE_TTL_MS });
    return finalResults;
}

async function reverseGeocodeLocation(latitude, longitude) {
    const lat = Number(latitude);
    const lon = Number(longitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
        throw createDeliveryError('Your current location is invalid. Please try again.');
    }
    if (googleEnabled()) {
        const params = new URLSearchParams({ latlng: `${lat},${lon}`, region: 'in', key: googleServerKey() });
        const google = await requestJson(`https://maps.googleapis.com/maps/api/geocode/json?${params.toString()}`);
        const first = google?.results?.[0];
        if (!first) throw createDeliveryError('Google Maps could not identify this location. Move the pin or enter the address manually.');
        const deliveryAddress = normaliseGoogleAddress(first, lat, lon);
        if (!deliveryAddress.city || !deliveryAddress.state) throw createDeliveryError('Google Maps returned an incomplete address. Move the pin or enter the address manually.');
        return deliveryAddress;
    }
    const endpoint = String(process.env.DELIVERY_REVERSE_GEOCODER_URL || 'https://nominatim.openstreetmap.org/reverse').replace(/\/$/, '');
    const params = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', namedetails: '1', zoom: '18', lat: String(lat), lon: String(lon) });
    const result = await requestJson(`${endpoint}?${params.toString()}`, { headers: { Accept: 'application/json', 'User-Agent': process.env.DELIVERY_USER_AGENT || 'CIRVIO delivery calculator' } });
    const deliveryAddress = normaliseGeocoderAddress(result, lat, lon);
    if (!deliveryAddress.line1) throw createDeliveryError('We could not identify an address for this location. Please enter it manually.');
    return deliveryAddress;
}

module.exports = { routeDistanceKm, routeDetails, geocodeAddress, reverseGeocodeLocation, searchLocations };
