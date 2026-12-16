const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const mongoose = require('mongoose');
const User = require('../models/User');
const Product = require('../models/Product');
const Order = require('../models/Order');
const AppSetting = require('../models/AppSetting');
const Message = require('../models/Message');
const Warehouse = require('../models/Warehouse');
const Shipment = require('../models/Shipment');
const { protect, adminOnly, staffOnly } = require('../middleware/auth');
const notifications = require('../services/message-notifications');
const listingNotifications = require('../services/listing-notifications');
const { openDirectConversation } = require('../services/direct-conversations');
const { matchesOtp, MAX_ATTEMPTS } = require('../services/order-otp');
const { applyCourierQuote } = require('../services/delivery-pricing');
const { calculateDelivery } = require('../services/delivery-pricing');
const { getDeliveryRules, saveDeliveryRules } = require('../services/delivery-settings');
const { routeDetails, geocodeAddress } = require('../services/delivery-distance');

const router = express.Router();
const requireAdmin = [adminOnly];
const SITE_MEDIA_KEY = 'siteMedia';
const SITE_MEDIA_SLOTS = {
    homeHero1: { label: 'Homepage hero image 1', type: 'image', fallback: 'cirvio-hero-desk.jpeg' },
    homeHero2: { label: 'Homepage hero image 2', type: 'image', fallback: 'cirvio-hero-doorstep.jpeg' },
    homeHero3: { label: 'Homepage hero image 3', type: 'image', fallback: 'cirvio-hero-phone.jpeg' },
    aboutVideo: { label: 'About section video', type: 'video', fallback: 'cirvio-about-video.mp4' },
    aboutPoster: { label: 'About video poster', type: 'image', fallback: 'https://images.unsplash.com/photo-1522202176988-66273c2fd55f?w=900&q=70' },
    loginBackground: { label: 'Login page background', type: 'image', fallback: 'cirvio-hero-desk.jpeg' }
};
const uploadDir = path.join(__dirname, '..', 'uploads', 'site');
fs.mkdirSync(uploadDir, { recursive: true });
const siteMediaUpload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, uploadDir),
        filename: (req, file, cb) => {
            const ext = path.extname(file.originalname || '').toLowerCase() || (file.mimetype.startsWith('video/') ? '.mp4' : '.jpg');
            cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
        }
    }),
    limits: { fileSize: 80 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (!/^(image|video)\//.test(file.mimetype)) return cb(new Error('Only image or video files are allowed'));
        cb(null, true);
    }
});
const ORDER_STATUSES = ['placed', 'confirmed', 'shipped', 'delivered', 'cancelled'];
const PAYMENT_STATUSES = ['pending', 'collected', 'failed', 'refunded'];
const PAYMENT_MODES = ['manual', 'cash', 'upi', 'bank-transfer', 'other'];
const DISPATCH_STATUSES = ['not-dispatched', 'packed', 'picked-up', 'in-transit', 'delivered', 'returned'];
const DISPATCH_MODES = ['pending', 'cirvio-runner', 'seller-drop', 'buyer-pickup', 'courier', 'other'];

function addressText(address = {}) {
    return [address.buildingName, address.line1, address.line2, address.landmark, address.city, address.state].filter(Boolean).map(value => String(value).trim()).filter(Boolean).join(', ');
}
function validLocation(address, pinCode) {
    return String(address || '').trim().length >= 8 && /^\d{6}$/.test(String(pinCode || '').trim());
}
function savedPoint(location = {}) {
    const parseCoordinate = (value, min, max) => {
        if (value === null || value === undefined || String(value).trim() === '') return null;
        const number = Number(value);
        return Number.isFinite(number) && number >= min && number <= max ? number : null;
    };
    const latitude = parseCoordinate(location.latitude, -90, 90);
    const longitude = parseCoordinate(location.longitude, -180, 180);
    return latitude !== null && longitude !== null
        ? { lat: latitude, lon: longitude } : null;
}
function routeLocation(label, user, primaryAddress = '', primaryPinCode = '', pointSource = null) {
    const saved = user?.deliveryAddress || {};
    // A purchase keeps the seller's pickup point as a snapshot. Prefer it so a
    // later profile-address edit cannot move an already-created delivery route.
    const point = savedPoint(pointSource || {}) || savedPoint(saved);
    return {
        label,
        address: String(primaryAddress || addressText(saved) || user?.city || '').trim(),
        pinCode: String(primaryPinCode || saved.pinCode || '').trim(),
        ...(point || {})
    };
}
async function lookupRoutePoint(location) {
    const stored = savedPoint(location);
    if (stored) return stored;
    if (!validLocation(location.address, location.pinCode)) return null;
    try { return await geocodeAddress(location.address, location.pinCode); } catch { return null; }
}
async function staffRoute(origin, destination) {
    const [originPoint, destinationPoint] = await Promise.all([lookupRoutePoint(origin), lookupRoutePoint(destination)]);
    // Exact GPS pins are enough to draw and calculate a route. Older records
    // may have an incomplete text address, so only require it when no GPS pin
    // is available for that end of the route.
    if ((!originPoint && !validLocation(origin.address, origin.pinCode)) || (!destinationPoint && !validLocation(destination.address, destination.pinCode))) {
        return { available: false, distanceKm: null, geometry: [], origin: originPoint, destination: destinationPoint, reason: 'A complete address and PIN code are required for this route.' };
    }
    try {
        return {
            available: true,
            ...(await routeDetails({
                originAddress: origin.address, originPinCode: origin.pinCode,
                destinationAddress: destination.address, destinationPinCode: destination.pinCode,
                originLatitude: originPoint?.lat, originLongitude: originPoint?.lon,
                destinationLatitude: destinationPoint?.lat, destinationLongitude: destinationPoint?.lon
            }))
        };
    } catch (error) {
        return { available: false, distanceKm: null, geometry: [], origin: originPoint, destination: destinationPoint, reason: error.message || 'Route could not be calculated.' };
    }
}


