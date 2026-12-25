/* ============================================================
   CIRVIO â€” shared header / footer / nav behaviour
   Loaded on every page so navigation, search, wishlist and the
   mobile menu behave identically site-wide.
============================================================ */

/* ---------- tiny persisted store (wishlist count, listings a
   student has posted, profile info) so it carries across pages ---------- */
window.CIRVIO_PLACEHOLDER_IMAGE = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360"><rect width="480" height="360" fill="#eeeadd"/><path d="M180 110h120v140H180zM200 145h80m-80 25h80m-80 25h50" fill="none" stroke="#77745e" stroke-width="6"/><text x="240" y="290" text-anchor="middle" font-family="sans-serif" font-size="16" fill="#575442">Image unavailable</text></svg>');

function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function showDataState(container, { loading = false, title = '', message = '', retry } = {}) {
    container.setAttribute('aria-busy', String(loading));
    container.innerHTML = `<div class="data-state" role="status" aria-live="polite">
        <strong>${escapeHTML(title || (loading ? 'Loading listings...' : 'Unable to load listings'))}</strong>
        ${message ? `<p>${escapeHTML(message)}</p>` : ''}
        ${loading ? '<div class="data-skeletons" aria-hidden="true">' + '<div class="data-skeleton"></div>'.repeat(4) + '</div>' : ''}
        ${retry ? '<button type="button" class="btn btn-terracotta data-retry">Try again</button>' : ''}
    </div>`;
    if (retry) container.querySelector('.data-retry').addEventListener('click', retry);
}

document.addEventListener('error', event => {
    const img = event.target;
    if (img.tagName !== 'IMG' || img.dataset.fallbackApplied) return;
    img.dataset.fallbackApplied = 'true';
    img.src = window.CIRVIO_PLACEHOLDER_IMAGE;
}, true);

const CirvioStore = {
    _read(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (e) {
            return fallback;
        }
    },
    _write(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
    },
    getWishlist() { return this._read('cirvio_wishlist', []); },
    setWishlist(arr) { this._write('cirvio_wishlist', arr); },
    getListings() { return this._read('cirvio_my_listings', []); },
    setListings(arr) { this._write('cirvio_my_listings', arr); },

    /* ---------- CIRVIO review/approval reasons (used when a listing is declined) ---------- */
    REJECT_REASONS: [
        'Photos are unclear â€” please upload sharper, well-lit images of the item.',
        'Listing title and description don\u2019t match â€” please double check the details.',
        'Price seems inconsistent with the condition described â€” please review it.',
        'Category or condition details are missing â€” please fill these in fully.',
        'This item doesn\u2019t meet CIRVIO\u2019s marketplace guidelines for study material.'
    ],

    /* Admin approval is backend-owned. This remains as a no-op for older
       pages that still call it while they load backend listings. */
    processApprovals() {
        return false;
    },
    getProfile() {
        return this._read('cirvio_profile', {});
    },
    setProfile(p) { this._write('cirvio_profile', p); },
    /* every buyer/seller enquiry is a message TO CIRVIO â€” students never
       get each other's contact details directly, CIRVIO relays it */
    getMessages() { return this._read('cirvio_messages', []); },
    setMessages(arr) { this._write('cirvio_messages', arr); },
    getNotifications() { return this._read('cirvio_notifications', []); },
    setNotifications(arr) { this._write('cirvio_notifications', arr); },
    /* ---------- cart (persists across pages) ---------- */
    getCart() { return this._read('cirvio_cart', []).map(item => ({ ...item, qty: 1 })); },
    setCart(arr) { this._write('cirvio_cart', arr); }
};

function wishlistIds() {
    return CirvioStore.getWishlist().map(String);
}

function isWishlisted(id) {
    return wishlistIds().includes(String(id));
}

function toggleWishlist(id) {
    const list = CirvioStore.getWishlist();
    if (isWishlisted(id)) {
        CirvioStore.setWishlist(list.filter(x => String(x) !== String(id)));
        refreshWishBadge();
        return false;
    }
    CirvioStore.setWishlist([...list, id]);
    refreshWishBadge();
    return true;
}

window.CirvioWishlist = { ids: wishlistIds, has: isWishlisted, toggle: toggleWishlist };

/* ---------- header scroll shrink ---------- */
function initHeaderScroll() {
    const header = document.getElementById('siteHeader');
    if (!header) return;
    const onScroll = () => header.classList.toggle('scrolled', window.scrollY > 30);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
}

/* ---------- search suggest dropdown ---------- */
let headerSearchProducts = [];
function setSearchSuggestions(products) {
    headerSearchProducts = Array.isArray(products) ? products : [];
}

function updateHeaderLocation() {
    const city = CirvioStore.getProfile().city;
    document.querySelectorAll('[data-header-location]').forEach(el => {
        el.textContent = city ? String(city) : 'All locations';
    });
}

function initHeaderSearch() {
    const searchInput = document.getElementById('searchInput');
    const searchSuggest = document.getElementById('searchSuggest');
    if (!searchInput || !searchSuggest) return;

    function showSuggestions() {
        const query = searchInput.value.trim().toLowerCase();
        const titles = [...new Set(headerSearchProducts.filter(p => !query || p.title.toLowerCase().includes(query) || p.cat.toLowerCase().includes(query)).map(p => p.title))].slice(0, 5);
        searchSuggest.innerHTML = titles.length ? '<div class="sg-label">Available listings</div>' + titles.map(title => `<button type="button" class="sg-item" data-q="${escapeHTML(title)}">${escapeHTML(title)}</button>`).join('') : '';
        searchSuggest.hidden = !titles.length;
        searchSuggest.classList.toggle('open', titles.length > 0);
    }
    searchInput.addEventListener('focus', showSuggestions);
    searchInput.addEventListener('input', showSuggestions);
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.header-search')) searchSuggest.classList.remove('open');
    });
    searchSuggest.addEventListener('click', (e) => {
        const item = e.target.closest('.sg-item');
        if (!item) return;
        searchInput.value = item.dataset.q;
        searchSuggest.classList.remove('open');
        goToBrowseWithQuery(item.dataset.q);
    });
    searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            searchSuggest.classList.remove('open');
            goToBrowseWithQuery(searchInput.value.trim());
        }
    });
}

/* Search always resolves to the homepage browse grid â€” if we're
   already there, scroll + filter in place; otherwise navigate with ?q= */
function goToBrowseWithQuery(q) {
    const onHome = /(^|\/)index\.html$|\/$/.test(location.pathname) || location.pathname.endsWith('/cirvio/') || document.getElementById('productGrid');
    if (document.getElementById('productGrid')) {
        document.getElementById('browse').scrollIntoView({ behavior: 'smooth' });
        if (window.renderProducts) { window.__cirvioSearchQ = q; window.renderProducts(); }
    } else {
        window.location.href = 'index.html' + (q ? ('?q=' + encodeURIComponent(q)) : '') + '#browse';
    }
}

/* ---------- mobile menu ---------- */
function initMobileMenu() {
    const menuBtn = document.getElementById('menuBtn');
    const mobileMenu = document.getElementById('mobileMenu');
    if (!menuBtn || !mobileMenu) return;

    function openMobileMenu() {
        mobileMenu.classList.add('open');
        menuBtn.classList.add('open');
        menuBtn.setAttribute('aria-expanded', 'true');
        document.body.style.overflow = 'hidden';
    }
    function closeMobileMenu() {
        mobileMenu.classList.remove('open');
        menuBtn.classList.remove('open');
        menuBtn.setAttribute('aria-expanded', 'false');
        document.body.style.overflow = '';
    }
    menuBtn.addEventListener('click', openMobileMenu);
    const closeBtn = document.getElementById('closeMenuBtn');
    if (closeBtn) closeBtn.addEventListener('click', closeMobileMenu);
    mobileMenu.addEventListener('click', (e) => { if (e.target === mobileMenu) closeMobileMenu(); });
    mobileMenu.querySelectorAll('a').forEach(a => a.addEventListener('click', closeMobileMenu));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMobileMenu(); });
}

/* ---------- wishlist badge sync (header + mobile panel) ---------- */
function refreshWishBadge() {
    const count = CirvioStore.getWishlist().length;
    const ids = ['wishCount', 'mpWishCount'];
    ids.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.textContent = count;
    });
}

/* ---------- messages badge sync (header + mobile panel) ---------- */
function currentUserId() {
    const profile = CirvioStore.getProfile();
    return String(profile.id || profile._id || '');
}

function isOwnMessage(m) {
    const uid = currentUserId();
    if (m.from === 'user') return true;
    return !!(uid && m.senderId && String(m.senderId) === uid);
}

function refreshMsgBadge() {
    const count = CirvioStore.getMessages().filter(m => !isOwnMessage(m) && !m.read).length;
    ['msgCount', 'mpMsgCount'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = count;
        el.style.display = count > 0 ? '' : 'none';
    });
}

let listingUnreadExtra = 0;
function refreshNotificationBadge() {
    const count = CirvioStore.getNotifications().filter(n => !n.read).length + listingUnreadExtra;
    ['notifCount', 'mpNotifCount'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = count;
        el.style.display = count > 0 ? '' : 'none';
    });
}

function initNotificationLinks() {
    ensureNotificationPanel();
    document.querySelectorAll('.header-actions button[aria-label="Notifications"], .mp-quick-item[href="#"]').forEach((el) => {
        const label = (el.textContent || el.getAttribute('aria-label') || '').toLowerCase();
        if (!label.includes('notification')) return;
        el.dataset.notificationTrigger = 'true';
        el.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            toggleNotificationPanel();
        });
    });
    if (!notificationClickListenerStarted) {
        notificationClickListenerStarted = true;
        document.addEventListener('click', (e) => {
            const trigger = e.target.closest('[data-notification-trigger], button[aria-label="Notifications"]');
            if (!trigger) return;
            e.preventDefault();
            e.stopPropagation();
            toggleNotificationPanel();
        });
    }
}

