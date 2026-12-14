const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const educationSchema = new mongoose.Schema({
    level: { type: String, default: '' },
    className: { type: String, default: '' },
    stream: { type: String, default: '' },
    streamOther: { type: String, default: '' },
    course: { type: String, default: '' },
    courseOther: { type: String, default: '' },
    year: { type: String, default: '' }
}, { _id: false });

const deliveryAddressSchema = new mongoose.Schema({
    buildingName: { type: String, default: '', trim: true, maxlength: 160 },
    line1: { type: String, default: '', trim: true, maxlength: 180 },
    line2: { type: String, default: '', trim: true, maxlength: 180 },
    landmark: { type: String, default: '', trim: true, maxlength: 120 },
    city: { type: String, default: '', trim: true, maxlength: 100 },
    district: { type: String, default: '', trim: true, maxlength: 100 },
    state: { type: String, default: '', trim: true, maxlength: 100 },
    country: { type: String, default: 'India', trim: true, maxlength: 80 },
    pinCode: { type: String, default: '', trim: true, match: /^$|^\d{6}$/ },
    pinCodeSource: { type: String, enum: ['', 'gps_suggestion', 'geocoding_suggestion', 'manual_entry', 'verified_manual'], default: '' },
    pinCodeVerified: { type: Boolean, default: false },
    pinCodeVerifiedAt: { type: Date, default: null },
    latitude: { type: Number, default: null },
    longitude: { type: Number, default: null },
    geocodedAt: { type: Date, default: null }
}, { _id: false });

const userSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        email: { type: String, required: true, unique: true, lowercase: true, trim: true },
        password: { type: String, required: true, minlength: 6, select: false },
        passwordResetOtpHash: { type: String, default: '', select: false },
        passwordResetExpiresAt: { type: Date, default: null, select: false },
        passwordResetRequestedAt: { type: Date, default: null, select: false },
        passwordResetAttempts: { type: Number, default: 0, select: false },
        college: { type: String, default: '' },
        course: { type: String, default: '' },
        city: { type: String, default: '' },
        phone: { type: String, default: '' },
        photo: { type: String, default: '' },
        education: { type: educationSchema, default: () => ({}) },
        interests: [{ type: String, trim: true, maxlength: 100 }],
        deliveryAddress: { type: deliveryAddressSchema, default: () => ({}) },
        addressReminderSentAt: { type: Date, default: null },
        onboardingCompleted: { type: Boolean, default: false },
        authProvider: { type: String, enum: ['password', 'google', 'phone'], default: 'password' },
        passwordSet: { type: Boolean, default: true },
        trustRatings: [
            {
                user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
                value: { type: Number, min: 1, max: 5, required: true },
                createdAt: { type: Date, default: Date.now },
                updatedAt: { type: Date, default: Date.now }
            }
        ],
        role: { type: String, enum: ['user', 'employee', 'admin'], default: 'user' },
        verified: { type: Boolean, default: false },
        status: { type: String, enum: ['active', 'suspended'], default: 'active' }
    },
    { timestamps: true }
);

userSchema.pre('save', async function (next) {
    if (!this.isModified('password')) return next();
    this.password = await bcrypt.hash(this.password, 10);
    next();
});

userSchema.methods.matchPassword = function (enteredPassword) {
    return bcrypt.compare(enteredPassword, this.password);
};

module.exports = mongoose.model('User', userSchema);
