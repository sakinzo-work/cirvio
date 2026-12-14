const express = require('express');
const jwt = require('jsonwebtoken');
const https = require('https');
const crypto = require('crypto');
const User = require('../models/User');
const Product = require('../models/Product');
const Notification = require('../models/Notification');
const { protect } = require('../middleware/auth');
const { normalizeEducationProfile, normalizeInterests } = require('../services/listing-categories');
const { reverseGeocodeLocation, searchLocations } = require('../services/delivery-distance');
const push = require('../services/message-notifications');
const { sendPasswordResetOtp } = require('../services/password-reset-email');

const router = express.Router();
let firebaseCertCache = { expiresAt: 0, certs: null };

function signToken(user) {
    if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not configured');
    const isStaff = ['admin', 'employee'].includes(user.role);
    return jwt.sign({ id: user._id || user.id }, process.env.JWT_SECRET, {
        // Operations sessions renew while the admin app is active; a longer fallback avoids losing review alerts.
        expiresIn: isStaff ? (process.env.ADMIN_JWT_EXPIRES_IN || '180d') : (process.env.JWT_EXPIRES_IN || '90d')
    });
}

function sendUser(user) {
    const ratings = Array.isArray(user.trustRatings) ? user.trustRatings : [];
    const ratingTotal = ratings.reduce((sum, rating) => sum + Number(rating.value || 0), 0);
    return {
        id: user._id,
        name: user.name,
        email: user.email,
        college: user.college,
        course: user.course,
        city: user.city,
        phone: user.phone,
        photo: user.photo,
        education: user.education || {},
        interests: Array.isArray(user.interests) ? user.interests : [],
        deliveryAddress: user.deliveryAddress || {},
        onboardingCompleted: user.onboardingCompleted === true,
        authProvider: user.authProvider,
        passwordSet: user.passwordSet !== false,
        role: user.role,
        verified: user.verified,
        trustRatingAverage: ratings.length ? ratingTotal / ratings.length : 0,
        trustRatingCount: ratings.length,
        createdAt: user.createdAt
    };
}

function normalizeDeliveryAddress(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const clean = (key, max = 180) => String(source[key] || '').trim().replace(/\s+/g, ' ').slice(0, max);
    const coordinate = (value, min, max) => {
        if (value === null || value === undefined || String(value).trim() === '') return null;
        const number = Number(value);
        return Number.isFinite(number) && number >= min && number <= max ? number : null;
    };
    const pinCode = clean('pinCode', 6);
    if (!/^\d{6}$/.test(pinCode)) throw new Error('Enter a valid 6-digit PIN code');
    const result = {
        buildingName: clean('buildingName', 160), line1: clean('line1'), line2: clean('line2'), landmark: clean('landmark', 120),
        city: clean('city', 100), state: clean('state', 100), pinCode
    };
    if (result.line1.length < 5 || !result.city || !result.state) throw new Error('Enter your house/building, city, state and PIN code');
    const latitude = coordinate(source.latitude, -90, 90);
    const longitude = coordinate(source.longitude, -180, 180);
    if (latitude !== null && longitude !== null) {
        result.latitude = latitude;
        result.longitude = longitude;
        const geocodedAt = source.geocodedAt ? new Date(source.geocodedAt) : new Date();
        result.geocodedAt = Number.isNaN(geocodedAt.getTime()) ? new Date() : geocodedAt;
    } else {
        result.latitude = null;
        result.longitude = null;
        result.geocodedAt = null;
    }
    return result;
}

function deliveryAddressText(address = {}) {
    return [address.buildingName, address.line1, address.line2, address.landmark, address.city, address.state].filter(Boolean).join(', ');
}

function sendPublicUser(user, viewerId = '') {
    const safe = sendUser(user);
    const ratings = Array.isArray(user.trustRatings) ? user.trustRatings : [];
    const ownRating = ratings.find((rating) => String(rating.user) === String(viewerId));
    return {
        id: safe.id,
        name: safe.name,
        college: safe.college,
        course: safe.course,
        city: safe.city,
        photo: safe.photo,
        verified: safe.verified,
        trustRatingAverage: safe.trustRatingAverage,
        trustRatingCount: safe.trustRatingCount,
        myTrustRating: ownRating ? ownRating.value : 0,
        createdAt: safe.createdAt
    };
}

function issueSession(user, res, status = 200, extra = {}) {
    queueDeliveryAddressReminder(user);
    const token = signToken(user);
    return res.status(status).json({ token, user: sendUser(user), ...extra });
}