function ensureNotificationPanel() {
    if (document.getElementById('notificationPanel')) return;
    const panel = document.createElement('div');
    panel.id = 'notificationPanel';
    panel.className = 'notification-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Notifications');
    panel.innerHTML = `
        <div class="np-head">
            <strong>Notifications</strong>
            <button type="button" id="npMarkRead">Mark read</button>
        </div>
        <div class="np-push-controls"><a href="profile.html#notifications">Notification settings</a></div>
        <div class="np-list" id="npList"></div>
        <a class="np-status-link" href="status.html">View listing status</a>
    `;
    document.body.appendChild(panel);
    setupWebsitePush();
    document.getElementById('npMarkRead').addEventListener('click', async () => {
        try {
            if (localStorage.getItem('cirvio_token')) await CirvioAPI.request('/api/notifications/read-all', { method: 'PUT' });
        } catch (error) { showToast(error.message || 'Could not mark notifications read'); return; }
        listingUnreadExtra = 0;
        CirvioStore.setNotifications(CirvioStore.getNotifications().map(n => ({ ...n, read: true })));
        refreshNotificationBadge();
        renderNotificationPanel();
    });
    document.getElementById('npList').addEventListener('click', event => {
        const item = event.target.closest('[data-notification-id]');
        if (!item) return;
        CirvioStore.setNotifications(CirvioStore.getNotifications().map(notification => notification.id === item.dataset.notificationId ? { ...notification, read: true } : notification));
        const notification = CirvioStore.getNotifications().find(entry => entry.id === item.dataset.notificationId);
        if (notification?.backendId) markStoredNotificationRead(notification.backendId);
        refreshNotificationBadge();
    });
    document.addEventListener('click', (e) => {
        if (!panel.classList.contains('open')) return;
        if (e.target.closest('#notificationPanel') || e.target.closest('[data-notification-trigger], button[aria-label="Notifications"]')) return;
        panel.classList.remove('open');
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') panel.classList.remove('open');
    });
}

function renderNotificationPanel() {
    const list = document.getElementById('npList');
    if (!list) return;
    const notifications = CirvioStore.getNotifications();
    list.innerHTML = notifications.length ? notifications.map(n => `
        <a class="np-item ${n.read ? '' : 'unread'}" data-notification-id="${botEsc(n.id)}" href="${botEsc(n.link || 'status.html')}">
            <span>${botEsc(n.title || 'CIRVIO update')}</span>
            <p>${botEsc(n.text || 'Your listing status has changed.')}</p>
            <small>${n.createdAt ? new Date(n.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Just now'}</small>
        </a>
    `).join('') : '<div class="np-empty">No notifications yet.</div>';
}

function toggleNotificationPanel() {
    ensureNotificationPanel();
    renderNotificationPanel();
    document.getElementById('notificationPanel').classList.toggle('open');
}

let websitePushLoading = false;
const pushPromptPreferenceKey = 'cirvio_push_prompt_site_v1';
function renderWebsitePush(state) {
    document.querySelectorAll('[data-push-toggle]').forEach(button => {
        button.disabled = !state.supported || state.busy;
        button.textContent = state.busy ? 'Please wait...' : (state.enabled ? 'Disable notifications' : 'Enable notifications');
        button.setAttribute('aria-pressed', String(state.enabled));
    });
    document.querySelectorAll('[data-push-status]').forEach(status => { status.textContent = state.message; });
    const prompt = document.getElementById('notificationEnablePrompt');
    if (!prompt) return;
    const enable = prompt.querySelector('[data-push-enable]');
    enable.disabled = !state.supported || state.busy;
    enable.textContent = state.busy ? 'Please wait...' : (CirvioAPI.token() ? 'Enable notifications' : 'Sign in to enable');
    if (state.enabled) {
        CirvioStore._write(pushPromptPreferenceKey, {});
        if (prompt.open) prompt.close();
    }
}

function setupWebsitePushPrompt() {
    if (document.getElementById('notificationEnablePrompt') || location.pathname.endsWith('/login.html')) return;
    const prompt = document.createElement('dialog');
    prompt.id = 'notificationEnablePrompt';
    prompt.className = 'notification-enable-prompt';
    prompt.setAttribute('aria-labelledby', 'notificationPromptTitle');
    prompt.setAttribute('aria-describedby', 'notificationPromptDescription');
    prompt.innerHTML = `
        <div class="notification-prompt-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg></div>
        <h2 id="notificationPromptTitle">Stay updated with CIRVIO</h2>
        <p id="notificationPromptDescription">Enable phone notifications for new messages, listing reviews, approvals and buyer orders, even when CIRVIO is closed.</p>
        <p class="notification-prompt-note">You can change this anytime in Profile â†’ Settings.</p>
        <p data-push-status role="status" aria-live="polite"></p>
        <div class="notification-prompt-actions">
            <button type="button" class="btn btn-outline" data-push-later>Not now</button>
            <button type="button" class="btn btn-primary" data-push-enable>Enable notifications</button>
        </div>
    `;
    document.body.appendChild(prompt);
    prompt.querySelector('[data-push-later]').addEventListener('click', () => prompt.close());
    prompt.addEventListener('close', () => {
        if (!window.CirvioPush?.state().enabled) CirvioStore._write(pushPromptPreferenceKey, { until: Date.now() + 7 * 24 * 60 * 60 * 1000 });
    });
    prompt.querySelector('[data-push-enable]').addEventListener('click', () => {
        if (!CirvioAPI.token()) {
            const current = (location.pathname.split('/').pop() || 'index.html') + location.search + location.hash;
            location.href = 'login.html?next=' + encodeURIComponent(current);
            return;
        }
        window.CirvioPush?.enable();
    });
}

function maybeShowWebsitePushPrompt() {
    const state = window.CirvioPush?.state();
    const preference = CirvioStore._read(pushPromptPreferenceKey, {});
    const prompt = document.getElementById('notificationEnablePrompt');
    if (!prompt || !state?.supported || state.busy || state.enabled || state.permission === 'denied' || preference.off || Number(preference.until) > Date.now()) return;
    if (document.getElementById('notificationSettings')?.getClientRects().length) return;
    if (document.querySelector('dialog[open], .modal-overlay.open')) return;
    prompt.showModal();
}

function needsDeliveryAddress(profile = {}) {
    const address = profile.deliveryAddress || {};
    return String(address.line1 || '').trim().length < 5 || !/^\d{6}$/.test(String(address.pinCode || '').trim());
}

function showDeliveryAddressPrompt() {
    const profile = CirvioStore.getProfile();
    if (!CirvioAPI.token() || ['admin', 'employee'].includes(profile.role) || !needsDeliveryAddress(profile)) return;
    if (location.pathname.endsWith('/login.html') || location.pathname.endsWith('/profile.html') || document.getElementById('deliveryAddressPrompt') || document.querySelector('dialog[open], .modal-overlay.open')) return;
    const prompt = document.createElement('dialog');
    prompt.id = 'deliveryAddressPrompt';
    prompt.className = 'notification-enable-prompt delivery-address-prompt';
    prompt.innerHTML = `
        <div class="notification-prompt-icon" aria-hidden="true">âŒ–</div>
        <h2>Add your delivery address</h2>
        <p>Save your address and PIN code so CIRVIO can calculate the road distance from a seller's pickup address to your delivery address.</p>
        <p class="notification-prompt-note">You can use your current GPS location, review the address, and save it in Profile.</p>
        <div class="notification-prompt-actions"><button type="button" class="btn btn-outline" data-address-later>Later</button><a class="btn btn-primary" href="profile.html#settings">Add address</a></div>`;
    document.body.appendChild(prompt);
    prompt.querySelector('[data-address-later]').addEventListener('click', () => prompt.close());
    prompt.addEventListener('close', () => prompt.remove());
    prompt.showModal();
}

function setupWebsitePush() {
    if (websitePushLoading || window.CirvioPush) return;
    websitePushLoading = true;
    setupWebsitePushPrompt();
    document.querySelectorAll('[data-push-toggle]').forEach(button => {
        if (button.dataset.pushBound) return;
        button.dataset.pushBound = 'true';
        button.addEventListener('click', async () => {
            if (!window.CirvioPush) { setupWebsitePush(); return; }
            const wasEnabled = window.CirvioPush.state().enabled;
            await window.CirvioPush.toggle();
            if (wasEnabled && !window.CirvioPush.state().enabled) CirvioStore._write(pushPromptPreferenceKey, { off: true });
        });
    });
    renderWebsitePush({ supported: true, busy: true, enabled: false, message: 'Checking notification settings...' });
    function ready() {
        websitePushLoading = false;
        if (!window.CirvioPush) window.CirvioPush = createCirvioPushClient({ api: (path, options) => CirvioAPI.request(path, options), token: () => CirvioAPI.token(), app: 'site', worker: 'sw.js', scope: './', onChange: renderWebsitePush });
        window.CirvioPush.ready.then(() => setTimeout(maybeShowWebsitePushPrompt, 1500));
    }
    if (window.createCirvioPushClient) { ready(); return; }
    const script = document.createElement('script');
    script.src = (window.CIRVIO_API_BASE_ACTIVE || window.CIRVIO_API_BASE).replace(/\/$/, '') + '/admin/push-client.js?v=2';
    script.onload = ready;
    script.onerror = () => {
        websitePushLoading = false;
        script.remove();
        renderWebsitePush({ supported: true, busy: false, enabled: false, message: 'Notification setup could not load. Check your connection and use Enable notifications to retry.' });
    };
    document.head.appendChild(script);
}

function markStoredNotificationRead(id) {
    return CirvioAPI.request('/api/notifications/' + encodeURIComponent(id) + '/read', { method: 'PUT', keepalive: true })
        .then(() => {
            CirvioStore.setNotifications(CirvioStore.getNotifications().map(notification => notification.backendId === id ? { ...notification, read: true } : notification));
            refreshNotificationBadge(); renderNotificationPanel();
        }).catch(() => { /* The next sync restores the authoritative unread state if saving fails. */ });
}