function otpSummary(order, stage) {
    const prefix = stage === 'pickup' ? 'pickupOtp' : 'deliveryOtp';
    const hash = order[`${prefix}Hash`];
    const expiresAt = order[`${prefix}ExpiresAt`];
    const verifiedAt = order[`${prefix}VerifiedAt`];
    return {
        required: Boolean(hash),
        verified: Boolean(verifiedAt),
        verifiedAt: verifiedAt || null,
        expiresAt: expiresAt || null,
        expired: expiresAt ? new Date(expiresAt).getTime() < Date.now() : false,
        attemptsRemaining: hash ? Math.max(0, MAX_ATTEMPTS - Number(order[`${prefix}Attempts`] || 0)) : 0
    };
}

function safeAdminOrder(order) {
    const obj = order.toObject ? order.toObject() : order;
    const { pickupOtpHash, pickupOtpCipher, pickupOtpAttempts, deliveryOtpHash, deliveryOtpCipher, deliveryOtpAttempts, ...safe } = obj;
    return { ...safe, pickupOtp: otpSummary(obj, 'pickup'), deliveryOtp: otpSummary(obj, 'delivery') };
}

function orderRequiresOtp(order) {
    return Boolean(order.pickupOtpHash || order.deliveryOtpHash);
}

function dispatchOtpGuard(order, status, dispatchStatus) {
    if (!orderRequiresOtp(order)) return '';
    const nextStatus = status || order.status;
    const nextDispatch = dispatchStatus || order.dispatchStatus;
    if ((nextStatus === 'shipped' || ['picked-up', 'in-transit'].includes(nextDispatch)) && !order.pickupOtpVerifiedAt) {
        return 'Verify the seller pickup OTP before dispatching this order';
    }
    if ((nextStatus === 'delivered' || nextDispatch === 'delivered') && !order.deliveryOtpVerifiedAt) {
        return 'Verify the buyer delivery OTP before marking this order delivered';
    }
    return '';
}

async function findOtpOrder(id) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return Order.findById(id).select('+pickupOtpHash +pickupOtpCipher +deliveryOtpHash +deliveryOtpCipher');
}

function splitOrigins(value = '') {
    return String(value)
        .split(',')
        .map(origin => origin.trim().replace(/\/$/, ''))
        .filter(Boolean);
}

function normalizeOrigins(origins) {
    return [...new Set((Array.isArray(origins) ? origins : splitOrigins(origins)).map(origin => String(origin).trim().replace(/\/$/, '')).filter(Boolean))];
}

function defaultSiteMedia() {
    return Object.fromEntries(Object.entries(SITE_MEDIA_SLOTS).map(([key, slot]) => [key, {
        type: slot.type,
        label: slot.label,
        url: slot.fallback
    }]));
}

function normalizeSiteMedia(value = {}) {
    const defaults = defaultSiteMedia();
    const source = value && typeof value === 'object' ? value : {};
    Object.entries(SITE_MEDIA_SLOTS).forEach(([key, slot]) => {
        const current = source[key] && typeof source[key] === 'object' ? source[key] : {};
        defaults[key] = {
            type: current.type === 'video' || current.type === 'image' ? current.type : slot.type,
            label: slot.label,
            url: String(current.url || defaults[key].url || '').trim()
        };
    });
    return defaults;
}

function uploadUrl(req, filename) {
    return `${req.protocol}://${req.get('host')}/uploads/site/${filename}`;
}

// Public site media settings used by the frontend.
router.get('/site-media', async (req, res) => {
    const setting = await AppSetting.findOne({ key: SITE_MEDIA_KEY }).lean();
    res.json({ media: normalizeSiteMedia(setting?.value?.media || setting?.value || {}) });
});

router.use(protect, staffOnly); // every route below is CIRVIO staff-only

// GET /api/admin/client-origins — frontend URLs allowed by CORS
router.get('/client-origins', async (req, res) => {
    const envOrigins = splitOrigins(process.env.CLIENT_ORIGINS || process.env.CLIENT_ORIGIN || '*');
    const setting = await AppSetting.findOne({ key: 'allowedOrigins' }).lean();
    const origins = Array.isArray(setting?.value?.origins) ? setting.value.origins : [];
    res.json({ envOrigins, origins });
});

// PUT /api/admin/client-origins   body: { origins: ["https://..."] }
router.put('/client-origins', requireAdmin, async (req, res) => {
    const origins = normalizeOrigins(req.body.origins);
    const invalid = origins.find(origin => {
        try {
            const url = new URL(origin);
            return !['http:', 'https:'].includes(url.protocol);
        } catch (e) {
            return true;
        }
    });
    if (invalid) return res.status(400).json({ message: `Invalid URL: ${invalid}` });

    const setting = await AppSetting.findOneAndUpdate(
        { key: 'allowedOrigins' },
        { value: { origins } },
        { new: true, upsert: true }
    );
    res.json({ origins: setting.value.origins });
});

// POST /api/admin/employees — admin creates a CIRVIO employee login
// PUT /api/admin/site-media   body: { media: { key: { type, url } } }
router.put('/site-media', requireAdmin, async (req, res) => {
    const media = normalizeSiteMedia(req.body.media || {});
    const setting = await AppSetting.findOneAndUpdate(
        { key: SITE_MEDIA_KEY },
        { value: { media } },
        { new: true, upsert: true }
    );
    res.json({ media: normalizeSiteMedia(setting.value.media) });
});

