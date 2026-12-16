function getCirvioApiBase() {
    const params = new URLSearchParams(window.location.search);
    const queryApi = params.get('api');
    if (queryApi) {
        const cleanQueryApi = queryApi.replace(/\/$/, '');
        localStorage.setItem('cirvio_api_base', cleanQueryApi);
        return cleanQueryApi;
    }

    const host = window.location.hostname;
    const isLocalFrontend = !host
        || host === 'localhost'
        || host === '127.0.0.1'
        || /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)
        || /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
    const storedApi = localStorage.getItem('cirvio_api_base') || '';
    const storedApiIsLocal = /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3})(:\d+)?/i.test(storedApi);
    const storedApiIsRemote = /^https?:\/\//i.test(storedApi) && !storedApiIsLocal;

    if (storedApi && ((isLocalFrontend && storedApiIsLocal) || (!isLocalFrontend && storedApiIsRemote))) {
        return storedApi.replace(/\/$/, '');
    }

    if (storedApi) {
        localStorage.removeItem('cirvio_api_base');
    }

    const configured = window.CIRVIO_API_BASE || '';
    if (configured) return configured.replace(/\/$/, '');

    return 'http://localhost:5000';
}

const API_BASE = getCirvioApiBase();
window.CIRVIO_API_BASE_ACTIVE = API_BASE;

function normalizeProduct(product = {}) {
    product = product && typeof product === 'object' ? product : {};
    const seller = product.seller || {};
    const images = (Array.isArray(product.images) ? product.images : []).filter(image => typeof image === 'string' && image.trim());
    const img = (typeof product.img === 'string' && product.img) || images[0] || window.CIRVIO_PLACEHOLDER_IMAGE;
    const amount = value => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
    const rawCategory = product.cat || product.category || 'Uncategorised';
    const categoryMap = {
        books: 'School Books',
        book: 'School Books',
        school: 'School Books',
        'school books': 'School Books',
        college: 'College Books',
        'college books': 'College Books',
        competitive: 'Competitive Exams',
        exams: 'Competitive Exams',
        'competitive exams': 'Competitive Exams',
        note: 'Notes',
        notes: 'Notes',
        material: 'Study Material',
        'study material': 'Study Material',
        calculator: 'Calculators',
        calculators: 'Calculators',
        novel: 'Novels',
        novels: 'Novels',
        stationery: 'Stationery Bundles',
        'stationery bundles': 'Stationery Bundles',
        donation: 'Free & Donations',
        donations: 'Free & Donations',
        free: 'Free & Donations'
    };
    const cat = categoryMap[String(rawCategory).trim().toLowerCase()] || rawCategory;
    return {
        ...product,
        id: product._id || product.id,
        title: String(product.title || 'Untitled listing'),
        cat: String(cat),
        classificationSummary: String(product.classificationSummary || [product.classification?.className, product.classification?.streamOther || product.classification?.stream, product.classification?.courseOther || product.classification?.course, product.classification?.year ? `Year ${product.classification.year}` : '', product.classification?.itemOther || product.classification?.itemType].filter(Boolean).join(' · ')),
        cond: String(product.cond || product.condition || 'Not specified'),
        college: String(product.college || (typeof seller === 'object' && seller.college) || '').trim(),
        price: ['donate', 'free'].includes(product.type) ? 0 : amount(product.price),
        orig: amount(product.orig ?? product.originalPrice),
        rentalTerm: String(product.rentalTerm || ''),
        desc: String(product.desc || product.description || ''),
        loc: String(product.loc || product.location || 'Pickup handled by CIRVIO admin'),
        seller: String(typeof seller === 'string' ? (product.sellerName || (/^[a-f\d]{24}$/i.test(seller) ? 'CIRVIO Seller' : seller)) : (seller.name || product.sellerName || 'CIRVIO Seller')),
        sellerId: product.sellerId || (typeof seller === 'object' ? seller._id || seller.id : seller),
        sellerVerified: product.sellerVerified ?? (seller.verified === true),
        sellerCreatedAt: product.sellerCreatedAt || seller.createdAt || '',
        sellerRatingAverage: amount(product.sellerRatingAverage ?? seller.trustRatingAverage),
        sellerRatingCount: amount(product.sellerRatingCount ?? seller.trustRatingCount),
        img,
        images: images.length ? images : [img],
        time: product.time || (product.createdAt && Number.isFinite(Date.parse(product.createdAt)) ? new Date(product.createdAt).toLocaleDateString('en-IN') : 'Date unavailable'),
        type: product.type || 'sell'
    };
}