async function syncStoredNotifications({ silent = true } = {}) {
    const token = localStorage.getItem('cirvio_token');
    if (!token || !window.CirvioAPI) return;
    try {
        const { notifications, unreadCount } = await CirvioAPI.request('/api/notifications');
        if (token !== localStorage.getItem('cirvio_token') || !Array.isArray(notifications)) return;
        const current = CirvioStore.getNotifications();
        const previousIds = new Set(current.map(notification => notification.backendId));
        const other = current.filter(notification => notification.type !== 'listing' && !['viewed', 'approved', 'rejected', 'buyer-selected'].includes(notification.status));
        listingUnreadExtra = Math.max(0, Number(unreadCount || 0) - notifications.filter(notification => !notification.read).length);
        CirvioStore.setNotifications([...notifications, ...other].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)).slice(0, 200));
        refreshNotificationBadge(); renderNotificationPanel();
        window.dispatchEvent(new CustomEvent('cirvio:notifications-synced'));
        const latest = notifications.find(notification => !notification.read && !previousIds.has(notification.backendId));
        if (!silent && latest) showToast(latest.title);
    } catch (error) { console.warn('Could not sync listing notifications:', error.message); }
}
window.CirvioNotifications = { sync: syncStoredNotifications, markRead: markStoredNotificationRead };
navigator.serviceWorker?.addEventListener('message', event => {
    if (event.data?.type !== 'OPEN_LISTING_STATUS') return;
    const id = String(event.data.productId || '');
    if (!/^[a-f\d]{24}$/i.test(id)) return;
    if (window.CirvioListingStatus) window.CirvioListingStatus.open(id, event.data.notificationId);
});

let listingNotificationPollStarted = false;
let notificationClickListenerStarted = false;

function syncLocalListingsWithBackend(backendListings, { silent = true } = {}) {
    const localDrafts = CirvioStore.getListings().filter(l => l.status === 'draft');

    CirvioStore.setListings([...backendListings, ...localDrafts]);
    refreshNotificationBadge();
    refreshMsgBadge();
    window.dispatchEvent(new CustomEvent('cirvio:listings-synced', { detail: { listings: backendListings } }));
}
window.CirvioListings = { syncLocalListingsWithBackend };

async function syncListingStatusNotifications({ silent = true } = {}) {
    if (!window.CirvioAPI || !window.cirvioProductToListing || !localStorage.getItem('cirvio_token')) return;
    const token = localStorage.getItem('cirvio_token');
    try {
        const { products } = await CirvioAPI.myListings();
        if (token !== localStorage.getItem('cirvio_token')) return;
        const backendListings = (products || []).map(cirvioProductToListing);
        syncLocalListingsWithBackend(backendListings, { silent });
    } catch (err) {
        console.warn('Could not sync listing notifications:', err.message);
    }
}

function startListingNotificationPoll() {
    if (listingNotificationPollStarted || !localStorage.getItem('cirvio_token')) return;
    listingNotificationPollStarted = true;
    syncListingStatusNotifications();
    syncStoredNotifications();
    setInterval(() => syncStoredNotifications({ silent: false }), 10000);
    setInterval(() => syncListingStatusNotifications({ silent: false }), 45000);
}

/* ============================================================
   CART â€” add to cart, cart sidebar (drawer), place order.
   Works site-wide: any button with data-add-cart + data-id/
   data-title/data-price/data-img automatically adds that item,
   no extra per-page wiring required.
============================================================ */

/* Free Google Maps iframe picker. The iframe is display-only; GPS and address
   search provide the authoritative coordinates until the API-key picker is enabled. */
function googleMapEmbedSource(lat, lon, zoom = 16, query = '') {
    const hasPoint = usableCoordinate(lat, -90, 90) && usableCoordinate(lon, -180, 180);
    const target = hasPoint ? String(lat) + ',' + String(lon) : (String(query || '').trim() || 'Mumbai, India');
    return 'https://www.google.com/maps?output=embed&hl=en&q=' + encodeURIComponent(target) + '&z=' + zoom;
}
function loadInteractiveMapLibrary() {
    if (window.L) return Promise.resolve(window.L);
    if (window.__cirvioLeafletPromise) return window.__cirvioLeafletPromise;
    window.__cirvioLeafletPromise = new Promise((resolve, reject) => {
        if (!document.querySelector('link[data-cirvio-leaflet]')) {
            const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'vendor/leaflet/leaflet.css'; link.dataset.cirvioLeaflet = '1'; document.head.appendChild(link);
        }
        const script = document.createElement('script'); script.src = 'vendor/leaflet/leaflet.js'; script.onload = () => resolve(window.L); script.onerror = reject; document.head.appendChild(script);
    });
    return window.__cirvioLeafletPromise;
}
function usableCoordinate(value, min, max) { return value !== null && value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= min && Number(value) <= max; }
function locationText(address = {}) { return [address.buildingName, address.line1, address.line2, address.landmark, address.city, address.state, address.pinCode].filter(Boolean).join(', '); }
function locationErrorMessage(error) {
    if (error?.code === 1) return 'Allow location access in your browser settings, then try again.';
    if (error?.code === 2) return 'Your phone could not find a GPS signal. Move near a window or search your address.';
    if (error?.code === 3) return 'Location took too long. Check GPS/mobile data and try again.';
    return 'Could not read your current location. Search for your address instead.';
}
function getDeviceLocation() {
    if (!navigator.geolocation) return Promise.reject(new Error('Location is not available in this browser. Search for your address instead.'));
    const locate = options => new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, options));
    return locate({ enableHighAccuracy: true, maximumAge: 0, timeout: 14000 }).catch(error => {
        if (error?.code === 1) throw error;
        return locate({ enableHighAccuracy: false, maximumAge: 300000, timeout: 10000 });
    });
}
window.CirvioLocation = { getDeviceLocation, locationErrorMessage };
window.CirvioLocationPicker = {
    async open({ title = 'Choose exact location', initialAddress = {}, locateOnOpen = false } = {}) {
        if (!window.CirvioAPI?.lookupDeliveryLocation) throw new Error('Please sign in to choose a location');
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.className = 'location-picker-overlay';
            overlay.innerHTML = '<section class="location-picker" role="dialog" aria-modal="true" aria-label="' + escapeHTML(title) + '"><header><div><strong>' + escapeHTML(title) + '</strong><span>Tap anywhere on the map to place the delivery pin, or search/GPS for a faster result.</span></div><button type="button" class="btn-icon" data-location-close aria-label="Close">&times;</button></header><div class="location-picker-search"><label class="sr-only" for="locationSearchInput">Search location</label><input id="locationSearchInput" type="search" data-location-search autocomplete="off" placeholder="Search building, area, landmark or PIN code"><div class="location-search-results" data-location-results hidden role="listbox" aria-label="Location suggestions"></div></div><div class="location-picker-map-wrap"><div class="location-picker-interactive-map" data-location-interactive-map aria-label="Interactive location map"></div><iframe class="location-picker-google-map location-picker-google-preview" data-location-google-map title="Google Maps preview" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe><div class="location-picker-map-actions"><button type="button" class="location-picker-gps" data-location-gps>Use my current location</button><button type="button" class="btn btn-outline" data-location-open-map>Open in Google Maps</button></div></div><div class="location-picker-address" data-location-address><strong>Tap the map, search an address or use GPS</strong><span>The selected pin will be reverse-geocoded for review before saving.</span></div><footer><button type="button" class="btn btn-outline" data-location-cancel>Cancel</button><button type="button" class="btn btn-terracotta" data-location-save disabled>Confirm location</button></footer></section>';
            document.body.appendChild(overlay);
            const frame = overlay.querySelector('[data-location-google-map]');
            const interactiveElement = overlay.querySelector('[data-location-interactive-map]');
            const status = overlay.querySelector('[data-location-address]');
            const save = overlay.querySelector('[data-location-save]');
            const searchInput = overlay.querySelector('[data-location-search]');
            const resultsElement = overlay.querySelector('[data-location-results]');
            const initialLat = usableCoordinate(initialAddress.latitude, -90, 90) ? Number(initialAddress.latitude) : 19.076;
            const initialLon = usableCoordinate(initialAddress.longitude, -180, 180) ? Number(initialAddress.longitude) : 72.8777;
            let selected = null; let lookupRevision = 0; let searchTimer = null; let searchRevision = 0; let interactiveMap = null; let interactiveMarker = null;
            const mergeSelectedAddress = (lookupAddress = {}, preferredAddress = {}, latitude, longitude) => {
                const next = { ...lookupAddress };
                // Keep the named landmark/building selected in search. Reverse
                // geocoders can return only the nearest road, which should not
                // replace a more specific search result chosen by the user.
                ['buildingName', 'line1', 'line2', 'landmark', 'city', 'district', 'state', 'country', 'pinCode', 'placeId', 'formattedAddress'].forEach(key => {
                    const value = preferredAddress[key];
                    if (value !== undefined && value !== null && String(value).trim()) next[key] = value;
                });
                next.latitude = Number(latitude); next.longitude = Number(longitude);
                return next;
            };
            const close = (value = null) => { overlay.remove(); resolve(value); };
            const updateMap = (lat, lon, zoom = 16, query = '') => {
                const source = googleMapEmbedSource(lat, lon, zoom, query);
                if (frame.dataset.location !== source) { frame.src = source; frame.dataset.location = source; }
                if (interactiveMap && usableCoordinate(lat, -90, 90) && usableCoordinate(lon, -180, 180)) {
                    interactiveMap.setView([Number(lat), Number(lon)], Math.max(13, Math.min(19, Number(zoom) || 16)));
                    if (interactiveMarker) interactiveMarker.setLatLng([Number(lat), Number(lon)]);
                    else interactiveMarker = window.L.marker([Number(lat), Number(lon)], { icon: window.L.divIcon({ className: 'cirvio-location-pin', html: '<span></span>', iconSize: [24, 32], iconAnchor: [12, 31] }) }).addTo(interactiveMap);
                }
            };
            const browserReverseLookup = async (lat, lon) => {
                const response = await fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&accept-language=en&lat=' + encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lon), { headers: { Accept: 'application/json' } });
                if (!response.ok) throw new Error('Reverse lookup failed');
                const data = await response.json(); const a = data.address || {};
                return { buildingName: a.building || a.shop || a.amenity || '', line1: [a.house_number, a.road].filter(Boolean).join(' '), landmark: a.neighbourhood || a.suburb || '', city: a.city || a.town || a.village || a.municipality || '', district: a.state_district || a.county || '', state: a.state || '', country: a.country || 'India', pinCode: a.postcode || '', formattedAddress: data.display_name || '' };
            };
            const lookup = async (lat, lon, preferredAddress = {}) => {
                const revision = ++lookupRevision; save.disabled = true;
                status.innerHTML = '<strong>Finding address...</strong><span>Checking the selected location.</span>';
                try {
                    const result = await CirvioAPI.lookupDeliveryLocation(lat, lon);
                    if (revision !== lookupRevision) return;
                    selected = mergeSelectedAddress(result.deliveryAddress || {}, preferredAddress, lat, lon);
                    const text = locationText(selected);
                    const incomplete = result.addressLookupUnavailable || !selected.line1 || !selected.city || !selected.state || !/^\d{6}$/.test(String(selected.pinCode || ''));
                    const enteredPin = String(initialAddress.pinCode || '').trim();
                    const pinSuggestion = /^\d{6}$/.test(enteredPin) && selected.pinCode && selected.pinCode !== enteredPin
                        ? ' GPS suggests PIN ' + escapeHTML(selected.pinCode) + '. Keep your entered PIN ' + escapeHTML(enteredPin) + ' unless you have confirmed the suggested PIN.' : '';
                    status.innerHTML = '<strong>' + escapeHTML(text || 'Location selected') + '</strong><span>' + (incomplete ? 'Enter missing building, street, city or PIN before saving.' : 'Address suggested from the selected point. Review flat, building and PIN before saving.') + pinSuggestion + '</span>';
                    save.disabled = false;
                } catch (error) {
                    if (revision !== lookupRevision) return;
                    try {
                        const fallback = await browserReverseLookup(lat, lon);
                        if (revision !== lookupRevision) return;
                        selected = mergeSelectedAddress(fallback, preferredAddress, lat, lon);
                        status.innerHTML = '<strong>' + escapeHTML(locationText(selected) || 'Location selected') + '</strong><span>Address found from the selected pin. Review your flat, building and PIN before saving.</span>';
                    } catch {
                        selected = { ...preferredAddress, latitude: lat, longitude: lon, geocodedAt: new Date().toISOString() };
                        status.innerHTML = '<strong>Pin selected</strong><span>Enter or review your building, street, city and PIN manually before saving.</span>';
                    }
                    save.disabled = false;
                }
            };
            const movePin = (lat, lon, preferredAddress = {}) => { updateMap(lat, lon, 17); lookup(lat, lon, preferredAddress); };
            const renderSearchResults = (results = [], message = '') => {
                if (message) { resultsElement.innerHTML = '<p>' + escapeHTML(message) + '</p>'; resultsElement.hidden = false; return; }
                if (!results.length) { resultsElement.innerHTML = '<p>No matching place found. Try a nearby landmark or PIN code.</p>'; resultsElement.hidden = false; return; }
                resultsElement.innerHTML = results.map((item, index) => '<button type="button" role="option" data-location-result="' + index + '"><strong>' + escapeHTML(item.buildingName || item.line1 || 'Selected place') + '</strong><span>' + escapeHTML(item.displayName || locationText(item)) + '</span></button>').join('');
                resultsElement.hidden = false;
                resultsElement.querySelectorAll('[data-location-result]').forEach(button => button.addEventListener('click', () => {
                    const item = results[Number(button.dataset.locationResult)];
                    if (!item) return;
                    searchInput.value = item.buildingName || item.line1 || item.displayName || '';
                    resultsElement.hidden = true; movePin(item.latitude, item.longitude, item);
                }));
            };
            searchInput.addEventListener('input', () => {
                clearTimeout(searchTimer); const query = searchInput.value.trim(); const revision = ++searchRevision;
                if (query.length < 3) { resultsElement.hidden = true; resultsElement.innerHTML = ''; return; }
                searchTimer = setTimeout(async () => {
                    renderSearchResults([], 'Searching locations...');
                    try {
                        const response = await CirvioAPI.searchLocations(query);
                        if (revision === searchRevision) renderSearchResults(Array.isArray(response.results) ? response.results : []);
                    } catch (error) { if (revision === searchRevision) renderSearchResults([], error.message || 'Could not search locations. Please try again.'); }
                }, 350);
            });
            overlay.querySelector('[data-location-close]').addEventListener('click', () => close());
            overlay.querySelector('[data-location-cancel]').addEventListener('click', () => close());
            overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
            save.addEventListener('click', () => selected && close({ address: selected }));
            overlay.querySelector('[data-location-open-map]').addEventListener('click', () => {
                const target = selected && usableCoordinate(selected.latitude, -90, 90) && usableCoordinate(selected.longitude, -180, 180)
                    ? `${selected.latitude},${selected.longitude}` : (searchInput.value.trim() || locationText(initialAddress) || 'Mumbai, India');
                window.open('https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(target), '_blank', 'noopener');
            });
            const useCurrentLocation = async () => {
                status.innerHTML = '<strong>Getting your location...</strong><span>Allow location access when your browser asks.</span>';
                try {
                    const position = await getDeviceLocation();
                    const { latitude, longitude, accuracy } = position.coords;
                    movePin(latitude, longitude);
                    if (Number.isFinite(accuracy) && accuracy > 80) status.innerHTML = '<strong>GPS location found</strong><span>Accuracy is about ' + Math.round(accuracy) + ' metres. Review the full address before confirming.</span>';
                } catch (error) { status.innerHTML = '<strong>Location unavailable</strong><span>' + escapeHTML(locationErrorMessage(error)) + '</span>'; }
            };
            overlay.querySelector('[data-location-gps]').addEventListener('click', useCurrentLocation);
            updateMap(initialLat, initialLon, usableCoordinate(initialAddress.latitude, -90, 90) ? 16 : 11, usableCoordinate(initialAddress.latitude, -90, 90) ? '' : locationText(initialAddress));
            loadInteractiveMapLibrary().then(L => {
                if (!overlay.isConnected || !L) return;
                interactiveMap = L.map(interactiveElement, { zoomControl: true, attributionControl: true }).setView([initialLat, initialLon], usableCoordinate(initialAddress.latitude, -90, 90) ? 16 : 11);
                L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(interactiveMap);
                interactiveMarker = L.marker([initialLat, initialLon], { icon: L.divIcon({ className: 'cirvio-location-pin', html: '<span></span>', iconSize: [24, 32], iconAnchor: [12, 31] }) }).addTo(interactiveMap);
                interactiveMap.on('click', event => movePin(event.latlng.lat, event.latlng.lng));
                setTimeout(() => interactiveMap.invalidateSize(), 100);
            }).catch(() => { interactiveElement.innerHTML = '<span class="location-map-fallback">Tap GPS or search an address to set the pin.</span>'; });
            if (usableCoordinate(initialAddress.latitude, -90, 90) && usableCoordinate(initialAddress.longitude, -180, 180)) lookup(initialLat, initialLon);
            if (locateOnOpen) setTimeout(useCurrentLocation, 150);
        });
    }
};
/* ---------- badge sync (header + mobile panel) ---------- */
function refreshCartBadge() {
    const count = CirvioStore.getCart().reduce((sum, it) => sum + it.qty, 0);
    ['cartCount', 'mpCartCount'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = count;
        el.style.display = count > 0 ? '' : 'none';
    });
}