// POST /api/admin/site-media/upload   form-data: media=<image/video>
router.post('/site-media/upload', requireAdmin, (req, res) => {
    siteMediaUpload.single('media')(req, res, (err) => {
        if (err) return res.status(400).json({ message: err.message || 'Upload failed' });
        if (!req.file) return res.status(400).json({ message: 'Please select an image or video' });
        res.status(201).json({
            url: uploadUrl(req, req.file.filename),
            type: req.file.mimetype.startsWith('video/') ? 'video' : 'image',
            filename: req.file.filename,
            mimeType: req.file.mimetype
        });
    });
});

router.post('/employees', requireAdmin, async (req, res) => {
    const { name, email, password, phone, city } = req.body;
    if (!name || !email || !password) {
        return res.status(400).json({ message: 'Name, email and password are required' });
    }
    if (String(password).length < 6) {
        return res.status(400).json({ message: 'Password must be at least 6 characters' });
    }
    const exists = await User.findOne({ email: email.toLowerCase() });
    if (exists) return res.status(409).json({ message: 'Email already exists' });

    const employee = await User.create({
        name,
        email,
        password,
        phone,
        city,
        role: 'employee',
        verified: true
    });
    res.status(201).json({
        employee: {
            id: employee._id,
            name: employee.name,
            email: employee.email,
            role: employee.role,
            status: employee.status
        }
    });
});

// PUT /api/admin/employees/:id/password — admin resets employee password
router.put('/employees/:id/password', requireAdmin, async (req, res) => {
    const { password } = req.body;
    if (!password || String(password).length < 6) {
        return res.status(400).json({ message: 'Password must be at least 6 characters' });
    }
    const employee = await User.findOne({ _id: req.params.id, role: 'employee' }).select('+password');
    if (!employee) return res.status(404).json({ message: 'Employee not found' });
    employee.password = password;
    await employee.save();
    res.json({ message: 'Employee password updated' });
});

// GET /api/admin/stats — top dashboard cards
router.get('/stats', async (req, res) => {
    const [totalUsers, totalProducts, pendingProducts, approvedProducts, soldProducts, totalOrders, revenueAgg, paymentPendingOrders, dispatchPendingOrders] =
        await Promise.all([
            User.countDocuments(),
            Product.countDocuments(),
            Product.countDocuments({ status: 'pending' }),
            Product.countDocuments({ status: 'approved' }),
            Product.countDocuments({ status: 'sold' }),
            Order.countDocuments(),
            Order.aggregate([{ $match: { paymentStatus: 'collected' } }, { $group: { _id: null, total: { $sum: '$totalAmount' } } }]),
            Order.countDocuments({ paymentStatus: { $ne: 'collected' }, status: { $ne: 'cancelled' } }),
            Order.countDocuments({ dispatchStatus: { $nin: ['delivered', 'returned'] }, status: { $ne: 'cancelled' } })
        ]);

    res.json({
        totalUsers,
        totalProducts,
        pendingProducts,
        approvedProducts,
        soldProducts,
        totalOrders,
        totalRevenue: revenueAgg[0] ? revenueAgg[0].total : 0,
        paymentPendingOrders,
        dispatchPendingOrders
    });
});

// GET /api/admin/users — every user + how many listings & orders they have
router.get('/users', async (req, res) => {
    const users = await User.find().sort({ createdAt: -1 }).lean();
    const [listingCounts, orderCounts] = await Promise.all([
        Product.aggregate([{ $group: { _id: '$seller', count: { $sum: 1 } } }]),
        Order.aggregate([{ $group: { _id: '$buyer', count: { $sum: 1 } } }])
    ]);
    const listingMap = Object.fromEntries(listingCounts.map((l) => [String(l._id), l.count]));
    const orderMap = Object.fromEntries(orderCounts.map((o) => [String(o._id), o.count]));

    const result = users.map((u) => ({
        ...u,
        listingsCount: listingMap[String(u._id)] || 0,
        ordersCount: orderMap[String(u._id)] || 0
    }));
    res.json({ count: result.length, users: result });
});

// GET /api/admin/map/users — staff-only map markers; exact saved addresses never leave this endpoint.
router.get('/map/users', async (req, res) => {
    const users = await User.find().select('name city role status updatedAt deliveryAddress.latitude deliveryAddress.longitude deliveryAddress.geocodedAt').lean();
    const locations = users.map(user => {
        const point = savedPoint(user.deliveryAddress || {});
        return {
            id: user._id, name: user.name, city: user.city || user.deliveryAddress?.city || '', role: user.role, status: user.status,
            updatedAt: user.deliveryAddress?.geocodedAt || user.updatedAt, latitude: point?.lat ?? null, longitude: point?.lon ?? null
        };
    });
    res.json({ count: locations.length, locatedCount: locations.filter(user => user.latitude !== null && user.longitude !== null).length, users: locations });
});

// GET /api/admin/users/:id — staff-only profile details
router.get('/users/:id', async (req, res, next) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Valid user is required' });
        const user = await User.findById(req.params.id).select('name email phone photo college course city role status verified createdAt updatedAt').lean();
        if (!user) return res.status(404).json({ message: 'User not found' });
        // Keep profile details staff-only and explicitly exclude credentials and internal account fields.
        const fields = ['_id', 'name', 'email', 'phone', 'photo', 'college', 'course', 'city', 'role', 'status', 'verified', 'createdAt', 'updatedAt'];
        res.json({ user: Object.fromEntries(fields.map(field => [field, user[field]])) });
    } catch (error) { next(error); }
});

