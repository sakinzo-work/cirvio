const nodemailer = require('nodemailer');

function environmentValue(...keys) {
    for (const key of keys) {
        const value = String(process.env[key] || '').trim();
        if (value) return value;
    }
    return '';
}

function mailConfiguration() {
    const user = environmentValue('SMTP_USER', 'GMAIL_USER');
    const pass = environmentValue('SMTP_PASS', 'GMAIL_APP_PASSWORD');
    const usingGmailPreset = !environmentValue('SMTP_HOST') && Boolean(process.env.GMAIL_USER || process.env.GMAIL_APP_PASSWORD);
    const host = environmentValue('SMTP_HOST') || (usingGmailPreset ? 'smtp.gmail.com' : '');
    const port = Number(environmentValue('SMTP_PORT') || (usingGmailPreset ? 465 : 587));
    if (!host || !user || !pass || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw Object.assign(new Error('Password-reset email is not configured. Add SMTP credentials in the server environment.'), {
            status: 503,
            code: 'EMAIL_NOT_CONFIGURED'
        });
    }
    return {
        host,
        port,
        secure: String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || port === 465,
        auth: { user, pass },
        // A provider/network failure must not leave the mobile reset dialog
        // spinning until the frontend's general 45-second request timeout.
        connectionTimeout: 12000,
        greetingTimeout: 12000,
        socketTimeout: 15000
    };
}

async function sendPasswordResetOtp({ email, otp }) {
    const configuration = mailConfiguration();
    const transport = nodemailer.createTransport(configuration);
    const from = environmentValue('SMTP_FROM', 'MAIL_FROM') || configuration.auth.user;
    try {
        await transport.sendMail({
            from: `CIRVIO <${from}>`,
            to: email,
            subject: 'Your CIRVIO password reset code',
            text: `Your CIRVIO password reset code is ${otp}. It expires in 10 minutes. Do not share this code with anyone.`,
            html: `<div style="font-family:Arial,sans-serif;color:#263126;line-height:1.55"><h2 style="margin:0 0 12px">Reset your CIRVIO password</h2><p>Use this one-time code:</p><p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:16px 0">${otp}</p><p>This code expires in 10 minutes. Do not share it with anyone.</p></div>`
        });
    } catch (error) {
        console.error('Password-reset email could not be delivered:', error.code || error.responseCode || error.message);
        throw Object.assign(new Error('Could not deliver the reset code. Check the email service settings and try again.'), {
            status: 502,
            code: 'EMAIL_DELIVERY_FAILED'
        });
    }
}

module.exports = { sendPasswordResetOtp, mailConfiguration };