function hasDeliveryAddress(address = {}) {
    return String(address.line1 || '').trim().length >= 5 && /^\d{6}$/.test(String(address.pinCode || '').trim());
}

function queueDeliveryAddressReminder(user) {
    if (!user || hasDeliveryAddress(user.deliveryAddress) || ['admin', 'employee'].includes(user.role)) return;
    Notification.create({
        recipient: user._id,
        eventKey: `delivery-address-required:${user._id}`,
        type: 'account', status: 'address-required',
        title: 'Set your delivery address',
        text: 'Add your saved address and PIN code to calculate delivery charges automatically.'
    }).then(notification => {
        push.sendPushNotifications([String(user._id)], {
            kind: 'account', status: 'address-required', notificationId: String(notification._id),
            title: notification.title, body: notification.text, tag: `delivery-address-required:${user._id}`
        }, { app: 'site' }).catch(() => console.warn('Address reminder push delivery is unavailable'));
    }).catch(error => { if (error?.code !== 11000) console.warn('Address reminder could not be created'); });
}

function allowedGoogleAudiences() {
    return String(process.env.GOOGLE_CLIENT_IDS || process.env.GOOGLE_CLIENT_ID || '')
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
}

function firebaseProjectId() {
    return process.env.FIREBASE_PROJECT_ID || 'cirvio';
}

function resetOtpHash(email, otp) {
    return crypto.createHash('sha256').update(`${email}:${otp}:${process.env.JWT_SECRET || ''}`).digest('hex');
}

function getJson(url) {
    return new Promise((resolve, reject) => {
        https.get(url, (googleRes) => {
            let body = '';
            googleRes.on('data', chunk => { body += chunk; });
            googleRes.on('end', () => {
                try {
                    const data = JSON.parse(body);
                    if (googleRes.statusCode < 200 || googleRes.statusCode >= 300) {
                        return reject(new Error(data.error_description || data.error || 'Token verification failed'));
                    }
                    resolve(data);
                } catch (err) {
                    reject(err);
                }
            });
        }).on('error', reject);
    });
}