// PUT /api/admin/users/:id/status — suspend or reactivate a user
router.put('/users/:id/status', requireAdmin, async (req, res) => {
    const { status } = req.body; // 'active' | 'suspended'
    if (!['active', 'suspended'].includes(status)) return res.status(400).json({ message: 'Invalid status' });
    const user = await User.findByIdAndUpdate(req.params.id, { status }, { new: true });
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json({ user });
});

// DELETE /api/admin/users/:id
router.delete('/users/:id', requireAdmin, async (req, res) => {
    const user = await User.findByIdAndDelete(req.params.id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json({ message: 'User deleted' });
});

// GET /api/admin/products — every listing, seller populated, optional ?status=pending
router.get('/products', async (req, res) => {
    const filter = {};
    if (req.query.status) filter.status = req.query.status;
    const products = await Product.find(filter)
        .populate('seller', 'name email phone photo college city')
        .sort({ createdAt: -1, _id: -1 })
        .lean();
    res.json({ count: products.length, products });
});

// PUT /api/admin/products/:id/review-viewed — mark photos/details as seen by staff
router.put('/products/:id/review-viewed', async (req, res, next) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Valid listing is required' });
        let product = await Product.findOneAndUpdate({ _id: req.params.id, reviewViewedAt: null },
            { $set: { reviewViewedAt: new Date(), reviewViewedBy: req.user._id } }, { new: true });
        if (!product) product = await Product.findById(req.params.id);
        if (!product) return res.status(404).json({ message: 'Product not found' });
        await listingNotifications.recordListingEvent(product, 'viewed', { occurredAt: product.reviewViewedAt });
        await product.populate('seller', 'name email college city');
        res.json({ product });
    } catch (error) { next(error); }
});

// PUT /api/admin/products/:id/approve
router.put('/products/:id/approve', async (req, res, next) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Valid listing is required' });
        const product = await Product.findOneAndUpdate({ _id: req.params.id, status: { $in: ['pending', 'rejected'] }, reviewViewedAt: { $ne: null } },
            { $set: { status: 'approved', decidedAt: new Date(), rejectReason: '' }, $inc: { decisionRevision: 1 } }, { new: true });
        const current = product || await Product.findById(req.params.id);
        if (!current) return res.status(404).json({ message: 'Product not found' });
        if (!current.reviewViewedAt) return res.status(400).json({ message: 'View listing images/details before approving this product' });
        if (current.status !== 'approved') return res.status(409).json({ message: 'This listing cannot be approved in its current state' });
        await listingNotifications.recordListingEvent(current, 'viewed', { occurredAt: current.reviewViewedAt });
        await listingNotifications.recordListingEvent(current, 'approved', { occurredAt: current.decidedAt });
        res.json({ product: current });
    } catch (error) { next(error); }
});

// PUT /api/admin/products/:id/reject   body: { reason }
router.put('/products/:id/reject', async (req, res, next) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Valid listing is required' });
        const product = await Product.findOneAndUpdate({ _id: req.params.id, status: { $in: ['pending', 'approved'] } },
            { $set: { status: 'rejected', decidedAt: new Date(), rejectReason: String(req.body.reason || 'Does not meet CIRVIO guidelines').slice(0, 1000) }, $inc: { decisionRevision: 1 } }, { new: true });
        const current = product || await Product.findById(req.params.id);
        if (!current) return res.status(404).json({ message: 'Product not found' });
        if (current.status !== 'rejected') return res.status(409).json({ message: 'This listing cannot be rejected in its current state' });
        await listingNotifications.recordListingEvent(current, 'rejected', { occurredAt: current.decidedAt });
        res.json({ product: current });
    } catch (error) { next(error); }
});

// DELETE /api/admin/products/:id
router.delete('/products/:id', requireAdmin, async (req, res) => {
    const product = await Product.findByIdAndDelete(req.params.id);
    if (!product) return res.status(404).json({ message: 'Product not found' });
    res.json({ message: 'Product deleted' });
});

// GET /api/admin/orders — full orders, buyer + item.seller + item.product populated
router.get('/orders', async (req, res) => {
    const orders = await Order.find()
        .select('+pickupOtpHash +pickupOtpCipher +deliveryOtpHash +deliveryOtpCipher')
        .populate('buyer', 'name email college city phone deliveryAddress')
        .populate('items.seller', 'name email college city phone deliveryAddress')
        .populate('items.product', 'title category images pickupAddress pickupPinCode location shippingWeightKg condition type price originalPrice rentalTerm description classification college')
        .sort({ createdAt: -1 });
    res.json({ count: orders.length, orders: orders.map(safeAdminOrder) });
});

async function populateOrder(id) {
    return Order.findById(id)
        .select('+pickupOtpHash +pickupOtpCipher +deliveryOtpHash +deliveryOtpCipher')
        .populate('buyer', 'name email college city phone deliveryAddress')
        .populate('items.seller', 'name email college city phone deliveryAddress')
        .populate('items.product', 'title category images status pickupAddress pickupPinCode location shippingWeightKg condition type price originalPrice rentalTerm description classification college')
        .populate('lastUpdatedBy', 'name email role');
}