function cartTotal() {
    return CirvioStore.getCart().reduce((sum, it) => sum + it.price * it.qty, 0);
}

function cartAdd(product) {
    if (!product || product.id === undefined || product.id === null || product.id === '') return;
    if (product.sellerId && currentUserId() && String(product.sellerId) === currentUserId()) {
        showToast('This is your listing. Choose a listing from another seller to buy it.');
        return;
    }
    const items = CirvioStore.getCart();
    const idKey = String(product.id);
    const existing = items.find(it => String(it.id) === idKey);
    if (existing) { showToast('This listing is already in your cart. Each listing has one available copy.'); return; }
    else items.push({
        id: product.id,
        title: product.title || 'Item',
        price: Number(product.price) || 0,
        img: product.img || '',
        sellerId: product.sellerId || '',
        qty: 1
    });
    CirvioStore.setCart(items);
    refreshCartBadge();
    /* keep the drawer in sync if it happens to already be open, but
       don't auto-open it â€” only the header cart button should do that */
    if (document.getElementById('cartDrawerOverlay')?.classList.contains('open')) {
        renderCartDrawer();
    }
    showToast(`Added "${product.title || 'Item'}" to cart`);
    cartOpen();
    if (localStorage.getItem('cirvio_token')) {
        setTimeout(() => {
            if (document.getElementById('cartDrawerOverlay')?.classList.contains('open') && !document.querySelector('.location-picker-overlay, .delivery-choice-overlay')) chooseBuyerDeliveryLocation();
        }, 220);
    }
}

function cartRemove(id) {
    const items = CirvioStore.getCart().filter(it => String(it.id) !== String(id));
    CirvioStore.setCart(items);
    refreshCartBadge();
    renderCartDrawer();
}

function cartSetQty(id, qty) {
    if (qty <= 0) { cartRemove(id); return; }
    const items = CirvioStore.getCart();
    const it = items.find(x => String(x.id) === String(id));
    if (!it) return;
    it.qty = 1;
    CirvioStore.setCart(items);
    refreshCartBadge();
    renderCartDrawer();
}