const CirvioAPI = {
    pendingRequests: new Map(),
    sessionRefreshStarted: false,
    sessionRefreshPromise: null,
    token() {
        // A frontend/API deployment may change the configured API URL. Keep the
        // signed-in session so the new deployment can validate and refresh it.
        return localStorage.getItem('cirvio_token') || '';
    },
    setSession(token, user) {
        let previousUser = {};
        try { previousUser = JSON.parse(localStorage.getItem('cirvio_profile') || '{}'); } catch (err) { /* Treat invalid profiles as a different account. */ }
        if (user && String(previousUser.id || previousUser._id || '') !== String(user.id || user._id || '')) {
            localStorage.removeItem('cirvio_messages');
            localStorage.removeItem('cirvio_notifications');
        }
        if (token) localStorage.setItem('cirvio_token', token);
        if (token) localStorage.setItem('cirvio_session_api_base', API_BASE);
        if (user) localStorage.setItem('cirvio_profile', JSON.stringify(user));
    },
    clearSession() {
        localStorage.removeItem('cirvio_token');
        localStorage.removeItem('cirvio_session_api_base');
        localStorage.removeItem('cirvio_profile');
        localStorage.removeItem('cirvio_messages');
        localStorage.removeItem('cirvio_notifications');
        localStorage.removeItem('cirvio_session_refreshed_at');
    },
    async logout() {
        await window.CirvioPush?.disconnect().catch(() => {});
        this.clearSession();
        localStorage.removeItem('cirvio_cart');
        localStorage.removeItem('cirvio_wishlist');
    },
    async request(path, options = {}) {
        const key = `${this.token()}:${path}`;
        const canShare = (!options.method || options.method === 'GET') && !options.signal;
        if (canShare && this.pendingRequests.has(key)) return this.pendingRequests.get(key);
        const request = this.performRequest(path, options);
        if (canShare) this.pendingRequests.set(key, request);
        try {
            return await request;
        } finally {
            if (canShare) this.pendingRequests.delete(key);
        }
    },
    async performRequest(path, options = {}) {
        let res;
        const isFormData = options.body instanceof FormData;
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (options.signal?.aborted) controller.abort();
        options.signal?.addEventListener('abort', abort, { once: true });
        const timeout = setTimeout(abort, 45000);
        try {
            res = await fetch(API_BASE + path, {
                ...options,
                signal: controller.signal,
                headers: {
                    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
                    ...(this.token() ? { Authorization: `Bearer ${this.token()}` } : {}),
                    ...(options.headers || {})
                }
            });
            const data = await res.json().catch(err => { if (controller.signal.aborted) throw err; return null; });
            if (!res.ok) {
                const err = new Error(data?.message || 'Request failed');
                err.status = res.status;
                // Do not erase a saved login because one request failed during a deploy
                // or a temporary backend restart. Only an explicit logout clears it.
                throw err;
            }
            if (!data || typeof data !== 'object') throw new Error('The server returned an invalid response. Please try again.');
            return data;
        } catch (err) {
            if (options.signal?.aborted) throw err;
            if (err.name === 'AbortError') throw new Error('Loading took too long. Please try again.');
            if (err instanceof TypeError) throw new Error('Unable to connect. Check your connection and try again.');
            throw err;
        } finally {
            clearTimeout(timeout);
            options.signal?.removeEventListener('abort', abort);
        }
    },
    async register(payload) {
        const data = await this.request('/api/auth/register', {
            method: 'POST',
            body: JSON.stringify(payload)
        });
        this.setSession(data.token, data.user);
        return data;
    },
    async login(payload) {
        const data = await this.request('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify(payload)
        });
        this.setSession(data.token, data.user);
        return data;
    },
    async googleLogin(idToken) {
        const data = await this.request('/api/auth/google', {
            method: 'POST',
            body: JSON.stringify({ idToken })
        });
        this.setSession(data.token, data.user);
        return data;
    },
    async me() {
        await this.ensureSession();
        const data = await this.request('/api/auth/me');
        if (data.user) localStorage.setItem('cirvio_profile', JSON.stringify(data.user));
        return data;
    },
    requestPasswordReset(email) {
        return this.request('/api/auth/password-reset/request', {
            method: 'POST',
            body: JSON.stringify({ email })
        });
    },
    confirmPasswordReset(email, otp, password) {
        return this.request('/api/auth/password-reset/confirm', {
            method: 'POST',
            body: JSON.stringify({ email, otp, password })
        });
    },
    async refreshSession({ force = false } = {}) {
        const token = this.token();
        if (!token || navigator.onLine === false) return false;
        const lastRefresh = Number(localStorage.getItem('cirvio_session_refreshed_at') || 0);
        if (!force && Date.now() - lastRefresh < 12 * 60 * 60 * 1000) return true;
        if (this.sessionRefreshPromise) return this.sessionRefreshPromise;
        this.sessionRefreshPromise = this.request('/api/auth/refresh', { method: 'POST' })
            .then(data => {
                if (!data?.token || !data?.user) throw new Error('Session refresh was not confirmed');
                this.setSession(data.token, data.user);
                localStorage.setItem('cirvio_session_refreshed_at', String(Date.now()));
                return true;
            })
            .catch(() => false)
            .finally(() => { this.sessionRefreshPromise = null; });
        return this.sessionRefreshPromise;
    },
    startSessionKeepAlive() {
        if (this.sessionRefreshStarted || !this.token()) return;
        this.sessionRefreshStarted = true;
        const refresh = () => { if (!document.hidden) this.refreshSession(); };
        window.addEventListener('visibilitychange', refresh);
        window.addEventListener('online', refresh);
        window.setInterval(refresh, 12 * 60 * 60 * 1000);
        refresh();
    },
    async ensureSession() {
        if (this.token()) { this.startSessionKeepAlive(); return this.token(); }
        const next = encodeURIComponent(location.pathname.split('/').pop() + location.search + location.hash);
        window.location.href = `login.html?next=${next}`;
        throw new Error('Please login first');
    },
    async changePassword(currentPassword, newPassword) {
        await this.ensureSession();
        return this.request('/api/auth/password', {
            method: 'PUT',
            body: JSON.stringify({ currentPassword, newPassword })
        });
    },
    async setupPassword(newPassword) {
        await this.ensureSession();
        const data = await this.request('/api/auth/password/setup', {
            method: 'PUT',
            body: JSON.stringify({ newPassword })
        });
        if (data.user) localStorage.setItem('cirvio_profile', JSON.stringify(data.user));
        return data;
    },
    async updateProfile(payload) {
        await this.ensureSession();
        const data = await this.request('/api/auth/me', {
            method: 'PUT',
            body: JSON.stringify(payload)
        });
        if (data.user) localStorage.setItem('cirvio_profile', JSON.stringify(data.user));
        return data;
    },
    async lookupDeliveryLocation(latitude, longitude) {
        await this.ensureSession();
        return this.request('/api/auth/me/delivery-location', {
            method: 'POST', body: JSON.stringify({ latitude, longitude })
        });
    },
    async searchLocations(query) {
        await this.ensureSession();
        return this.request('/api/auth/me/location-search?q=' + encodeURIComponent(String(query || '').trim()));
    },
    async mapsConfig() {
        await this.ensureSession();
        return this.request('/api/maps/config');
    },
    async updatePreferences(education, interests, deliveryAddress) {
        await this.ensureSession();
        const data = await this.request('/api/auth/me/preferences', {
            method: 'PUT',
            body: JSON.stringify({ education, interests, deliveryAddress })
        });
        if (data.user) localStorage.setItem('cirvio_profile', JSON.stringify(data.user));
        return data;
    },
    async addresses(kind = '') {
        await this.ensureSession();
        return this.request('/api/addresses' + (kind ? '?kind=' + encodeURIComponent(kind) : ''));
    },
    async createAddress(payload) {
        await this.ensureSession();
        return this.request('/api/addresses', { method: 'POST', body: JSON.stringify(payload) });
    },
    async updateAddress(id, payload) {
        await this.ensureSession();
        return this.request('/api/addresses/' + encodeURIComponent(id), { method: 'PUT', body: JSON.stringify(payload) });
    },
    async deleteAddress(id) {
        await this.ensureSession();
        return this.request('/api/addresses/' + encodeURIComponent(id), { method: 'DELETE' });
    },
    async setDefaultAddress(id) {
        await this.ensureSession();
        return this.request('/api/addresses/' + encodeURIComponent(id) + '/set-default', { method: 'POST', body: '{}' });
    },
    async validateAddress(payload) {
        await this.ensureSession();
        return this.request('/api/addresses/validate', { method: 'POST', body: JSON.stringify(payload) });
    },
    async publicProfile(userId) {
        await this.ensureSession();
        return this.request('/api/auth/users/' + encodeURIComponent(userId));
    },
    async rateProfile(userId, value) {
        await this.ensureSession();
        return this.request('/api/auth/users/' + encodeURIComponent(userId) + '/rating', {
            method: 'POST',
            body: JSON.stringify({ value })
        });
    },
    async deleteAccount(password) {
        await this.ensureSession();
        return this.request('/api/auth/me', {
            method: 'DELETE',
            body: JSON.stringify({ password })
        });
    },
    async getProducts(query = '') {
        const data = await this.request('/api/products' + query);
        if (!Array.isArray(data.products)) throw new Error('Listings could not be read. Please try again.');
        return { ...data, products: data.products.filter(Boolean).map(normalizeProduct) };
    },
    async getRecommendedProducts() {
        await this.ensureSession();
        const data = await this.request('/api/products/recommended');
        if (!Array.isArray(data.products)) throw new Error('Recommendations could not be read. Please try again.');
        return { ...data, products: data.products.filter(Boolean).map(normalizeProduct) };
    },
    async getProduct(id) {
        const data = await this.request('/api/products/' + encodeURIComponent(id));
        if (!data.product || typeof data.product !== 'object') throw new Error('This listing could not be read. Please try again.');
        return { ...data, product: normalizeProduct(data.product) };
    },
    async createProduct(payload) {
        await this.ensureSession();
        return this.request('/api/products', {
            method: 'POST',
            body: JSON.stringify(payload)
        });
    },
    async uploadProductImages(files) {
        await this.ensureSession();
        const formData = new FormData();
        [...files].forEach(file => formData.append('images', file));
        return this.request('/api/products/uploads', {
            method: 'POST',
            body: formData
        });
    },
    async myListings() {
        await this.ensureSession();
        const data = await this.request('/api/products/mine');
        if (!Array.isArray(data.products)) throw new Error('Listings could not be read. Please try again.');
        return { ...data, products: data.products.filter(Boolean).map(normalizeProduct) };
    },
    async deliveryQuote(items, delivery = {}) {
        await this.ensureSession();
        const sendQuote = () => this.request('/api/orders/quote', {
            method: 'POST',
            body: JSON.stringify({
                items: items.map(item => ({ productId: item.id || item.productId, qty: item.qty || 1 })),
                delivery
            })
        });
        try { return await sendQuote(); }
        catch (error) {
            // A deployment can rotate an otherwise valid session between opening the cart and asking for a quote.
            if (error.status === 401 && await this.refreshSession({ force: true })) return sendQuote();
            throw error;
        }
    },
    async checkout(items, delivery = {}) {
        await this.ensureSession();
        const normalizedDelivery = typeof delivery === 'string' ? { address: delivery } : delivery;
        const placeOrder = () => this.request('/api/orders', {
            method: 'POST',
            body: JSON.stringify({
                items: items.map(item => ({ productId: item.id || item.productId, qty: item.qty || 1 })),
                delivery: normalizedDelivery
            })
        });
        try { return await placeOrder(); }
        catch (error) {
            if (error.status === 401 && await this.refreshSession({ force: true })) return placeOrder();
            throw error;
        }
    },
    async sendMessage(productId, text) {
        await this.ensureSession();
        return this.request('/api/messages', {
            method: 'POST',
            body: JSON.stringify({ productId, text })
        });
    },
    async myMessages() {
        await this.ensureSession();
        return this.request('/api/messages/my');
    },
    async messageAdmin(text) {
        await this.ensureSession();
        return this.request('/api/messages/admin', { method: 'POST', body: JSON.stringify({ text }) });
    },
    async replyToMessage(messageId, text) {
        await this.ensureSession();
        return this.request('/api/messages/' + encodeURIComponent(messageId) + '/replies', {
            method: 'POST',
            body: JSON.stringify({ text })
        });
    },
    async deleteMessage(messageId) {
        await this.ensureSession();
        return this.request('/api/messages/' + encodeURIComponent(messageId), {
            method: 'DELETE'
        });
    }
};

window.CirvioAPI = CirvioAPI;
window.normalizeCirvioProduct = normalizeProduct;
window.cirvioProductToListing = function cirvioProductToListing(product) {
    const p = normalizeProduct(product);
    return {
        id: p.id,
        backendId: p.id,
        title: p.title,
        cat: p.cat,
        classification: p.classification || {},
        classificationSummary: p.classificationSummary || '',
        cond: p.cond,
        price: p.price,
        orig: p.orig,
        rentalTerm: p.rentalTerm || '',
        desc: p.desc,
        loc: p.loc,
        college: p.college || '',
        type: p.type,
        img: p.img,
        seller: p.seller,
        time: p.time,
        status: p.status || 'pending',
        reviewViewedAt: p.reviewViewedAt || '',
        decidedAt: p.decidedAt || '',
        buyerSelectedAt: p.buyerSelectedAt || '',
        selectedOrder: p.selectedOrder || '',
        submittedAt: p.createdAt ? new Date(p.createdAt).getTime() : Date.now(),
        rejectReason: p.rejectReason || ''
    };
};