// GET /api/admin/purchases — flattened rows: buyer + product + seller paired,
// exactly what the dashboard "who bought what from whom" table needs.
router.get('/purchases', async (req, res) => {
    const orders = await Order.find()
        .select('+pickupOtpHash +pickupOtpCipher +deliveryOtpHash +deliveryOtpCipher')
        .populate('buyer', 'name email college city phone deliveryAddress')
        .populate('items.seller', 'name email college city phone deliveryAddress')
        .populate('items.product', 'title category images status pickupAddress pickupPinCode location shippingWeightKg condition type price originalPrice rentalTerm description classification college')
        .sort({ createdAt: -1 })
        .lean();

    const rows = [];
    orders.forEach((order) => {
        order.items.forEach((item) => {
            rows.push({
                orderId: order._id,
                orderStatus: order.status,
                paymentStatus: order.paymentStatus || 'pending',
                paymentMode: order.paymentMode || 'manual',
                paymentReference: order.paymentReference || '',
                dispatchStatus: order.dispatchStatus || 'not-dispatched',
                dispatchMode: order.dispatchMode || 'pending',
                trackingId: order.trackingId || '',
                dispatchPartner: order.dispatchPartner || '',
                dispatchDate: order.dispatchDate,
                deliveredAt: order.deliveredAt,
                pickupOtp: otpSummary(order, 'pickup'),
                deliveryOtp: otpSummary(order, 'delivery'),
                adminNotes: order.adminNotes || '',
                deliveryAddress: order.deliveryAddress || '',
                sellerPickupAddress: item.sourcePickupAddress || item.product?.pickupAddress || item.product?.location || '',
                sellerPickupPinCode: item.sourcePinCode || item.product?.pickupPinCode || '',
                delivery: order.delivery || {},
                subtotal: order.totalAmount || 0,
                grandTotal: order.grandTotal,
                updatedAt: order.updatedAt,
                date: order.createdAt,
                buyer: order.buyer,
                seller: item.seller,
                product: item.product,
                title: item.title,
                price: item.price,
                qty: item.qty
            });
        });
    });
    res.json({ count: rows.length, purchases: rows });
});

// Staff-only route information for one purchased item. Exact addresses never leave the admin API.
router.get('/orders/:id/locations', async (req, res, next) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Valid order is required' });
        const order = await Order.findById(req.params.id).lean();
        if (!order) return res.status(404).json({ message: 'Order not found' });
        const productId = String(req.query.productId || '');
        const item = (order.items || []).find(entry => String(entry.product) === productId) || order.items?.[0];
        if (!item) return res.status(404).json({ message: 'Order item not found' });
        const [sellerUser, buyerUser] = await Promise.all([
            User.findById(item.seller).select('city deliveryAddress').lean(),
            User.findById(order.buyer).select('city deliveryAddress').lean()
        ]);
        const admin = routeLocation('CIRVIO operations base', req.user);
        const seller = routeLocation('Seller pickup', sellerUser, item.sourcePickupAddress, item.sourcePinCode, {
            latitude: item.sourcePickupLatitude,
            longitude: item.sourcePickupLongitude
        });
        const buyer = routeLocation('Buyer delivery', buyerUser, order.deliveryAddress, order.delivery?.deliveryPinCode, {
            latitude: order.delivery?.destinationLatitude,
            longitude: order.delivery?.destinationLongitude
        });
        const [adminToSeller, sellerToBuyer, adminToBuyer] = await Promise.all([
            staffRoute(admin, seller), staffRoute(seller, buyer), staffRoute(admin, buyer)
        ]);
        res.json({ locations: { admin, seller, buyer }, routes: { adminToSeller, sellerToBuyer, adminToBuyer } });
    } catch (error) { next(error); }
});

function populateAdminThread(query) {
    return query
        .populate('sender', 'name email college city phone')
        .populate('createdBy', 'name')
        .populate('replies.sender', 'name email')
        .populate({ path: 'product', select: 'title category location images seller', populate: { path: 'seller', select: 'name email college city phone' } });
}

// Staff can find a recipient without downloading every account and its marketplace totals.
router.get('/message-recipients', async (req, res, next) => {
    try {
        const search = String(req.query.q || '').trim().slice(0, 100);
        const filter = { _id: { $ne: req.user._id } };
        if (search) {
            const literal = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            filter.$or = ['name', 'email', 'phone'].map(field => ({ [field]: { $regex: literal, $options: 'i' } }));
        }
        const users = await User.find(filter).select('name email phone college city status role').sort({ name: 1, _id: 1 }).limit(30).lean();
        res.json({ users });
    } catch (err) { next(err); }
});

// Opening a listing creates a private seller/staff thread, separate from buyer group enquiries.
router.post('/messages/conversations', async (req, res, next) => {
    try {
        let { userId, productId } = req.body;
        let product = null;
        if (productId) {
            if (!mongoose.Types.ObjectId.isValid(productId)) return res.status(400).json({ message: 'Valid listing is required' });
            product = await Product.findById(productId);
            if (!product) return res.status(404).json({ message: 'Listing not found' });
            if (userId && String(userId) !== String(product.seller)) return res.status(400).json({ message: 'Choose the listing seller for this conversation' });
            userId = product.seller;
        }
        if (!userId || !mongoose.Types.ObjectId.isValid(userId)) return res.status(400).json({ message: 'Valid user is required' });
        if (String(userId) === String(req.user._id)) return res.status(400).json({ message: 'Choose another user to message' });
        const user = await User.findById(userId).select('_id');
        if (!user) return res.status(404).json({ message: 'User not found' });
        const { message, created } = await openDirectConversation({ userId: user._id, actor: req.user, product });
        const populated = await populateAdminThread(Message.findById(message._id)).lean();
        res.status(created ? 201 : 200).json({ message: populated });
    } catch (err) { next(err); }
});

// GET /api/admin/messages — user conversations and product group enquiries.
router.get('/messages', async (req, res, next) => {
    try {
        const messages = await populateAdminThread(Message.find({ recipientRole: 'admin' }))
            .sort({ updatedAt: -1 })
            .lean();

        res.json({ count: messages.length, messages });
    } catch (err) { next(err); }
});

