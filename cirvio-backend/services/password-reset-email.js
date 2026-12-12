const nodemailer = require('nodemailer');
const https = require('https');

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

function resetEmailContent(otp) {
    return {
        subject: 'Your CIRVIO password reset code',
        text: `Your CIRVIO password reset code is ${otp}. It expires in 10 minutes. Do not share this code with anyone.`,
        html: `<div style="font-family:Arial,sans-serif;color:#263126;line-height:1.55"><h2 style="margin:0 0 12px">Reset your CIRVIO password</h2><p>Use this one-time code:</p><p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:16px 0">${otp}</p><p>This code expires in 10 minutes. Do not share it with anyone.</p></div>`
    };
}

function sendBrevoEmail({ apiKey, from, email, otp }) {
    const content = resetEmailContent(otp);
    const payload = JSON.stringify({
        sender: { name: 'CIRVIO', email: from },
        to: [{ email }],
        subject: content.subject,
        textContent: content.text,
        htmlContent: content.html
    });
    return new Promise((resolve, reject) => {
        const request = https.request({
            hostname: 'api.brevo.com',
            path: '/v3/smtp/email',
            method: 'POST',
            headers: {
                'api-key': apiKey,
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(payload)
            },
            timeout: 12000
        }, response => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', chunk => { body += chunk; });
            response.on('end', () => {
                if (response.statusCode >= 200 && response.statusCode < 300) return resolve();
                let message = `Brevo returned HTTP ${response.statusCode || 500}`;
                try { message = JSON.parse(body).message || message; } catch (error) { /* Keep safe fallback. */ }
                reject(Object.assign(new Error(message), { code: `BREVO_${response.statusCode || 500}` }));
            });
        });
        request.on('timeout', () => request.destroy(Object.assign(new Error('Brevo request timed out'), { code: 'BREVO_TIMEOUT' })));
        request.on('error', reject);
        request.end(payload);
    });
}

async function sendPasswordResetOtp({ email, otp }) {
    const brevoApiKey = environmentValue('BREVO_API_KEY');
    if (brevoApiKey) {
        const from = environmentValue('SMTP_FROM', 'MAIL_FROM');
        if (!from) throw Object.assign(new Error('A verified sender email is required for Brevo.'), { status: 503, code: 'EMAIL_NOT_CONFIGURED' });
        try {
            await sendBrevoEmail({ apiKey: brevoApiKey, from, email, otp });
            return;
        } catch (error) {
            console.error('Brevo password-reset email could not be delivered:', error.code || error.message);
            const providerReason = String(error.message || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 180);
            throw Object.assign(new Error(`Could not deliver the reset code. ${providerReason || 'Check the Brevo sender and API key.'}`), {
                status: 502,
                code: 'BREVO_DELIVERY_FAILED'
            });
        }
    }

    const configuration = mailConfiguration();
    const transport = nodemailer.createTransport(configuration);
    const from = environmentValue('SMTP_FROM', 'MAIL_FROM') || configuration.auth.user;
    const content = resetEmailContent(otp);
    try {
        await transport.sendMail({
            from: `CIRVIO <${from}>`,
            to: email,
            subject: content.subject,
            text: content.text,
            html: content.html
        });
    } catch (error) {
        console.error('Password-reset email could not be delivered:', error.code || error.responseCode || error.message);
        throw Object.assign(new Error('Could not deliver the reset code. Check the email service settings and try again.'), {
            status: 502,
            code: 'EMAIL_DELIVERY_FAILED'
        });
    }
}

module.exports = { sendPasswordResetOtp, mailConfiguration, sendBrevoEmail };