async function getFirebaseCerts() {
    if (firebaseCertCache.certs && firebaseCertCache.expiresAt > Date.now()) return firebaseCertCache.certs;
    const certs = await getJson('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
    firebaseCertCache = { certs, expiresAt: Date.now() + 55 * 60 * 1000 };
    return certs;
}

async function verifyFirebaseToken(idToken) {
    const decoded = jwt.decode(idToken, { complete: true });
    if (!decoded?.header?.kid) throw new Error('Invalid Firebase token');
    const certs = await getFirebaseCerts();
    const cert = certs[decoded.header.kid];
    if (!cert) throw new Error('Firebase certificate not found');
    const projectId = firebaseProjectId();
    const payload = jwt.verify(idToken, cert, {
        algorithms: ['RS256'],
        audience: projectId,
        issuer: `https://securetoken.google.com/${projectId}`
    });
    if (!payload.email) throw new Error('Firebase account has no email');
    return {
        email: payload.email,
        email_verified: payload.email_verified !== false,
        name: payload.name || payload.email.split('@')[0],
        picture: payload.picture || '',
        sub: payload.user_id || payload.sub
    };
}

async function verifyGoogleToken(idToken) {
    const decoded = jwt.decode(idToken);
    if (decoded?.iss === `https://securetoken.google.com/${firebaseProjectId()}`) {
        return verifyFirebaseToken(idToken);
    }

    const payload = await getJson(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
    const audiences = allowedGoogleAudiences();
    if (audiences.length && !audiences.includes(payload.aud)) {
        throw new Error('Google client ID mismatch');
    }
    if (!payload.email_verified) throw new Error('Google email is not verified');
    return payload;
}

// POST /api/auth/register
router.post('/register', async (req, res) => {
    try {
        const name = String(req.body.name || '').trim();
        const email = String(req.body.email || '').trim().toLowerCase();
        const password = String(req.body.password || '');
        const { college, course, city, phone } = req.body;
        if (!name || !email || !password) {
            return res.status(400).json({ message: 'Name, email and password are required' });
        }
        if (password.length < 6) {
            return res.status(400).json({ message: 'Password must be at least 6 characters' });
        }
        const exists = await User.findOne({ email });
        if (exists) return res.status(409).json({ message: 'Email already registered' });

        const user = await User.create({ name, email, password, college, course, city, phone });
        user.passwordSet = true;
        user.authProvider = 'password';
        await user.save();
        return issueSession(user, res, 201);
    } catch (err) {
        if (err.code === 11000) {
            return res.status(409).json({ message: 'Email already registered' });
        }
        res.status(500).json({ message: 'Registration failed', error: err.message });
    }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
    try {
        const email = String(req.body.email || '').trim().toLowerCase();
        const password = String(req.body.password || '');
        if (!email || !password) return res.status(400).json({ message: 'Email and password required' });

        const user = await User.findOne({ email }).select('+password');
        if (!user || !(await user.matchPassword(password))) {
            return res.status(401).json({ message: 'Invalid email or password' });
        }
        if (user.status === 'suspended') return res.status(403).json({ message: 'Account suspended' });

        return issueSession(user, res);
    } catch (err) {
        res.status(500).json({ message: 'Login failed', error: err.message });
    }
});

// Email OTP password reset. The code is hashed in MongoDB and is never sent
// back to the browser. Request responses stay generic to protect account privacy.
router.post('/password-reset/request', async (req, res) => {
    try {
        const email = String(req.body.email || '').trim().toLowerCase();
        if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ message: 'Enter a valid email address.' });
        const user = await User.findOne({ email }).select('+passwordResetOtpHash +passwordResetExpiresAt +passwordResetRequestedAt +passwordResetAttempts');
        const response = { message: 'If an account exists for this email, a reset code has been sent.' };
        if (!user || user.status === 'suspended') return res.json(response);
        if (user.passwordResetRequestedAt && Date.now() - new Date(user.passwordResetRequestedAt).getTime() < 60 * 1000) return res.json(response);

        const otp = String(crypto.randomInt(100000, 1000000));
        user.passwordResetOtpHash = resetOtpHash(email, otp);
        user.passwordResetExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
        user.passwordResetRequestedAt = new Date();
        user.passwordResetAttempts = 0;
        await user.save();
        try {
            await sendPasswordResetOtp({ email: user.email, otp });
        } catch (error) {
            user.passwordResetOtpHash = '';
            user.passwordResetExpiresAt = null;
            user.passwordResetRequestedAt = null;
            await user.save();
            throw error;
        }
        return res.json(response);
    } catch (err) {
        res.status(err.status || 500).json({ message: err.message || 'Could not send the reset code.' });
    }
});

router.post('/password-reset/confirm', async (req, res) => {
    try {
        const email = String(req.body.email || '').trim().toLowerCase();
        const otp = String(req.body.otp || '').trim();
        const password = String(req.body.password || '');
        if (!/^\S+@\S+\.\S+$/.test(email) || !/^\d{6}$/.test(otp)) return res.status(400).json({ message: 'Enter your email and the 6-digit code.' });
        if (password.length < 6) return res.status(400).json({ message: 'Password must be at least 6 characters.' });
        const user = await User.findOne({ email }).select('+password +passwordResetOtpHash +passwordResetExpiresAt +passwordResetAttempts');
        if (!user || !user.passwordResetOtpHash || !user.passwordResetExpiresAt || user.passwordResetExpiresAt.getTime() < Date.now()) {
            return res.status(400).json({ message: 'This code is invalid or has expired. Request a new one.' });
        }
        if (user.passwordResetAttempts >= 5) return res.status(429).json({ message: 'Too many attempts. Request a new code.' });
        if (user.passwordResetOtpHash !== resetOtpHash(email, otp)) {
            user.passwordResetAttempts += 1;
            await user.save();
            return res.status(400).json({ message: 'This code is invalid or has expired. Request a new one.' });
        }
        user.password = password;
        user.passwordSet = true;
        user.passwordResetOtpHash = '';
        user.passwordResetExpiresAt = null;
        user.passwordResetRequestedAt = null;
        user.passwordResetAttempts = 0;
        await user.save();
        return res.json({ message: 'Password reset successfully. You can now sign in.' });
    } catch (err) {
        res.status(err.status || 500).json({ message: err.message || 'Could not reset your password.' });
    }
});