// POST /api/admin/messages/:id/reply — CIRVIO staff replies to the user enquiry.
router.post('/messages/:id/reply', async (req, res, next) => {
    try {
        const text = String(req.body.text || '').trim();
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Valid conversation is required' });
        if (!text) return res.status(400).json({ message: 'Reply is required' });
        if (text.length > 2000) return res.status(400).json({ message: 'Messages can be up to 2000 characters' });

        const message = await Message.findById(req.params.id);
        if (!message) return res.status(404).json({ message: 'Message not found' });

        message.replies.push({
            sender: req.user._id,
            senderRole: req.user.role === 'admin' ? 'admin' : 'employee',
            text
        });
        message.readByAdminAt = message.readByAdminAt || new Date();
        await message.save();
        notifications.queueMessageNotification(message, req.user);

        const updated = await populateAdminThread(Message.findById(message._id)).lean();

        res.status(201).json({ message: updated });
    } catch (err) { next(err); }
});

// PUT /api/admin/orders/:id/status   body: { status }
router.put('/orders/:id/status', async (req, res, next) => {
    try {
        const { status } = req.body;
        if (!ORDER_STATUSES.includes(status)) return res.status(400).json({ message: 'Invalid status' });
        const order = await findOtpOrder(req.params.id);
        if (!order) return res.status(404).json({ message: 'Order not found' });
        const dispatchStatus = status === 'shipped' ? 'in-transit' : (status === 'delivered' ? 'delivered' : order.dispatchStatus);
        const blocked = dispatchOtpGuard(order, status, dispatchStatus);
        if (blocked) return res.status(400).json({ message: blocked });
        order.status = status;
        order.lastUpdatedBy = req.user._id;
        if (status === 'shipped') { order.dispatchStatus = 'in-transit'; order.dispatchDate = order.dispatchDate || new Date(); }
        if (status === 'delivered') { order.dispatchStatus = 'delivered'; order.deliveredAt = new Date(); }
        await order.save();
        res.json({ order: safeAdminOrder(await populateOrder(order._id)) });
    } catch (error) { next(error); }
});

// POST /api/admin/orders/:id/otp/verify ? pickup verification automatically dispatches; delivery verification completes the order.
router.post('/orders/:id/otp/verify', async (req, res, next) => {
    try {
        const stage = req.body.stage === 'pickup' ? 'pickup' : (req.body.stage === 'delivery' ? 'delivery' : '');
        const code = String(req.body.otp || '').trim();
        if (!stage || !/^\d{6}$/.test(code)) return res.status(400).json({ message: 'Enter the 6-digit pickup or delivery OTP' });
        const order = await findOtpOrder(req.params.id);
        if (!order) return res.status(404).json({ message: 'Order not found' });
        if (order.status === 'cancelled') return res.status(400).json({ message: 'Cancelled orders cannot be verified' });
        const prefix = stage === 'pickup' ? 'pickupOtp' : 'deliveryOtp';
        if (!order[`${prefix}Hash`]) return res.status(400).json({ message: 'This older order does not have OTP dispatch enabled' });
        if (order[`${prefix}VerifiedAt`]) return res.json({ message: `${stage === 'pickup' ? 'Pickup' : 'Delivery'} OTP was already verified`, order: safeAdminOrder(await populateOrder(order._id)) });
        if (new Date(order[`${prefix}ExpiresAt`]).getTime() < Date.now()) return res.status(410).json({ message: 'This OTP has expired. Create a new order handover code.' });
        if (Number(order[`${prefix}Attempts`] || 0) >= MAX_ATTEMPTS) return res.status(423).json({ message: 'Too many incorrect attempts. Create a new order handover code.' });
        if (stage === 'delivery' && !order.pickupOtpVerifiedAt) return res.status(400).json({ message: 'Verify the seller pickup OTP before accepting the delivery OTP' });
        if (!matchesOtp(code, order[`${prefix}Hash`])) {
            order[`${prefix}Attempts`] = Number(order[`${prefix}Attempts`] || 0) + 1;
            await order.save();
            return res.status(400).json({ message: `Incorrect OTP. ${Math.max(0, MAX_ATTEMPTS - order[`${prefix}Attempts`])} attempt(s) remaining.` });
        }
        const now = new Date();
        order[`${prefix}VerifiedAt`] = now;
        order.lastUpdatedBy = req.user._id;
        if (stage === 'pickup') {
            order.dispatchStatus = 'in-transit';
            order.status = 'shipped';
            order.dispatchDate = order.dispatchDate || now;
        } else {
            order.dispatchStatus = 'delivered';
            order.status = 'delivered';
            order.deliveredAt = now;
        }
        await order.save();
        res.json({ message: stage === 'pickup' ? 'Pickup verified. Dispatch started automatically.' : 'Delivery verified. Order completed.', order: safeAdminOrder(await populateOrder(order._id)) });
    } catch (error) { next(error); }
});

// PUT /api/admin/orders/:id/delivery-quote ? finalise a 5 kg+ courier amount; customer discount rules still apply.
router.put('/orders/:id/delivery-quote', async (req, res, next) => {
    try {
        const order = await findOtpOrder(req.params.id);
        if (!order) return res.status(404).json({ message: 'Order not found' });
        order.delivery = applyCourierQuote(order.delivery, order.totalAmount, req.body.actualCourierRate, await getDeliveryRules());
        order.grandTotal = Number(order.totalAmount || 0) + Number(order.delivery.finalFee || 0);
        order.lastUpdatedBy = req.user._id;
        await order.save();
        res.json({ order: safeAdminOrder(await populateOrder(order._id)) });
    } catch (error) {
        if (/courier quote|actual courier rate/i.test(error.message || '')) return res.status(400).json({ message: error.message });
        next(error);
    }
});

