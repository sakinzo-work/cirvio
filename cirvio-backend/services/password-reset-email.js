const nodemailer = require('nodemailer');

function mailConfiguration() {
    const host = String(process.env.SMTP_HOST || '').trim();
    const user = String(process.env.SMTP_USER || '').trim();
    const pass = String(process.env.SMTP_PASS || '').trim();
    if (!host || !user || !pass) throw Object.assign(new Error('Email service is not configured yet.'), { status: 503 });
    const port = Number(process.env.SMTP_PORT || 587);
    return {
        host,
        port,
        secure: process.env.SMTP_SECURE === 'true' || port === 465,
        auth: { user, pass }
    };
}

async function sendPasswordResetOtp({ email, otp }) {
    const transport = nodemailer.createTransport(mailConfiguration());
    const from = String(process.env.SMTP_FROM || process.env.SMTP_USER || '').trim();
    await transport.sendMail({
        from: `CIRVIO <${from}>`,
        to: email,
        subject: 'Your CIRVIO password reset code',
        text: `Your CIRVIO password reset code is ${otp}. It expires in 10 minutes. Do not share this code with anyone.`,
        html: `<div style="font-family:Arial,sans-serif;color:#263126;line-height:1.55"><h2 style="margin:0 0 12px">Reset your CIRVIO password</h2><p>Use this one-time code:</p><p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:16px 0">${otp}</p><p>This code expires in 10 minutes. Do not share it with anyone.</p></div>`
    });
}

module.exports = { sendPasswordResetOtp };
