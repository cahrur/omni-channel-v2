const express = require('express');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');
const bodyParser = require('body-parser');
const cors = require('cors');

const app = express();
const port = 3001; // Runs on port 3001 to avoid conflict with React (1420/5173)

app.use(cors());
app.use(bodyParser.json());

let sock;

async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');

    sock = makeWASocket({
        auth: state,
        printQRInTerminal: true,
        logger: pino({ level: 'silent' })
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            const shouldReconnect = (lastDisconnect.error)?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('connection closed due to ', lastDisconnect.error, ', reconnecting ', shouldReconnect);
            if (shouldReconnect) {
                connectToWhatsApp();
            }
        } else if (connection === 'open') {
            console.log('opened connection');
        }
    });
}

// Endpoint to send a message (OTP)
app.post('/send-otp', async (req, res) => {
    const { phone, code } = req.body;
    
    if (!sock) {
        return res.status(503).json({ error: 'WhatsApp client not connected' });
    }

    try {
        // Format phone number to JID (assuming generic format, adjust for country code if needed)
        // Remove '+' and spaces, append '@s.whatsapp.net'
        const jid = phone.replace(/[^0-9]/g, '') + '@s.whatsapp.net';
        
        await sock.sendMessage(jid, { text: `Your Omni Channel login code is: ${code}` });
        res.json({ success: true, message: 'OTP sent' });
    } catch (error) {
        console.error('Failed to send OTP:', error);
        res.status(500).json({ error: 'Failed to send OTP' });
    }
});

// Endpoint to check status
app.get('/status', (req, res) => {
    res.json({ 
        connected: !!sock?.user,
        user: sock?.user 
    });
});

app.listen(port, () => {
    console.log(`Sidecar server running on http://localhost:${port}`);
    connectToWhatsApp();
});