function warehouseInput(input = {}) {
    const clean = (key, max = 180) => String(input[key] || '').trim().replace(/\s+/g, ' ').slice(0, max);
    const number = (key, min, max) => { const value = Number(input[key]); return Number.isFinite(value) && value >= min && value <= max ? value : null; };
    const pinCode = clean('pinCode', 6); const latitude = number('latitude', -90, 90); const longitude = number('longitude', -180, 180);
    if (!clean('name', 160) || clean('line1').length < 5 || !clean('city', 100) || !clean('state', 100) || !/^\d{6}$/.test(pinCode) || latitude === null || longitude === null) throw Object.assign(new Error('Warehouse name, complete address, 6-digit PIN code and exact map pin are required'), { status: 400 });
    return { name: clean('name', 160), contactPerson: clean('contactPerson', 120), phone: clean('phone', 20), buildingName: clean('buildingName', 160), unit: clean('unit', 80), floor: clean('floor', 40), line1: clean('line1'), line2: clean('line2'), landmark: clean('landmark', 120), city: clean('city', 100), district: clean('district', 100), state: clean('state', 100), country: clean('country', 80) || 'India', pinCode, latitude, longitude, formattedAddress: clean('formattedAddress', 700), verificationStatus: input.verificationStatus === 'verified' ? 'verified' : 'pending' };
}
function warehouseAddress(warehouse) { return [warehouse.buildingName, warehouse.unit, warehouse.line1, warehouse.line2, warehouse.landmark, warehouse.city, warehouse.state].filter(Boolean).join(', '); }
async function setDefaultWarehouse(warehouse) { await Warehouse.updateMany({ _id: { $ne: warehouse._id } }, { $set: { isDefault: false } }); warehouse.isDefault = true; await warehouse.save(); return warehouse; }

router.get('/warehouses', ...requireAdmin, async (req, res, next) => { try { res.json({ warehouses: await Warehouse.find().sort({ isDefault: -1, updatedAt: -1 }).lean() }); } catch (error) { next(error); } });
router.post('/warehouses', ...requireAdmin, async (req, res, next) => { try { const warehouse = await Warehouse.create(warehouseInput(req.body)); if (req.body.isDefault || await Warehouse.countDocuments() === 1) await setDefaultWarehouse(warehouse); res.status(201).json({ warehouse }); } catch (error) { if (error.status) return res.status(error.status).json({ message: error.message }); next(error); } });
router.put('/warehouses/:id', ...requireAdmin, async (req, res, next) => { try { const warehouse = await Warehouse.findById(req.params.id); if (!warehouse) return res.status(404).json({ message: 'Warehouse not found' }); Object.assign(warehouse, warehouseInput({ ...warehouse.toObject(), ...req.body })); await warehouse.save(); if (req.body.isDefault) await setDefaultWarehouse(warehouse); res.json({ warehouse }); } catch (error) { if (error.status) return res.status(error.status).json({ message: error.message }); next(error); } });
router.delete('/warehouses/:id', ...requireAdmin, async (req, res, next) => { try { const warehouse = await Warehouse.findById(req.params.id); if (!warehouse) return res.status(404).json({ message: 'Warehouse not found' }); if (await Shipment.exists({ warehouse: warehouse._id, shipmentStatus: { $nin: ['delivered', 'cancelled'] } })) return res.status(409).json({ message: 'This warehouse is used by an active shipment and cannot be deleted' }); await warehouse.deleteOne(); res.json({ ok: true }); } catch (error) { next(error); } });