/* ---------- drawer markup (built once, lazily) ---------- */
let cartDeliveryQuoteState = null;
let cartDeliveryQuoteError = null;
let cartDeliveryQuoteTimer;
let cartDeliveryQuoteRevision = 0;
let cartDeliverySelection = null;
function rupees(value) { return 'Rs ' + Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }
function completeDeliveryAddress(address = {}) {
    return String(address.line1 || '').trim().length >= 5 && Boolean(String(address.city || '').trim()) && Boolean(String(address.state || '').trim())
        && /^\d{6}$/.test(String(address.pinCode || '').trim()) && usableCoordinate(address.latitude, -90, 90) && usableCoordinate(address.longitude, -180, 180);
}
function selectedDeliveryAddress() { return cartDeliverySelection || CirvioStore.getProfile()?.deliveryAddress || {}; }
function deliveryAddressLabel(address = {}) { return locationText(address) || 'Saved delivery location'; }
function currentDeliveryInput() {
    const address = selectedDeliveryAddress();
    return {
        address: [address.buildingName, address.line1, address.line2, address.landmark, address.city, address.state].filter(Boolean).join(', ').trim(),
        pinCode: String(address.pinCode || '').trim(),
        latitude: usableCoordinate(address.latitude, -90, 90) ? Number(address.latitude) : null,
        longitude: usableCoordinate(address.longitude, -180, 180) ? Number(address.longitude) : null,
        hasExactPoint: usableCoordinate(address.latitude, -90, 90) && usableCoordinate(address.longitude, -180, 180),
        label: String(address.label || '').trim(),
        deliveryKind: address.deliveryKind || 'home'
    };
}
function hasCalculatedDelivery(quote) {
    return quote?.quoteStatus === 'calculated' && Number.isFinite(Number(quote.finalFee));
}
function renderCartCostSummary(quote) {
    const deliveryCost = document.getElementById('cdDeliveryCost');
    const grandTotal = document.getElementById('cdGrandTotal');
    const button = document.getElementById('cdPlaceBtn');
    if (!deliveryCost || !grandTotal) return;
    const subtotal = cartTotal();
    const canPlaceOrder = hasCalculatedDelivery(quote);
    if (canPlaceOrder) {
        const delivery = Number(quote.finalFee);
        deliveryCost.textContent = delivery === 0 ? 'FREE' : rupees(delivery);
        grandTotal.textContent = rupees(subtotal + delivery);
    } else if (quote?.quoteStatus === 'needs-courier-quote') {
        deliveryCost.textContent = 'Courier quote required';
        grandTotal.textContent = 'Shown after quote';
    } else {
        deliveryCost.textContent = 'Calculating\u2026';
        grandTotal.textContent = '\u2014';
    }
    if (button && !cartOrderPending) {
        button.disabled = !canPlaceOrder;
        button.textContent = canPlaceOrder ? `Place Order \u00b7 ${rupees(subtotal + Number(quote.finalFee))}` : 'Calculate delivery to continue';
    }
}
function renderDeliveryEstimate(quote, message = '') {
    const target = document.getElementById('cdDeliveryEstimate');
    if (!target) return;
    renderCartCostSummary(quote);
    if (!quote) {
        if (cartDeliveryQuoteError?.status === 401) {
            const next = encodeURIComponent(location.pathname.split('/').pop() + location.search + location.hash);
            target.innerHTML = `<strong>Sign in again to continue</strong><span>Your saved sign-in is no longer valid. Your cart is safe.</span><a href="login.html?next=${next}">Sign in again</a>`;
        } else if (/can't buy your own listing/i.test(message)) {
            target.innerHTML = '<strong>This is your listing</strong><span>Remove it from your cart, then choose a listing from another seller to calculate delivery.</span>';
        } else target.textContent = message || 'Enter your full address and 6-digit PIN code to see the delivery charge.';
        return;
    }
    if (quote.quoteStatus === 'needs-courier-quote') {
        target.innerHTML = '<strong>Delivery quote pending</strong><span>We will show your total when the route is available.</span>';
        return;
    }
    const distance = Number(quote.routeDistanceKm || 0);
    const route = distance ? distance.toFixed(1) + ' km from seller to you' + (quote.routeEstimated ? ' (route estimate)' : '') : 'Seller-to-you route calculated';
    const discount = Number(quote.deliveryDiscount || 0);
    target.innerHTML = '<strong>' + route + '</strong><span>Delivery ' + rupees(Number(quote.baseFee || 0) + Number(quote.handlingFee || 0)) + (discount ? ' - ' + rupees(discount) : '') + ' = <b>' + rupees(quote.finalFee) + '</b></span>';
}
function scheduleDeliveryQuote() { clearTimeout(cartDeliveryQuoteTimer); cartDeliveryQuoteTimer = setTimeout(requestDeliveryQuote, 320); }
async function requestDeliveryQuote() {
    const items = CirvioStore.getCart(); const delivery = currentDeliveryInput();
    if (!items.length || delivery.address.length < 8 || !/^\d{6}$/.test(delivery.pinCode) || !delivery.hasExactPoint) { cartDeliveryQuoteState = null; cartDeliveryQuoteError = null; renderDeliveryEstimate(null, 'Choose your exact delivery pin, then save your complete address and 6-digit PIN code to see the delivery charge.'); return; }
    if (!window.CirvioAPI?.deliveryQuote) { cartDeliveryQuoteError = null; renderDeliveryEstimate(null, 'Sign in to calculate delivery.'); return; }
    const revision = ++cartDeliveryQuoteRevision;
    cartDeliveryQuoteError = null;
    renderDeliveryEstimate(null, 'Calculating delivery...');
    try { const quote = await CirvioAPI.deliveryQuote(items, delivery); if (revision !== cartDeliveryQuoteRevision) return; cartDeliveryQuoteState = quote; cartDeliveryQuoteError = null; renderDeliveryEstimate(quote.delivery); }
    catch (error) { if (revision !== cartDeliveryQuoteRevision) return; cartDeliveryQuoteState = null; cartDeliveryQuoteError = error; renderDeliveryEstimate(null, error.message || 'Delivery charge could not be calculated yet.'); }
}

function cartEnsureDrawer() {
    if (document.getElementById('cartDrawerOverlay')) return;
    const holder = document.createElement('div');
    holder.innerHTML = `
<div class="cart-drawer-overlay" id="cartDrawerOverlay">
  <aside class="cart-drawer" id="cartDrawer" role="dialog" aria-label="Shopping cart">
    <div class="cd-head">
      <h3>Your Cart <span class="cd-count" id="cdHeadCount">0</span></h3>
      <button class="btn-icon" id="cdClose" aria-label="Close cart">
        <svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
    </div>
    <div class="cd-body" id="cdBody"></div>
    <div class="cd-foot" id="cdFoot">
      <div class="cd-summary">
        <div class="cd-total-row"><span>Items</span><span id="cdSubtotal">Rs 0</span></div>
        <div class="cd-total-row cd-delivery-total"><span>Delivery</span><span id="cdDeliveryCost">Calculating...</span></div>
        <div class="cd-total-row cd-grand-total"><span>Total</span><span id="cdGrandTotal">-</span></div>
      </div>
      <section class="cd-delivery" aria-labelledby="cdDeliveryHeading">
        <div class="cd-delivery-heading"><strong id="cdDeliveryHeading">Deliver to</strong><span>Exact location</span></div>
        <div class="cd-saved-address" id="cdSavedAddress" aria-live="polite"></div>
        <div class="cd-delivery-estimate" id="cdDeliveryEstimate" aria-live="polite">Loading your saved delivery address...</div>
      </section>
      <button class="btn btn-terracotta cd-place-btn" id="cdPlaceBtn" style="width:100%;justify-content:center;" disabled>Calculate delivery to continue</button>
    </div>
    <div class="cd-success" id="cdSuccess">
      <svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 12.5l2.6 2.6L16 9.5"/></svg>
      <h4>Order placed!</h4>
      <p id="cdSuccessMsg"></p>
      <div class="cd-order-otp" id="cdOrderOtp" hidden><span>Keep this private</span><strong id="cdOrderOtpCode"></strong><small>Share this delivery OTP only with the CIRVIO runner at handover.</small></div>
      <button class="btn btn-outline" id="cdSuccessClose">Continue Browsing</button>
    </div>
  </aside>
</div>`.trim();
    document.body.appendChild(holder.firstElementChild);

    document.getElementById('cdClose').addEventListener('click', cartClose);
    document.getElementById('cartDrawerOverlay').addEventListener('click', (e) => {
        if (e.target.id === 'cartDrawerOverlay') cartClose();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') cartClose(); });

    document.getElementById('cdBody').addEventListener('click', (e) => {
        const inc = e.target.closest('[data-cart-inc]');
        const dec = e.target.closest('[data-cart-dec]');
        const rem = e.target.closest('[data-cart-remove]');
        if (inc) {
            const id = inc.dataset.cartInc;
            const it = CirvioStore.getCart().find(x => String(x.id) === String(id));
            if (it) cartSetQty(id, it.qty + 1);
        } else if (dec) {
            const id = dec.dataset.cartDec;
            const it = CirvioStore.getCart().find(x => String(x.id) === String(id));
            if (it) cartSetQty(id, it.qty - 1);
        } else if (rem) {
            cartRemove(rem.dataset.cartRemove);
            showToast('Removed from cart');
        }
    });

    document.getElementById('cdPlaceBtn').addEventListener('click', cartPlaceOrder);
    document.getElementById('cdSuccessClose').addEventListener('click', cartClose);
}

function renderCartDrawer() {
    cartEnsureDrawer();
    const items = CirvioStore.getCart();
    const body = document.getElementById('cdBody');
    const foot = document.getElementById('cdFoot');
    const success = document.getElementById('cdSuccess');
    success.classList.remove('show');
    const otpPanel = document.getElementById('cdOrderOtp');
    if (otpPanel) otpPanel.hidden = true;
    document.getElementById('cdHeadCount').textContent = items.reduce((s, it) => s + it.qty, 0);

    if (!items.length) {
        body.innerHTML = `<div class="cd-empty">
      <svg viewBox="0 0 24 24" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1.6"/><circle cx="19" cy="21" r="1.6"/><path d="M2.5 3h2.4l1.2 6.4M6.1 9.4 7.6 16h11l2-9H6.1z"/></svg>
      <p>Your cart is empty</p>
      <span>Tap "Add to Cart" on any listing to see it here</span>
    </div>`;
        foot.style.display = 'none';
        return;
    }
    foot.style.display = 'block';
    body.innerHTML = items.map(it => `
    <div class="cd-item">
      <img src="${it.img}" alt="${it.title}">
      <div class="cd-item-info">
        <div class="cd-item-title">${it.title}</div>
        <div class="cd-item-price">${it.price === 0 ? 'Free' : '\u20b9' + it.price}</div>
        <div class="cd-qty">
          <button data-cart-dec="${it.id}" aria-label="Decrease quantity">\u2212</button>
          <span>${it.qty}</span>
          <span class="cd-single-copy">One copy</span>
        </div>
      </div>
      <button class="cd-remove" data-cart-remove="${it.id}" aria-label="Remove item">
        <svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13"/></svg>
      </button>
    </div>
  `).join('');
    document.getElementById('cdSubtotal').textContent = rupees(cartTotal());
    renderCartCostSummary(null);
    const address = currentDeliveryInput();
    const saved = document.getElementById('cdSavedAddress');
    if (saved) {
        saved.innerHTML = address.address && /^\d{6}$/.test(address.pinCode)
            ? `<strong>${escapeHTML(address.label || (address.deliveryKind === 'other' ? 'Other delivery location' : 'Home location'))}</strong><span>${escapeHTML(address.address)}</span><button type="button" class="cd-location-btn" data-choose-delivery-location>Change</button>`
            : '<span>Choose your exact delivery point to continue.</span><button type="button" class="cd-location-btn" data-choose-delivery-location>Choose location</button>';
        saved.querySelector('[data-choose-delivery-location]')?.addEventListener('click', chooseBuyerDeliveryLocation);
    }
    if (address.address && /^\d{6}$/.test(address.pinCode) && address.hasExactPoint) scheduleDeliveryQuote();
    else renderDeliveryEstimate(null, 'Choose your exact delivery pin, then save your complete address and PIN code to see delivery charges.');
}

function askForDeliveryLocation(homeAddress = {}, savedAddresses = []) {
    const hasAddressFields = address => String(address.line1 || '').trim().length >= 5 && Boolean(String(address.city || '').trim()) && Boolean(String(address.state || '').trim()) && /^\d{6}$/.test(String(address.pinCode || '').trim());
    const validSaved = savedAddresses.filter(hasAddressFields);
    const fallbackHome = hasAddressFields(homeAddress) && !validSaved.some(address => String(address._id || address.id) === String(homeAddress._id || homeAddress.id)) ? [homeAddress] : [];
    const choices = [...validSaved, ...fallbackHome];
    return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.className = 'delivery-choice-overlay';
        const savedChoices = choices.map((address, index) => `<button type="button" class="delivery-choice-option" data-delivery-saved="${index}"><strong>${escapeHTML(address.label || address.addressType || 'Saved location')}</strong><span>${escapeHTML(deliveryAddressLabel(address))}</span>${completeDeliveryAddress(address) ? '' : '<small>Set exact pin to calculate delivery</small>'}</button>`).join('');
        overlay.innerHTML = `<section class="delivery-choice" role="dialog" aria-modal="true" aria-label="Choose delivery location"><button type="button" class="btn-icon delivery-choice-close" data-delivery-cancel aria-label="Close">&times;</button><span class="delivery-choice-kicker">Checkout</span><h3>Where should we deliver?</h3><p>Choose a saved address or set another exact delivery point for this order.</p><div class="delivery-choice-options">${savedChoices || '<p class="form-sub">No complete saved address yet.</p>'}<button type="button" class="delivery-choice-option" data-delivery-other><strong>Another location</strong><span>Use the map and place a pin at the delivery entrance.</span></button></div><button type="button" class="btn btn-outline delivery-choice-cancel" data-delivery-cancel>Cancel</button></section>`;
        document.body.appendChild(overlay);
        const close = value => { overlay.remove(); resolve(value); };
        overlay.querySelectorAll('[data-delivery-saved]').forEach(button => button.addEventListener('click', () => close({ type: 'saved', address: choices[Number(button.dataset.deliverySaved)] })));
        overlay.querySelector('[data-delivery-other]')?.addEventListener('click', () => close('other'));
        overlay.querySelectorAll('[data-delivery-cancel]').forEach(button => button.addEventListener('click', () => close(null)));
        overlay.addEventListener('click', event => { if (event.target === overlay) close(null); });
    });
}

