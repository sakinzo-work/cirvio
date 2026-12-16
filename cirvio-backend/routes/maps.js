const express = require('express');
const { protect } = require('../middleware/auth');

const router = express.Router();

// Browser keys are deliberately returned to the client: Google Maps browser
// keys are public by design and must be restricted by HTTP referrer in Google
// Cloud. Server keys never leave this process.
router.get('/config', protect, (req, res) => {
    const browserKey = String(process.env.GOOGLE_MAPS_BROWSER_KEY || '').trim();
    if (!browserKey) {
        return res.status(503).json({
            message: 'Google Maps is not configured. Add GOOGLE_MAPS_BROWSER_KEY on the server and redeploy.'
        });
    }
    res.json({
        provider: 'google',
        browserKey,
        mapId: String(process.env.GOOGLE_MAPS_MAP_ID || '').trim(),
        region: 'IN',
        language: 'en'
    });
});

module.exports = router;