router.get('/logistics/rates', ...requireAdmin, async (req, res, next) => { try { res.json({ rules: await getDeliveryRules() }); } catch (error) { next(error); } });
router.put('/logistics/rates', ...requireAdmin, async (req, res, next) => { try { res.json({ rules: await saveDeliveryRules(req.body) }); } catch (error) { next(error); } });
router.get('/logistics/shipments', async (req, res, next) => { try { const filter = {}; if (req.query.direction && ['inbound', 'outbound'].includes(req.query.direction)) filter.direction = req.query.direction; if (req.query.seller && mongoose.Types.ObjectId.isValid(req.query.seller)) filter.seller = req.query.seller; const shipments = await Shipment.find(filter).populate('seller', 'name email').populate('buyer', 'name email').populate('warehouse', 'name city').sort({ createdAt: -1 }).limit(500).lean(); res.json({ shipments }); } catch (error) { next(error); } });
router.get('/logistics/summary', async (req, res, next) => { try { const shipments = await Shipment.find().lean(); const sum = (selector) => shipments.filter(selector).reduce((total, item) => total + Number(item.finalCharge ?? item.actualCourierCost ?? 0), 0); const inbound = sum(item => item.direction === 'inbound'); const outboundCollected = shipments.filter(item => item.direction === 'outbound').reduce((total, item) => total + Number(item.deliveryAmountCollected || 0), 0); const actualCourierExpenses = shipments.reduce((total, item) => total + Number(item.actualCourierCost || 0), 0); res.json({ totals: { inboundShippingExpenses: inbound, outboundShippingExpenses: shipments.filter(item => item.direction === 'outbound').reduce((total, item) => total + Number(item.estimatedCost || 0) + Number(item.handlingFee || 0), 0), deliveryChargesCollected: outboundCollected, actualCourierExpenses, logisticsDifference: outboundCollected - actualCourierExpenses - inbound }, shipmentCount: shipments.length }); } catch (error) { next(error); } });
router.post('/logistics/inbound', ...requireAdmin, async (req, res, next) => { try {
    const warehouse = await Warehouse.findById(req.body.warehouseId || (await Warehouse.findOne({ isDefault: true }))?._id); if (!warehouse) return res.status(400).json({ message: 'Set a warehouse before creating an inbound shipment' });
    const seller = await User.findById(req.body.sellerId).select('deliveryAddress'); if (!seller) return res.status(404).json({ message: 'Seller not found' });
    const destination = seller.deliveryAddress || {}; const sellerAddress = addressText(destination); if (!validLocation(sellerAddress, destination.pinCode) || !savedPoint(destination)) return res.status(400).json({ message: 'Seller needs a complete receiving address and exact map pin' });
    const weight = Number(req.body.shipmentWeightKg); if (!Number.isFinite(weight) || weight < 0.05) return res.status(400).json({ message: 'Enter a valid shipment weight' });
    const route = await routeDetails({ originAddress: warehouseAddress(warehouse), originPinCode: warehouse.pinCode, originLatitude: warehouse.latitude, originLongitude: warehouse.longitude, destinationAddress: sellerAddress, destinationPinCode: destination.pinCode, destinationLatitude: destination.latitude, destinationLongitude: destination.longitude });
    const rules = await getDeliveryRules(); const quote = calculateDelivery({ subtotal: 0, shipmentWeightKg: weight, deliveryPinCode: destination.pinCode, routeSegments: [{ seller: seller._id, shipmentWeightKg: weight, distanceKm: route.distanceKm, routeEstimated: route.estimated }], rules }); const segment = quote.segments[0];
    const shipment = await Shipment.create({ direction: 'inbound', warehouse: warehouse._id, seller: seller._id, pickupSnapshot: { address: warehouseAddress(warehouse), pinCode: warehouse.pinCode, latitude: warehouse.latitude, longitude: warehouse.longitude }, deliverySnapshot: { address: sellerAddress, pinCode: destination.pinCode, latitude: destination.latitude, longitude: destination.longitude }, routeDistanceKm: route.distanceKm, routeEstimated: Boolean(route.estimated), routeDurationSeconds: route.durationSeconds || null, routingProvider: route.provider || '', routeCalculatedAt: new Date(), shipmentWeightKg: weight, rateSnapshot: { rules, segment }, estimatedCost: segment.baseFee, handlingFee: segment.handlingFee || 0, finalCharge: segment.finalFee, calculationStatus: segment.quoteStatus, shipmentStatus: 'pending' }); res.status(201).json({ shipment });
} catch (error) { if (error.status || /shipment|route|address|weight|serviceable/i.test(error.message || '')) return res.status(error.status || 400).json({ message: error.message }); next(error); } });
router.put('/logistics/shipments/:id', async (req, res, next) => { try { const shipment = await Shipment.findById(req.params.id); if (!shipment) return res.status(404).json({ message: 'Shipment not found' }); const allowed = ['shipmentStatus', 'courier', 'trackingId', 'actualCourierCost']; allowed.forEach(key => { if (req.body[key] !== undefined) shipment[key] = key === 'actualCourierCost' ? Number(req.body[key]) : req.body[key]; }); await shipment.save(); res.json({ shipment }); } catch (error) { next(error); } });

// PUT /api/admin/orders/:id/operations
router.put('/orders/:id/operations', async (req, res, next) => {
    const update = { lastUpdatedBy: req.user._id };
    const {
        status,
        paymentStatus,
        paymentMode,
        paymentReference,
        dispatchStatus,
        dispatchMode,
        trackingId,
        dispatchPartner,
        dispatchDate,
        deliveredAt,
        deliveryAddress,
        adminNotes
    } = req.body;

    if (status !== undefined) {
        if (!ORDER_STATUSES.includes(status)) return res.status(400).json({ message: 'Invalid order status' });
        update.status = status;
    }
    if (paymentStatus !== undefined) {
        if (!PAYMENT_STATUSES.includes(paymentStatus)) return res.status(400).json({ message: 'Invalid payment status' });
        update.paymentStatus = paymentStatus;
    }
    if (paymentMode !== undefined) {
        if (!PAYMENT_MODES.includes(paymentMode)) return res.status(400).json({ message: 'Invalid payment mode' });
        update.paymentMode = paymentMode;
    }
    if (dispatchStatus !== undefined) {
        if (!DISPATCH_STATUSES.includes(dispatchStatus)) return res.status(400).json({ message: 'Invalid dispatch status' });
        update.dispatchStatus = dispatchStatus;
        if (dispatchStatus === 'in-transit' && !status) update.status = 'shipped';
        if (dispatchStatus === 'delivered' && !status) update.status = 'delivered';
    }
    if (dispatchMode !== undefined) {
        if (!DISPATCH_MODES.includes(dispatchMode)) return res.status(400).json({ message: 'Invalid dispatch mode' });
        update.dispatchMode = dispatchMode;
    }

    if (paymentReference !== undefined) update.paymentReference = String(paymentReference).trim();
    if (trackingId !== undefined) update.trackingId = String(trackingId).trim();
    if (dispatchPartner !== undefined) update.dispatchPartner = String(dispatchPartner).trim();
    if (deliveryAddress !== undefined) update.deliveryAddress = String(deliveryAddress).trim();
    if (adminNotes !== undefined) update.adminNotes = String(adminNotes).trim();
    if (dispatchDate !== undefined) update.dispatchDate = dispatchDate ? new Date(dispatchDate) : null;
    if (deliveredAt !== undefined) update.deliveredAt = deliveredAt ? new Date(deliveredAt) : null;

    try {
        const order = await findOtpOrder(req.params.id);
        if (!order) return res.status(404).json({ message: 'Order not found' });
        const blocked = dispatchOtpGuard(order, update.status, update.dispatchStatus);
        if (blocked) return res.status(400).json({ message: blocked });
        Object.assign(order, update);
        await order.save();
        res.json({ order: safeAdminOrder(await populateOrder(order._id)) });
    } catch (error) { next(error); }
});

module.exports = router;