async function chooseBuyerDeliveryLocation() {
    if (!window.CirvioLocationPicker) { showToast('Map picker is loading. Please try again.'); return; }
    try {
        const profile = CirvioStore.getProfile() || {};
        const homeAddress = profile.deliveryAddress || {};
        let savedAddresses = [];
        try { savedAddresses = (await window.CirvioAPI?.addresses?.('buyer'))?.addresses || []; } catch { /* The profile default remains available offline. */ }
        const choice = await askForDeliveryLocation(homeAddress, savedAddresses);
        if (!choice) return;
        if (choice.type === 'saved') {
            cartDeliverySelection = { ...choice.address, deliveryKind: choice.address.addressType || 'home' };
            cartDeliveryQuoteState = null; cartDeliveryQuoteError = null;
            renderCartDrawer();
            showToast(`${choice.address.label || 'Saved'} delivery location selected`);
            return;
        }
        const picked = await CirvioLocationPicker.open({ title: 'Choose another delivery location', initialAddress: cartDeliverySelection?.deliveryKind === 'other' ? cartDeliverySelection : homeAddress });
        if (!picked?.address) return;
        const deliveryAddress = { ...picked.address, deliveryKind: 'other' };
        if (!completeDeliveryAddress(deliveryAddress)) {
            showToast('Choose a pin with a complete address and 6-digit PIN code before checkout.');
            return;
        }
        cartDeliverySelection = deliveryAddress;
        cartDeliveryQuoteState = null; cartDeliveryQuoteError = null;
        renderCartDrawer();
        showToast('Other delivery location selected for this order');
    } catch (error) { showToast(error.message || 'Could not save delivery location'); }
}

function cartOpen() {
    cartEnsureDrawer();
    renderCartDrawer();
    requestAnimationFrame(() => document.getElementById('cartDrawerOverlay').classList.add('open'));
    document.body.style.overflow = 'hidden';
}
function cartClose() {
    const ov = document.getElementById('cartDrawerOverlay');
    if (ov) ov.classList.remove('open');
    document.body.style.overflow = '';
}

let cartOrderPending = false;
async function cartPlaceOrder() {
    if (cartOrderPending) return;
    const items = CirvioStore.getCart();
    if (!items.length) { showToast('Your cart is empty'); return; }
    const total = cartTotal();
    const count = items.reduce((s, it) => s + it.qty, 0);
    if (!window.CirvioAPI) { showToast('Checkout is unavailable. Reload the page and try again.'); return; }
    const button = document.getElementById('cdPlaceBtn');
    let checkoutResult;
    cartOrderPending = true;
    if (button) { button.disabled = true; button.textContent = 'Placing order...'; }
    try {
        const delivery = currentDeliveryInput();
        if (!delivery.address || !/^\d{6}$/.test(delivery.pinCode) || !delivery.hasExactPoint) throw new Error('Choose your exact delivery pin, then save your complete address and PIN code before checkout.');
        if (!hasCalculatedDelivery(cartDeliveryQuoteState?.delivery)) {
            await requestDeliveryQuote();
            if (!hasCalculatedDelivery(cartDeliveryQuoteState?.delivery)) {
                if (cartDeliveryQuoteError?.status === 401) throw new Error('Sign in again to calculate delivery and place this order. Your cart is still saved.');
                throw new Error(cartDeliveryQuoteError?.message || 'Delivery total is not ready yet. Check both saved addresses and try again.');
            }
        }
        checkoutResult = await CirvioAPI.checkout(items, delivery);
        if (!checkoutResult.order?._id) throw new Error('The server did not confirm your order. Please check your orders before retrying.');
    } catch (err) {
        showToast(err.message || 'Could not place order');
        return;
    } finally {
        cartOrderPending = false;
        if (button) { button.disabled = false; button.textContent = 'Place Order'; }
    }
    const orderedIds = new Set(items.map(item => String(item.id)));
    CirvioStore.setCart(CirvioStore.getCart().filter(item => !orderedIds.has(String(item.id))));
    refreshCartBadge();
    const order = checkoutResult.order;
    const orderDelivery = order.delivery || {};
    const payable = Number.isFinite(order.grandTotal) ? rupees(order.grandTotal) : 'courier quote pending';
    const deliveryText = Number.isFinite(orderDelivery.finalFee) ? 'Delivery ' + rupees(orderDelivery.finalFee) : 'Courier rate pending';
    document.getElementById('cdSuccessMsg').textContent =
        `${count} item${count > 1 ? 's' : ''}: items ${rupees(total)} + ${deliveryText} = ${payable}. CIRVIO will update dispatch status after order review.`;
    const deliveryOtp = checkoutResult?.order?.deliveryOtp?.code || '';
    const otpPanel = document.getElementById('cdOrderOtp');
    otpPanel.hidden = !deliveryOtp;
    document.getElementById('cdOrderOtpCode').textContent = deliveryOtp ? `Delivery OTP: ${deliveryOtp}` : '';
    document.getElementById('cdFoot').style.display = 'none';
    document.getElementById('cdBody').innerHTML = '';
    document.getElementById('cdSuccess').classList.add('show');
    showToast('Order placed successfully');
}

window.CirvioCart = { add: cartAdd, remove: cartRemove, open: cartOpen, close: cartClose, total: cartTotal };

/* header + mobile-menu cart icon opens the drawer */
function initCartHeaderLink() {
    const cartBtn = document.getElementById('cartBtn');
    if (cartBtn) cartBtn.addEventListener('click', (e) => { e.preventDefault(); cartOpen(); });
    const mpCartBtn = document.getElementById('mpCartBtn');
    if (mpCartBtn) mpCartBtn.addEventListener('click', (e) => { e.preventDefault(); cartOpen(); });
}

/* global delegated "Add to Cart" handler â€” any element on any page with
   data-add-cart + data-id/data-title/data-price/data-img just works */
document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-add-cart]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    cartAdd({
        id: btn.dataset.id,
        title: btn.dataset.title,
        price: Number(btn.dataset.price || 0),
        img: btn.dataset.img || '',
        sellerId: btn.dataset.sellerId || ''
    });
});

/* ============================================================
   CONTACT CIRVIO â€” every product "Contact" / "Message" action
   opens this modal. Buyers message CIRVIO admins about products;
   no direct student-to-student contact info is ever shared.
============================================================ */
let ccCurrentProduct = null;
let ccCurrentThreadId = '';

function ccEnsureModal() {
    if (document.getElementById('ccOverlay')) return;
    const holder = document.createElement('div');
    holder.innerHTML = `
<div class="modal-overlay cc-overlay" id="ccOverlay">
  <div class="modal-box cc-box">
    <div class="modal-info">
      <button class="btn-icon modal-close" id="ccClose" aria-label="Close">
        <svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
      <div class="cc-head">
        <div class="cc-badge">C</div>
        <div>
          <h3>Product Group Chat</h3>
          <p class="cc-sub">Buyer, seller and CIRVIO admin stay in one safe product chat. Private address and phone details stay protected.</p>
        </div>
      </div>
      <div class="cc-product" id="ccProduct" style="display:none;">
        <img id="ccProductImg" src="" alt="">
        <div>
          <div class="cc-product-title" id="ccProductTitle"></div>
          <div class="cc-product-price" id="ccProductPrice"></div>
        </div>
      </div>
      <div class="cc-thread" id="ccThread"></div>
      <textarea id="ccText" class="cc-textarea" placeholder="Type your product message..."></textarea>
      <button class="btn btn-terracotta" id="ccSend" style="width:100%;justify-content:center;">Send to CIRVIO</button>
    </div>
  </div>
</div>`.trim();
    document.body.appendChild(holder.firstElementChild);

    document.getElementById('ccClose').addEventListener('click', ccClose);
    document.getElementById('ccOverlay').addEventListener('click', (e) => {
        if (e.target.id === 'ccOverlay') ccClose();
    });
    document.getElementById('ccSend').addEventListener('click', ccSend);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') ccClose(); });
}