// POST /api/auth/google
router.post('/google', async (req, res) => {
    try {
        const { idToken } = req.body;
        if (!idToken) return res.status(400).json({ message: 'Google ID token is required' });

        const googleUser = await verifyGoogleToken(idToken);
        const email = googleUser.email.toLowerCase();
        let user = await User.findOne({ email });
        let isNewGoogleUser = false;
        if (!user) {
            isNewGoogleUser = true;
            user = await User.create({
                name: googleUser.name || email.split('@')[0],
                email,
                password: `google:${googleUser.sub}:${process.env.JWT_SECRET}`,
                photo: googleUser.picture || '',
                authProvider: 'google',
                passwordSet: false,
                verified: true
            });
        } else {
            let changed = false;
            if (!user.verified && googleUser.email_verified) {
                user.verified = true;
                changed = true;
            }
            if (!user.photo && googleUser.picture) {
                user.photo = googleUser.picture;
                changed = true;
            }
            if (!user.authProvider) {
                user.authProvider = 'password';
                changed = true;
            }
            if (user.passwordSet === undefined) {
                user.passwordSet = true;
                changed = true;
            }
            if (changed) await user.save();
        }
        if (user.status === 'suspended') return res.status(403).json({ message: 'Account suspended' });
        return issueSession(user, res, 200, {
            isNewUser: isNewGoogleUser,
            needsPasswordSetup: user.passwordSet === false
        });
    } catch (err) {
        res.status(401).json({ message: 'Google login failed', error: err.message });
    }
});


// GET /api/auth/me
router.get('/me', protect, async (req, res) => {
    res.json({ user: sendUser(req.user) });
});

// POST /api/auth/me/delivery-location — reverse-geocode a device location for address review.
router.post('/me/delivery-location', protect, async (req, res) => {
    const rawLatitude = req.body?.latitude;
    const rawLongitude = req.body?.longitude;
    const latitude = rawLatitude === null || rawLatitude === undefined || String(rawLatitude).trim() === '' ? NaN : Number(rawLatitude);
    const longitude = rawLongitude === null || rawLongitude === undefined || String(rawLongitude).trim() === '' ? NaN : Number(rawLongitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        return res.status(400).json({ message: 'Your current location is invalid. Please try again.' });
    }
    try {
        const deliveryAddress = await reverseGeocodeLocation(latitude, longitude);
        res.json({ deliveryAddress });
    } catch (err) {
        // A device GPS coordinate is still useful for the delivery map if the address lookup service is busy.
        res.json({
            deliveryAddress: { buildingName: '', line1: '', line2: '', landmark: '', city: '', state: '', pinCode: '', latitude, longitude, geocodedAt: new Date() },
            addressLookupUnavailable: true
        });
    }
});

// GET /api/auth/me/location-search?q=building, area or PIN — address suggestions for map selection.
router.get('/me/location-search', protect, async (req, res) => {
    try {
        const results = await searchLocations(req.query.q);
        res.json({ results });
    } catch (err) {
        res.status(err.status || 503).json({ message: err.message || 'Location search is unavailable. Please try again.' });
    }
});

// POST /api/auth/refresh ? rotates a still-valid session without asking staff to sign in again.
router.post('/refresh', protect, async (req, res) => {
    return issueSession(req.user, res);
});

// GET /api/auth/users/:id - public student profile
router.get('/users/:id', protect, async (req, res) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user || user.status !== 'active') return res.status(404).json({ message: 'User not found' });
        res.json({ user: sendPublicUser(user, req.user._id) });
    } catch (err) {
        res.status(404).json({ message: 'User not found' });
    }
});

// POST /api/auth/users/:id/rating - rate a public profile once per logged-in user
router.post('/users/:id/rating', protect, async (req, res) => {
    try {
        const value = Number(req.body.value);
        if (!Number.isInteger(value) || value < 1 || value > 5) {
            return res.status(400).json({ message: 'Rating must be between 1 and 5' });
        }
        const user = await User.findById(req.params.id);
        if (!user || user.status !== 'active') return res.status(404).json({ message: 'User not found' });
        if (String(user._id) === String(req.user._id)) {
            return res.status(400).json({ message: 'You cannot rate your own profile' });
        }
        const existing = (user.trustRatings || []).find((rating) => String(rating.user) === String(req.user._id));
        if (existing) {
            existing.value = value;
            existing.updatedAt = new Date();
        } else {
            user.trustRatings.push({ user: req.user._id, value });
        }
        await user.save();
        res.json({ user: sendPublicUser(user, req.user._id) });
    } catch (err) {
        res.status(500).json({ message: 'Could not save rating', error: err.message });
    }
});

