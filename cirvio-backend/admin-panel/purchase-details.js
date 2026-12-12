(() => {
    const FALLBACK_API = 'https://cirvio.onrender.com';
    const params = new URLSearchParams(location.search);
    const orderId = params.get('order') || '';
    const productId = params.get('product') || '';
    const token = localStorage.getItem('cirvio_admin_token') || '';
    const esc = value => String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[character]));
    const inr = value => 'Rs ' + Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
    const label = value => String(value || '-').replace(/-/g, ' ').replace(/\b\w/g, character => character.toUpperCase());
    const apiBase = () => {
        const configured = localStorage.getItem('cirvio_admin_api_base') || window.CIRVIO_API_BASE || '';
        if (configured) return configured.replace(/\/$/, '');
        const local = ['localhost', '127.0.0.1'].includes(location.hostname) || /^192\.168\./.test(location.hostname) || /^10\./.test(location.hostname);
        return local ? 'http://localhost:5000' : FALLBACK_API;
    };
    const api = async path => {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 20000);
        try {
            const response = await fetch(apiBase() + path, { signal: controller.signal, headers: { Authorization: 'Bearer ' + token } });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.message || 'Could not load purchase details.');
            return data;
        } catch (error) {
            if (error.name === 'AbortError') throw new Error('Loading took too long. Please retry.');
            if (error instanceof TypeError) throw new Error('Could not connect to CIRVIO. Check your connection and retry.');
            throw error;
        } finally { window.clearTimeout(timer); }
    };
    const routeText = route => route?.available && Number.isFinite(Number(route.distanceKm)) ? Number(route.distanceKm).toFixed(1) + ' km' : 'Unavailable';
    const routeHelp = route => route?.available ? 'Road distance from saved addresses.' : (route?.reason || 'Add a complete address and PIN code to calculate this route.');
    const addressCard = (title, person, point) => `<article class="purchase-route-address"><span>${esc(title)}</span><strong>${esc(person?.name || point?.label || title)}</strong><p>${esc(point?.address || 'Address unavailable')}${point?.pinCode ? '<br>PIN ' + esc(point.pinCode) : ''}</p></article>`;
    const mapLocation = point => Number.isFinite(Number(point?.lat)) && Number.isFinite(Number(point?.lon))
        ? `${Number(point.lat)},${Number(point.lon)}` : String(point?.address || '');
    const directionUrl = (from, to) => 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(mapLocation(from)) + '&destination=' + encodeURIComponent(mapLocation(to)) + '&travelmode=driving';
    let routeData;
    let routeMap;
    let routeLayers;
    let routeStreetLayer;
    let routeLayerControl;
    let routeTileFallbackActive = false;

    function openStreetLayer(url, attribution, maxZoom = 20) {
        // Tile images are only displayed; asking for CORS can make public OSM
        // tiles fail and leave the map grey in desktop/PWA browsers.
        return window.L.tileLayer(url, { subdomains: 'abc', maxZoom, attribution });
    }

    function initialiseMap() {
        const element = document.getElementById('purchaseRouteLeafletMap');
        const loading = document.getElementById('purchaseRouteMapLoading');
        if (!window.L) {
            element.innerHTML = '<div class="purchase-route-map-fallback"><strong>Map could not load</strong><span>Use Open Maps to view this route.</span></div>';
            return null;
        }
        if (loading) loading.hidden = true;
        if (!routeMap) {
            routeMap = window.L.map(element, { zoomControl: false, attributionControl: true, preferCanvas: true }).setView([20.5937, 78.9629], 5);
            // Detailed free street view for roads, buildings, shops and areas.
            routeStreetLayer = openStreetLayer('https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png', '&copy; OpenStreetMap France contributors').addTo(routeMap);
            routeStreetLayer.on('tileerror', () => {
                if (routeTileFallbackActive) return;
                routeTileFallbackActive = true;
                const failedLayer = routeStreetLayer;
                routeMap.removeLayer(failedLayer);
                routeStreetLayer = openStreetLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', '&copy; OpenStreetMap contributors', 19).addTo(routeMap);
                if (routeLayerControl) {
                    routeLayerControl.removeLayer(failedLayer);
                    routeLayerControl.addBaseLayer(routeStreetLayer, 'Detailed streets');
                }
            });
            const neighbourhoods = openStreetLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', '&copy; OpenStreetMap contributors &copy; CARTO');
            const satellite = window.L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
                maxZoom: 19, attribution: 'Tiles &copy; Esri'
            });
            window.L.control.zoom({ position: 'bottomright' }).addTo(routeMap);
            window.L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(routeMap);
            routeLayerControl = window.L.control.layers({ 'Detailed streets': routeStreetLayer, 'Areas & shops': neighbourhoods, Satellite: satellite }, null, { position: 'topright', collapsed: true }).addTo(routeMap);
            routeLayers = window.L.layerGroup().addTo(routeMap);
        }
        return routeMap;
    }

    function placeMarker(point, text, style) {
        if (!point || !Number.isFinite(Number(point.lat)) || !Number.isFinite(Number(point.lon))) return null;
        const marker = window.L.marker([Number(point.lat), Number(point.lon)], {
            icon: window.L.divIcon({ className: 'purchase-route-marker ' + style, html: '<span></span>', iconSize: [22, 22], iconAnchor: [11, 11] })
        }).bindTooltip(esc(text), { direction: 'top', offset: [0, -10] });
        marker.addTo(routeLayers);
        return marker;
    }

    function renderMap(route, definition) {
        const leafletLayer = document.getElementById('purchaseRouteLeafletMap');
        leafletLayer.hidden = false;
        const map = initialiseMap();
        if (!map) return;
        routeLayers.clearLayers();
        const points = Array.isArray(route?.geometry) ? route.geometry
            .filter(point => Array.isArray(point) && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])))
            .map(([lon, lat]) => [Number(lat), Number(lon)]) : [];
        const start = route?.origin || definition.from || null;
        const end = route?.destination || definition.to || null;
        placeMarker(start, definition.from.label || 'Route start', 'start');
        placeMarker(end, definition.to.label || 'Route end', 'end');
        let bounds = [];
        if (points.length > 1) {
            window.L.polyline(points, { color: '#20e7ad', weight: 5, opacity: .9, lineJoin: 'round' }).addTo(routeLayers);
            bounds = points;
        } else {
            [start, end].forEach(point => { if (point && Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lon))) bounds.push([Number(point.lat), Number(point.lon)]); });
            if (bounds.length === 2) {
                window.L.polyline(bounds, { color: '#20e7ad', weight: 4, opacity: .85, dashArray: '10 8' }).addTo(routeLayers);
            }
        }
        if (bounds.length > 1) map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
        else if (bounds.length === 1) map.setView(bounds[0], 15);
        window.setTimeout(() => map.invalidateSize(), 0);
    }

    const setRoute = kind => {
        const definitions = {
            adminToSeller: { from: routeData.locations.admin, to: routeData.locations.seller, title: 'Admin base → seller pickup' },
            sellerToBuyer: { from: routeData.locations.seller, to: routeData.locations.buyer, title: 'Seller pickup → buyer delivery' },
            adminToBuyer: { from: routeData.locations.admin, to: routeData.locations.buyer, title: 'Admin base → buyer delivery' }
        };
        const route = definitions[kind] || definitions.sellerToBuyer;
        const routeInfo = routeData.routes[kind] || {};
        document.querySelectorAll('[data-route]').forEach(button => button.classList.toggle('active', button.dataset.route === kind));
        document.getElementById('purchaseRouteCaption').textContent = route.title + ' · ' + routeText(routeInfo) + '. ' + routeHelp(routeInfo);
        const external = document.getElementById('purchaseRouteExternal');
        if (!mapLocation(route.from) || !mapLocation(route.to)) {
            renderMap(routeInfo, route);
            external.removeAttribute('href'); external.setAttribute('aria-disabled', 'true');
            document.getElementById('purchaseRouteMapNote').textContent = 'Available saved locations are shown. Set the missing pickup or delivery location to calculate the road route.';
            return;
        }
        external.href = directionUrl(route.from, route.to);
        external.removeAttribute('aria-disabled');
        renderMap(routeInfo, route);
        document.getElementById('purchaseRouteMapNote').textContent = routeInfo.estimated
            ? 'The road service is temporarily unavailable, so this straight-line route is an estimate from the saved GPS pins.'
            : routeInfo.geometry?.length > 1
            ? 'Road route is calculated from the saved pickup and delivery addresses. Visible only to CIRVIO staff.'
            : 'Directions are shown from saved pickup and delivery addresses. Open Maps for turn-by-turn navigation.';
    };

    function renderPurchaseData(row, session, locations = null, routeError = '') {
        const product = row.product || {};
        const image = product.images?.[0] || row.img || '';
        const original = Number(product.originalPrice || 0);
        const classification = Object.values(product.classification || {}).filter(Boolean).join(' · ');
        const routeSections = locations ? `
            <section class="purchase-route-section"><div class="purchase-route-section-head"><span class="eyebrow">People and locations</span><span>Order #${esc(String(row.orderId).slice(-8).toUpperCase())}</span></div><div class="purchase-route-addresses">${addressCard('Admin base', session.user, locations.locations.admin)}${addressCard('Seller pickup', row.seller, locations.locations.seller)}${addressCard('Buyer delivery', row.buyer, locations.locations.buyer)}</div></section>
            <section class="purchase-route-section"><span class="eyebrow">Route distances</span><div class="purchase-route-distances"><article><span>Admin → seller</span><strong>${routeText(locations.routes.adminToSeller)}</strong><small>${esc(routeHelp(locations.routes.adminToSeller))}</small></article><article><span>Seller → buyer</span><strong>${routeText(locations.routes.sellerToBuyer)}</strong><small>${esc(routeHelp(locations.routes.sellerToBuyer))}</small></article><article><span>Admin → buyer</span><strong>${routeText(locations.routes.adminToBuyer)}</strong><small>${esc(routeHelp(locations.routes.adminToBuyer))}</small></article></div></section>`
            : `<section class="purchase-route-section purchase-route-route-status"><span class="eyebrow">Route details</span><p>${esc(routeError || 'Loading saved locations and route…')}</p></section>`;
        document.getElementById('purchaseRouteData').innerHTML = `
          <section class="purchase-route-product">${image ? `<img src="${esc(image)}" alt="${esc(row.title || 'Product')}">` : '<span class="purchase-route-no-image">No image</span>'}<div><span class="eyebrow">Product</span><h2>${esc(row.title || 'Listing')}</h2><p>${esc(product.category || 'Uncategorised')} · ${esc(product.condition || 'Condition not set')}</p><strong>Selling ${inr(row.price)}${original ? ' · Original ' + inr(original) : ''}</strong></div></section>
          <section class="purchase-route-facts"><span>Quantity <b>${esc(row.qty || 1)}</b></span><span>Weight <b>${esc(product.shippingWeightKg || 0.5)} kg</b></span><span>Type <b>${esc(label(product.type || 'sell'))}</b></span><span>Payment <b>${esc(label(row.paymentStatus))}</b></span><span>Dispatch <b>${esc(label(row.dispatchStatus))}</b></span><span>Delivery <b>${esc(row.delivery?.finalFee == null ? 'Pending' : inr(row.delivery.finalFee))}</b></span></section>
          ${classification ? `<section class="purchase-route-copy"><span>Study details</span><p>${esc(classification)}</p></section>` : ''}
          ${product.description ? `<section class="purchase-route-copy"><span>Product description</span><p>${esc(product.description)}</p></section>` : ''}
          ${routeSections}`;
    }

    async function load() {
        if (!token || !/^[a-f\d]{24}$/i.test(orderId)) { location.replace('index.html#purchases'); return; }
        try {
            const [session, listing] = await Promise.all([api('/api/auth/me'), api('/api/admin/purchases')]);
            if (!['admin', 'employee'].includes(session.user?.role)) throw new Error('Staff access required.');
            document.getElementById('purchaseRouteUser').textContent = session.user.name || 'CIRVIO staff';
            const row = (listing.purchases || []).find(purchase => String(purchase.orderId) === orderId && (!productId || String(purchase.product?._id || purchase.product || '') === productId));
            if (!row) throw new Error('This purchase could not be found.');
            document.getElementById('purchaseRouteTitle').textContent = row.title || 'Purchase details';
            renderPurchaseData(row, session);
            try {
                routeData = await api('/api/admin/orders/' + encodeURIComponent(orderId) + '/locations?productId=' + encodeURIComponent(productId || row.product?._id || row.product || ''));
                renderPurchaseData(row, session, routeData);
                document.querySelectorAll('[data-route]').forEach(button => button.addEventListener('click', () => setRoute(button.dataset.route)));
                setRoute('sellerToBuyer');
            } catch (routeError) {
                renderPurchaseData(row, session, null, routeError.message || 'Route details could not load.');
                document.getElementById('purchaseRouteCaption').textContent = 'Product data is available. Route details could not load.';
                document.getElementById('purchaseRouteMapNote').textContent = 'Retry the page to load saved location pins.';
            }
        } catch (error) {
            document.getElementById('purchaseRouteData').innerHTML = `<div class="purchase-route-error"><strong>Could not open purchase details</strong><p>${esc(error.message || 'Please return to Purchases and try again.')}</p><button class="row-btn btn-view" type="button" id="retryPurchaseDetails">Retry</button><a class="row-btn btn-view" href="index.html#purchases">Back to Purchases</a></div>`;
            document.getElementById('retryPurchaseDetails')?.addEventListener('click', load, { once: true });
            document.getElementById('purchaseRouteTitle').textContent = 'Purchase unavailable';
        }
    }
    load();
})();