function ccOpen(product, presetText, threadId = '') {
    ccEnsureModal();
    ccCurrentProduct = product || null;
    ccCurrentThreadId = threadId || findLatestThreadIdForProduct(product?.id);
    const prodBox = document.getElementById('ccProduct');
    if (product) {
        document.getElementById('ccProductImg').src = product.img || '';
        document.getElementById('ccProductImg').alt = product.title || '';
        document.getElementById('ccProductTitle').textContent = product.title || '';
        document.getElementById('ccProductPrice').textContent =
            product.price === 0 ? (product.type === 'donate' ? 'Donation' : 'Free') : (product.price ? 'â‚¹' + product.price : '');
        prodBox.style.display = 'flex';
    } else {
        prodBox.style.display = 'none';
    }
    const ta = document.getElementById('ccText');
    ta.value = presetText || '';
    document.getElementById('ccSend').textContent = ccCurrentThreadId ? 'Send Reply' : 'Send to CIRVIO';
    renderContactThread();
    markThreadRead(ccCurrentThreadId);
    document.getElementById('ccOverlay').classList.add('open');
    document.body.style.overflow = 'hidden';
    setTimeout(() => ta.focus(), 60);
}

function findLatestThreadIdForProduct(productId) {
    if (!productId) return '';
    const latest = CirvioStore.getMessages().slice().reverse().find((m) => m.threadId && String(m.productId) === String(productId));
    return latest ? latest.threadId : '';
}

function isBackendObjectId(value) {
    return /^[a-f\d]{24}$/i.test(String(value || ''));
}

function renderContactThread() {
    const box = document.getElementById('ccThread');
    if (!box) return;
    const messages = CirvioStore.getMessages()
        .filter((m) => (ccCurrentThreadId && m.threadId === ccCurrentThreadId) || (!ccCurrentThreadId && ccCurrentProduct && String(m.productId) === String(ccCurrentProduct.id)))
        .sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
    if (!messages.length) {
        box.innerHTML = '<div class="cc-empty-thread">Start a product chat with CIRVIO admin.</div>';
        return;
    }
    box.innerHTML = messages.map((m) => `
      <div class="cc-bubble ${isOwnMessage(m) ? 'from-user' : 'from-admin'}">
        <strong>${isOwnMessage(m) ? 'You' : (m.from === 'cirvio' ? 'CIRVIO Admin' : (m.from === 'seller' ? 'Seller' : 'Buyer'))}</strong>
        <p>${botEsc(m.text || '')}</p>
        <small>${botEsc(m.time || 'Just now')}</small>
      </div>
    `).join('');
    box.scrollTop = box.scrollHeight;
}

function markThreadRead(threadId) {
    if (!threadId) return;
    const messages = CirvioStore.getMessages();
    let changed = false;
    messages.forEach((m) => {
        if (m.threadId === threadId && !isOwnMessage(m) && !m.read) {
            m.read = true;
            changed = true;
        }
    });
    if (changed) {
        CirvioStore.setMessages(messages);
        refreshMsgBadge();
        window.dispatchEvent(new CustomEvent('cirvio:messages-synced', { detail: { messages } }));
    }
}

function openContactThreadFromMessage(message) {
    if (!message) return;
    if (message.conversationType === 'direct') {
        window.location.href = 'messages.html?thread=' + encodeURIComponent(message.threadId);
        return;
    }
    const product = {
        id: message.productId,
        title: message.productTitle || 'Selected product',
        img: message.productImg || '',
        price: '',
        seller: 'Seller'
    };
    ccOpen(product, '', message.threadId || findLatestThreadIdForProduct(message.productId));
}

window.CirvioContact = { open: ccOpen, openThread: openContactThreadFromMessage };

function ccClose() {
    const ov = document.getElementById('ccOverlay');
    if (ov) ov.classList.remove('open');
    document.body.style.overflow = '';
}

function messageEntryFromThread(thread, part, index = -1, existing = null) {
    const isRoot = index < 0;
    const role = isRoot ? (thread.senderRole || 'buyer') : (part.senderRole === 'user' ? 'buyer' : (part.senderRole || 'buyer'));
    const fromAdmin = ['admin', 'employee'].includes(role);
    const fromSeller = role === 'seller';
    const sender = isRoot ? (thread.createdBy || thread.sender) : part.sender;
    const senderId = sender && typeof sender === 'object' ? sender._id : sender;
    const createdAt = part.createdAt || thread.createdAt || new Date().toISOString();
    return {
        id: isRoot ? `${thread._id}:root` : `${thread._id}:reply:${part._id || index}`,
        backendKey: isRoot ? `${thread._id}:root` : `${thread._id}:reply:${part._id || index}`,
        threadId: thread._id,
        conversationType: thread.conversationType || 'product',
        productId: thread.product?._id || thread.product || null,
        productTitle: thread.product?.title || thread.productTitle || (thread.conversationType === 'direct' ? 'CIRVIO Admin' : null),
        productImg: thread.productImg || (thread.product?.images && thread.product.images[0]) || null,
        senderId,
        senderRole: role,
        text: part.text || '',
        from: fromAdmin ? 'cirvio' : (fromSeller ? 'seller' : 'buyer'),
        read: existing ? existing.read : (!!senderId && String(senderId) === currentUserId()),
        createdAt,
        time: createdAt ? new Date(createdAt).toLocaleString() : 'Just now'
    };
}

function mergeBackendMessages(threads, { notify = false, partial = false } = {}) {
    const existing = CirvioStore.getMessages();
    const existingByKey = Object.fromEntries(existing.filter(m => m.backendKey).map(m => [m.backendKey, m]));
    const backendEntries = [];
    const incoming = [];

    (threads || []).forEach((thread) => {
        if (thread.text) {
            const root = messageEntryFromThread(thread, { text: thread.text, createdAt: thread.createdAt }, -1, existingByKey[`${thread._id}:root`]);
            backendEntries.push(root);
            if (!isOwnMessage(root) && !root.read && !existingByKey[root.backendKey]) incoming.push(root);
        }

        (thread.replies || []).forEach((reply, index) => {
            const key = `${thread._id}:reply:${reply._id || index}`;
            const entry = messageEntryFromThread(thread, reply, index, existingByKey[key]);
            backendEntries.push(entry);
            if (!isOwnMessage(entry) && !entry.read && !existingByKey[key]) incoming.push(entry);
        });
    });

    const receivedKeys = new Set(backendEntries.map(entry => entry.backendKey));
    const localOnly = existing.filter(m => !m.backendKey || (partial && !receivedKeys.has(m.backendKey)));
    const combined = [...localOnly, ...backendEntries].sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
    CirvioStore.setMessages(combined);
    refreshMsgBadge();
    window.dispatchEvent(new CustomEvent('cirvio:messages-synced', { detail: { messages: combined } }));
    if (document.getElementById('ccOverlay')?.classList.contains('open')) renderContactThread();
    if (incoming.length) {
        const notifications = CirvioStore.getNotifications();
        incoming.forEach(entry => {
            const id = `message:${entry.backendKey || entry.id}`;
            if (notifications.some(notification => notification.id === id)) return;
            notifications.unshift({
                id,
                threadId: entry.threadId,
                type: 'message',
                title: 'New message received',
                text: entry.conversationType === 'direct' ? 'CIRVIO sent you a message. Open Messages to reply.' : `Message about "${entry.productTitle || 'your product'}". Open Messages to read it.`,
                link: 'messages.html?thread=' + encodeURIComponent(entry.threadId),
                read: window.CirvioActiveThread === entry.threadId,
                createdAt: entry.createdAt || Date.now()
            });
        });
        CirvioStore.setNotifications(notifications.slice(0, 100));
        refreshNotificationBadge();
        renderNotificationPanel();
        const latest = incoming[incoming.length - 1];
        if (notify && window.CirvioActiveThread !== latest.threadId) showToast('New message received. Open Messages to reply.');
    }
}

let messagePollStarted = false;
let messageStoreRevision = 0;
async function syncMessagesFromBackend({ notify = false } = {}) {
    if (!window.CirvioAPI || !localStorage.getItem('cirvio_token')) return;
    const sessionToken = localStorage.getItem('cirvio_token');
    const revision = messageStoreRevision;
    try {
        const { messages } = await CirvioAPI.myMessages();
        if (sessionToken !== localStorage.getItem('cirvio_token') || revision !== messageStoreRevision) return;
        mergeBackendMessages(messages || [], { notify });
    } catch (err) {
        console.warn('Could not sync messages:', err.message);
    }
}

function startMessagePoll() {
    if (messagePollStarted || !localStorage.getItem('cirvio_token')) return;
    messagePollStarted = true;
    syncMessagesFromBackend();
    setInterval(() => syncMessagesFromBackend({ notify: true }), 7000);
}

window.CirvioMessages = { sync: syncMessagesFromBackend, upsert: thread => { messageStoreRevision++; mergeBackendMessages([thread], { partial: true }); } };