// PUT /api/auth/me — update own profile fields, including profile photo.
router.put('/me', protect, async (req, res) => {
    try {
        const editable = ['name', 'college', 'course', 'city', 'phone', 'photo'];
        const updates = {};
        editable.forEach((field) => {
            if (req.body[field] !== undefined) updates[field] = String(req.body[field] || '').trim();
        });
        if (updates.photo && updates.photo.length > 1500000) {
            return res.status(400).json({ message: 'Profile photo is too large' });
        }
        if (req.body.deliveryAddress !== undefined) {
            const deliveryAddress = normalizeDeliveryAddress(req.body.deliveryAddress);
            updates.deliveryAddress = deliveryAddress;
            if (!updates.city) updates.city = deliveryAddress.city;
        }
        const user = await User.findByIdAndUpdate(req.user._id, updates, { new: true, runValidators: true });
        if (updates.deliveryAddress) await Notification.updateMany({ recipient: req.user._id, type: 'account', status: 'address-required', readAt: null }, { $set: { readAt: new Date() } });
        res.json({ user: sendUser(user) });
    } catch (err) {
        res.status(500).json({ message: 'Profile update failed', error: err.message });
    }
});

// PUT /api/auth/me/preferences — used to personalise book suggestions.
router.put('/me/preferences', protect, async (req, res) => {
    try {
        const education = normalizeEducationProfile(req.body.education);
        const interests = normalizeInterests(req.body.interests);
        const deliveryAddress = normalizeDeliveryAddress(req.body.deliveryAddress);
        const user = await User.findByIdAndUpdate(req.user._id, {
            $set: { education, interests, deliveryAddress, city: deliveryAddress.city, onboardingCompleted: true }
        }, { new: true, runValidators: true });
        await Notification.updateMany({ recipient: req.user._id, type: 'account', status: 'address-required', readAt: null }, { $set: { readAt: new Date() } });
        res.json({ user: sendUser(user) });
    } catch (err) {
        res.status(400).json({ message: err.message || 'Could not save your preferences' });
    }
});

// PUT /api/auth/password
router.put('/password', protect, async (req, res) => {
    try {
        const currentPassword = String(req.body.currentPassword || '');
        const newPassword = String(req.body.newPassword || '');
        if (!currentPassword || !newPassword) {
            return res.status(400).json({ message: 'Current password and new password are required' });
        }
        if (newPassword.length < 6) {
            return res.status(400).json({ message: 'New password must be at least 6 characters' });
        }
        if (currentPassword === newPassword) {
            return res.status(400).json({ message: 'New password must be different from current password' });
        }

        const user = await User.findById(req.user._id).select('+password');
        if (!user || !(await user.matchPassword(currentPassword))) {
            return res.status(401).json({ message: 'Current password is incorrect' });
        }

        user.password = newPassword;
        await user.save();
        return res.json({ message: 'Password updated successfully' });
    } catch (err) {
        return res.status(500).json({ message: 'Password update failed', error: err.message });
    }
});

// PUT /api/auth/password/setup - Google/phone users can add their first password
router.put('/password/setup', protect, async (req, res) => {
    try {
        const newPassword = String(req.body.newPassword || '');
        if (newPassword.length < 6) {
            return res.status(400).json({ message: 'Password must be at least 6 characters' });
        }

        const user = await User.findById(req.user._id).select('+password');
        if (!user) return res.status(404).json({ message: 'User not found' });
        if (user.passwordSet !== false) {
            return res.status(400).json({ message: 'Password is already set. Use change password instead.' });
        }

        user.password = newPassword;
        user.passwordSet = true;
        if (!user.authProvider || user.authProvider === 'phone') user.authProvider = 'password';
        await user.save();
        return res.json({ message: 'Password set successfully', user: sendUser(user) });
    } catch (err) {
        return res.status(500).json({ message: 'Password setup failed', error: err.message });
    }
});

// DELETE /api/auth/me
router.delete('/me', protect, async (req, res) => {
    try {
        const password = String(req.body.password || '');
        if (!password) {
            return res.status(400).json({ message: 'Password is required to delete your account' });
        }

        const user = await User.findById(req.user._id).select('+password');
        if (!user || !(await user.matchPassword(password))) {
            return res.status(401).json({ message: 'Password is incorrect' });
        }

        await Product.deleteMany({ seller: user._id });
        await user.deleteOne();
        return res.json({ message: 'Account deleted successfully' });
    } catch (err) {
        return res.status(500).json({ message: 'Account deletion failed', error: err.message });
    }
});

module.exports = router;