async function ccSend() {
    const ta = document.getElementById('ccText');
    const text = ta.value.trim();
    if (!text) { showToast('Type a message first'); return; }
    if (!ccCurrentProduct || !ccCurrentProduct.id) { showToast('Select a product first'); return; }
    const sendBtn = document.getElementById('ccSend');
    sendBtn.disabled = true;
    const thread = CirvioStore.getMessages();
    try {
        let saved = null;
        if (window.CirvioAPI && (isBackendObjectId(ccCurrentThreadId) || isBackendObjectId(ccCurrentProduct.id))) {
            saved = isBackendObjectId(ccCurrentThreadId)
                ? await CirvioAPI.replyToMessage(ccCurrentThreadId, text)
                : await CirvioAPI.sendMessage(ccCurrentProduct.id, text);
        }
        if (saved?.message) {
            mergeBackendMessages([saved.message]);
            ccCurrentThreadId = saved.message._id || ccCurrentThreadId;
        } else {
            const now = Date.now();
            thread.push({
                id: now,
                productId: ccCurrentProduct.id,
                productTitle: ccCurrentProduct.title,
                productImg: ccCurrentProduct.img,
                text,
                from: 'buyer',
                senderId: currentUserId(),
                senderRole: 'buyer',
                read: true,
                time: 'Just now'
            });
            CirvioStore.setMessages(thread);
            refreshMsgBadge();
        }
        ta.value = '';
        renderContactThread();
        markThreadRead(ccCurrentThreadId);
        showToast('Message sent');
    } catch (err) {
        showToast(err.message || 'Could not send message');
    } finally {
        sendBtn.disabled = false;
    }
}

/* ---------- floating CIRVIO admin bot ---------- */
function botEsc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function initMessageBot() {
    if (document.getElementById('cirvioMessageBot')) return;
    const holder = document.createElement('div');
    holder.innerHTML = `
<div class="message-bot" id="cirvioMessageBot">
  <button class="message-bot-btn" id="messageBotBtn" type="button" aria-label="Message CIRVIO admin">
    <svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M21 11.5a8.4 8.4 0 0 1-8.9 8.4 8.6 8.6 0 0 1-3.6-.8L3 21l1.9-5.4a8.4 8.4 0 0 1-.9-3.8A8.4 8.4 0 0 1 12.5 3a8.4 8.4 0 0 1 8.5 8.5z"/>
    </svg>
  </button>
  <div class="message-bot-panel" id="messageBotPanel" aria-live="polite">
    <div class="message-bot-head">
      <div class="cc-badge">C</div>
      <div>
        <strong>CIRVIO Admin Bot</strong>
        <span>Buyer Â· Seller Â· Admin</span>
      </div>
      <button class="btn-icon message-bot-close" id="messageBotClose" type="button" aria-label="Close">
        <svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
    </div>
    <div class="message-bot-body" id="messageBotBody"></div>
  </div>
</div>`.trim();
    document.body.appendChild(holder.firstElementChild);

    document.getElementById('messageBotBtn').addEventListener('click', openMessageBot);
    document.getElementById('messageBotClose').addEventListener('click', closeMessageBot);
    document.getElementById('messageBotBody').addEventListener('click', (e) => {
        const start = e.target.closest('[data-bot-start]');
        const browse = e.target.closest('[data-bot-browse]');
        if (start) {
            closeMessageBot();
            const product = window.CirvioCurrentProduct;
            const threadId = start.dataset.botStart || '';
            ccOpen(product, `Hi CIRVIO Admin, I need help with "${product.title}".`, threadId);
        } else if (browse) {
            window.location.href = 'explore.html';
        }
    });
}

function openMessageBot() {
    const bot = document.getElementById('cirvioMessageBot');
    const body = document.getElementById('messageBotBody');
    if (!bot || !body) return;
    const product = window.CirvioCurrentProduct;
    if (product && product.id) {
        const latest = CirvioStore.getMessages().slice().reverse().find((m) => m.threadId && String(m.productId) === String(product.id));
        const latestThreadId = latest ? latest.threadId : '';
        body.innerHTML = `
          <div class="message-bot-product">
            ${product.img ? `<img src="${botEsc(product.img)}" alt="">` : '<div class="message-icon">C</div>'}
            <div>
              <span>Current product</span>
              <strong>${botEsc(product.title || 'Selected product')}</strong>
              <small>Group: buyer, seller, admin</small>
              <small>Seller: ${botEsc(product.seller || 'Seller')}</small>
            </div>
          </div>
          <button class="btn btn-terracotta message-bot-action" type="button" data-bot-start="${botEsc(latestThreadId)}">${latestThreadId ? 'Open Chat' : 'Start Chat'}</button>
          <a class="btn btn-outline message-bot-action" href="messages.html">All Chats</a>
        `;
    } else {
        body.innerHTML = `
          <p class="message-bot-copy">Open any product first, then this bot will start a safe group chat with seller and CIRVIO admin.</p>
          <a class="btn btn-terracotta message-bot-action" href="messages.html">Open Messages</a>
          <button class="btn btn-outline message-bot-action" type="button" data-bot-browse>Browse Products</button>
        `;
    }
    bot.classList.add('open');
}

function closeMessageBot() {
    const bot = document.getElementById('cirvioMessageBot');
    if (bot) bot.classList.remove('open');
}

/* ---------- PWA: install prompt ---------- */
let deferredInstallPrompt = null;
function initInstallPrompt() {
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
        showInstallButton();
    });
    window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        hideInstallButton();
        showToast('CIRVIO installed on your device');
    });
}
function showInstallButton() {
    let btn = document.getElementById('pwaInstallBtn');
    if (!btn) {
        btn = document.createElement('button');
        btn.id = 'pwaInstallBtn';
        btn.className = 'pwa-install-btn';
        btn.setAttribute('aria-label', 'Install CIRVIO app');
        btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0l-4.5-4.5M12 15l4.5-4.5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg><span>Install App</span>';
        btn.addEventListener('click', async () => {
            if (!deferredInstallPrompt) return;
            deferredInstallPrompt.prompt();
            await deferredInstallPrompt.userChoice;
            deferredInstallPrompt = null;
            hideInstallButton();
        });
        document.body.appendChild(btn);
    }
    btn.style.display = 'flex';
}
function hideInstallButton() {
    const btn = document.getElementById('pwaInstallBtn');
    if (btn) btn.style.display = 'none';
}

/* ---------- PWA: service worker ---------- */
function registerCirvioSW() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
            .then((registration) => registration.update())
            .catch(() => { /* ignore in unsupported/dev contexts */ });
    });
}

/* header wishlist icon â†’ jump to profile's saved tab */
function initWishHeaderLink() {
    const wishBtn = document.getElementById('wishBtn');
    if (wishBtn) wishBtn.addEventListener('click', () => { window.location.href = 'saved.html'; });
    const mpWishBtn = document.getElementById('mpWishBtn');
    if (mpWishBtn) mpWishBtn.addEventListener('click', (e) => { e.preventDefault(); window.location.href = 'saved.html'; });
}

function initAuthLinks() {
    const loggedIn = !!localStorage.getItem('cirvio_token');
    document.querySelectorAll('a[href^="profile.html"], a[href^="saved.html"], a[href^="my-listings.html"], a[href^="messages.html"]').forEach(link => {
        if (!loggedIn) {
            const next = encodeURIComponent(link.getAttribute('href') || 'profile.html');
            link.setAttribute('href', `login.html?next=${next}`);
        }
    });
}

function requireCirvioLogin() {
    if (localStorage.getItem('cirvio_token')) {
        window.CirvioAPI?.startSessionKeepAlive?.();
        return true;
    }
    const current = location.pathname.split('/').pop() || 'index.html';
    if (current === 'login.html') return true;
    const next = encodeURIComponent(current + location.search + location.hash);
    window.location.replace(`login.html?next=${next}`);
    return false;
}

window.CirvioAuth = { requireLogin: requireCirvioLogin };

/* ---------- toast ---------- */
let toastTimer;
function showToast(msg) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    document.getElementById('toastMsg').textContent = msg;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2400);
}

/* ---------- scroll reveal ---------- */
function initReveal() {
    const revealEls = document.querySelectorAll('.reveal');
    if (!revealEls.length) return;
    const io = new IntersectionObserver((entries) => {
        entries.forEach(en => { if (en.isIntersecting) { en.target.classList.add('show'); io.unobserve(en.target); } });
    }, { threshold: 0 });
    revealEls.forEach(el => io.observe(el));
}

/* ---------- mark current nav link active (desktop + mobile + bottom nav) ---------- */
function markActiveNav(pageKey) {
    document.querySelectorAll('[data-nav]').forEach(a => {
        a.classList.toggle('current', a.dataset.nav === pageKey);
        a.classList.toggle('active', a.dataset.nav === pageKey);
    });
}

function setSiteMediaElement(el, url, type) {
    if (!el || !url) return;
    const tag = el.tagName.toLowerCase();
    if (tag === 'img') {
        el.src = url;
        return;
    }
    if (tag === 'source') {
        el.src = url;
        const video = el.closest('video');
        if (video) video.load();
        return;
    }
    if (tag === 'video') {
        if (type === 'poster') el.poster = url;
        else el.src = url;
        return;
    }
    if (type === 'background') {
        el.style.backgroundImage = `linear-gradient(180deg, rgba(255, 249, 239, .94), rgba(249, 242, 226, .98)), url("${url}")`;
        return;
    }
    el.style.backgroundImage = `url("${url}")`;
}

async function applySiteMedia() {
    if (!window.CirvioAPI) return;
    try {
        const data = await CirvioAPI.request('/api/admin/site-media');
        const media = data.media || {};
        document.querySelectorAll('[data-site-media]').forEach((el) => {
            const key = el.dataset.siteMedia;
            setSiteMediaElement(el, media[key]?.url, el.dataset.siteMediaType || media[key]?.type);
        });
    } catch (err) {
        console.warn('Could not load site media:', err.message);
    }
}

/* ---------- boot ---------- */
function initCirvioChrome(pageKey) {
    CirvioStore.processApprovals();
    document.querySelectorAll('[data-current-year]').forEach(el => { el.textContent = new Date().getFullYear(); });
    updateHeaderLocation();
    initHeaderScroll();
    initHeaderSearch();
    initMobileMenu();
    initAuthLinks();
    initWishHeaderLink();
    initCartHeaderLink();
    initNotificationLinks();
    refreshWishBadge();
    refreshMsgBadge();
    refreshNotificationBadge();
    refreshCartBadge();
    initReveal();
    initInstallPrompt();
    initMessageBot();
    startMessagePoll();
    registerCirvioSW();
    startListingNotificationPoll();
    applySiteMedia();
    window.setTimeout(showDeliveryAddressPrompt, 700);
    if (pageKey) markActiveNav(pageKey);
}

document.addEventListener('DOMContentLoaded', () => {
    // pages call initCirvioChrome() themselves after their own data renders,
    // but reveal + badges should still work even if a page forgets.
});
