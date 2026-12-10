const express = require('express');
const { Server } = require('socket.io');
const http = require('http');
const mysql = require('mysql2/promise');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const metaAdapter = require('./meta_adapter');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
const sessionMiddleware = session({ secret: 'rahasia-cs-super-aman', resave: false, saveUninitialized: false });
app.use(sessionMiddleware);

// === REVISI: MENGGUNAKAN ENVIRONMENT VARIABLES UNTUK DOCKER STACK ===
const WAHA_URL = process.env.WAHA_URL || 'http://cs-wahax:3000';
const API_KEY = process.env.WAHA_API_KEY || 'indodev98765cyberkr3as1_98009'; 
const WEBHOOK_URL = process.env.WEBHOOK_URL || 'http://cs-nodejsx:4000/webhook';
const APP_PORT = process.env.PORT || 4000;

let isAIEnabled = false;
const userMessageTracker = {}; 

const uploadDir = path.join(__dirname, 'public/uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname);
        cb(null, `sent_${Date.now()}${ext}`);
    }
});
const upload = multer({ storage: storage });

// Menggunakan host database dinamis
const pool = mysql.createPool({ 
    host: process.env.DB_HOST || 'dbx', 
    user: process.env.DB_USER || 'dbadmin', 
    password: process.env.DB_PASS || 'Azzahra*7780!', 
    database: process.env.DB_NAME || 'cs-wa', 
    waitForConnections: true, 
    connectionLimit: 10 ,
    // ---> TAMBAHKAN 2 BARIS INI UNTUK MENJAGA KONEKSI <---
    enableKeepAlive: true,
    keepAliveInitialDelay: 0
});

async function initDB() {
    try {
        await pool.query(`CREATE TABLE IF NOT EXISTS users (id INT AUTO_INCREMENT PRIMARY KEY, username VARCHAR(50) UNIQUE, password VARCHAR(255), role VARCHAR(20) DEFAULT 'user')`);
        try { await pool.query(`ALTER TABLE users ADD COLUMN role VARCHAR(20) DEFAULT 'user'`); } catch(e) {}
        try { await pool.query(`ALTER TABLE users ADD COLUMN allowed_session VARCHAR(50) DEFAULT 'ALL'`); } catch(e) {}
        
        await pool.query(`CREATE TABLE IF NOT EXISTS messages (id INT AUTO_INCREMENT PRIMARY KEY, chat_id VARCHAR(100), push_name VARCHAR(100), agent_name VARCHAR(50), is_from_me BOOLEAN, text TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
        try { await pool.query(`ALTER TABLE messages ADD COLUMN session_name VARCHAR(50) DEFAULT 'transkom'`); } catch(e) {}
        try { await pool.query(`ALTER TABLE messages ADD COLUMN waha_id VARCHAR(255) NULL`); } catch(e) {}
        try { await pool.query(`ALTER TABLE messages ADD COLUMN ack_status INT DEFAULT 0`); } catch(e) {} 
        try { await pool.query(`ALTER TABLE messages ADD COLUMN channel VARCHAR(20) DEFAULT 'whatsapp'`); } catch(e) {}

        await pool.query(`CREATE TABLE IF NOT EXISTS assignments (chat_id VARCHAR(100) PRIMARY KEY, agent_name VARCHAR(50))`);
        try { await pool.query(`ALTER TABLE assignments ADD COLUMN session_name VARCHAR(50) DEFAULT 'transkom'`); } catch(e) {}
        try { await pool.query(`ALTER TABLE assignments ADD COLUMN channel VARCHAR(20) DEFAULT 'whatsapp'`); } catch(e) {}

        await pool.query(`INSERT IGNORE INTO users (username, password, role, allowed_session) VALUES ('admin', 'admin123', 'administrator', 'ALL')`);
        
        try { await pool.query(`ALTER TABLE users ADD COLUMN last_login TIMESTAMP NULL`); } catch(e) {}
        try { await pool.query(`ALTER TABLE users ADD COLUMN last_active TIMESTAMP NULL`); } catch(e) {}

        await pool.query(`CREATE TABLE IF NOT EXISTS blocked_numbers (chat_id VARCHAR(100) PRIMARY KEY, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
        await pool.query(`CREATE TABLE IF NOT EXISTS contacts (chat_id VARCHAR(100) PRIMARY KEY, name VARCHAR(255))`);
        try { await pool.query(`ALTER TABLE contacts ADD COLUMN channel VARCHAR(20) DEFAULT 'whatsapp'`); } catch(e) {}
        await pool.query(`CREATE TABLE IF NOT EXISTS whatsapp_sessions (id INT AUTO_INCREMENT PRIMARY KEY, session_name VARCHAR(50) UNIQUE, wa_number VARCHAR(20))`);
        //await pool.query(`INSERT IGNORE INTO whatsapp_sessions (session_name, wa_number) VALUES ('myphone', '628123456789')`);
        try { await pool.query(`ALTER TABLE whatsapp_sessions ADD COLUMN created_by VARCHAR(50) DEFAULT 'admin'`); } catch(e) {}

        await pool.query(`CREATE TABLE IF NOT EXISTS system_settings (id INT PRIMARY KEY DEFAULT 1, ai_mode VARCHAR(20) DEFAULT 'none', ai_provider VARCHAR(50), ai_api_key VARCHAR(255), ai_url VARCHAR(255), ai_model VARCHAR(100))`);
        await pool.query(`CREATE TABLE IF NOT EXISTS chat_metadata (chat_id VARCHAR(100) PRIMARY KEY, label VARCHAR(50) DEFAULT 'none', note TEXT)`);
        try { await pool.query(`ALTER TABLE system_settings ADD COLUMN ai_system_prompt TEXT`); } catch(e) {}
        try { await pool.query(`ALTER TABLE system_settings ADD COLUMN knowledge_base TEXT`); } catch(e) {}
        await pool.query(`CREATE TABLE IF NOT EXISTS quick_replies (id INT AUTO_INCREMENT PRIMARY KEY, shortcut VARCHAR(50), content TEXT)`);

        // Tabel Sales Orders
        await pool.query(`CREATE TABLE IF NOT EXISTS sales_orders (
            id INT AUTO_INCREMENT PRIMARY KEY, 
            chat_id VARCHAR(50), 
            customer_name VARCHAR(100), 
            email VARCHAR(100), 
            document_url TEXT, 
            status VARCHAR(50) DEFAULT 'Menunggu Estimasi', 
            notes TEXT, 
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);
        try { await pool.query(`ALTER TABLE sales_orders ADD COLUMN agent_name VARCHAR(50) DEFAULT '-'`); } catch(e) {}
        try { await pool.query(`ALTER TABLE sales_orders ADD COLUMN channel VARCHAR(20) DEFAULT 'whatsapp'`); } catch(e) {}

        // ==============================================================
        // TABEL CACHE RESOLUSI LID KE NOMOR ASLI (Sesuai Best Practice)
        // ==============================================================
        await pool.query(`CREATE TABLE IF NOT EXISTS lid_mapping (
            jid_lid VARCHAR(100) PRIMARY KEY, 
            jid_phone VARCHAR(50) NOT NULL, 
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);

        // ==============================================================
        // TABEL SALURAN META (INSTAGRAM DM & FACEBOOK CHAT OMNICHANNEL)
        // ==============================================================
        await pool.query(`CREATE TABLE IF NOT EXISTS meta_channels (
            id INT AUTO_INCREMENT PRIMARY KEY,
            page_id VARCHAR(100) UNIQUE NOT NULL,
            page_name VARCHAR(100),
            page_access_token TEXT NOT NULL,
            ig_user_id VARCHAR(100) NULL,
            verify_token VARCHAR(100) NOT NULL,
            app_secret VARCHAR(255) NULL,
            is_active BOOLEAN DEFAULT TRUE,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);

        await pool.query(`INSERT IGNORE INTO system_settings (id, ai_mode) VALUES (1, 'none')`);

        console.log("✅ Database Siap! (Menjalankan v28 - Omnichannel WA + IG + FB)");
    } catch (err) { console.error("Gagal konek DB:", err.message); }
}
initDB();

function cekLogin(req, res, next) { if (req.session && req.session.user) next(); else res.redirect('/login.html'); }
function cekAdmin(req, res, next) { if (req.session && req.session.role === 'administrator') next(); else res.status(403).send('Akses Ditolak!'); }
function cekSupervisorOrAdmin(req, res, next) { 
    if (req.session && (req.session.role === 'administrator' || req.session.role === 'supervisor')) next(); 
    else res.status(403).send('Akses Ditolak: Butuh akses Supervisor!'); 
}

app.use(express.static('public', { index: false }));

app.get('/login.html', (req, res) => res.sendFile(path.join(__dirname, 'public/login.html')));
app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;
    const [users] = await pool.query('SELECT * FROM users WHERE username = ? AND password = ?', [username, password]);
    if (users.length > 0) { 
        req.session.user = users[0].username; 
        req.session.role = users[0].role || 'user'; 
        req.session.allowed_session = users[0].allowed_session || 'ALL'; 
        await pool.query('UPDATE users SET last_login = NOW(), last_active = NOW() WHERE username = ?', [username]);
        res.redirect('/portal'); 
      } else { res.send("<script>alert('User/Pass Salah!'); window.location.href='/login.html';</script>"); }
});

app.get('/portal', cekLogin, (req, res) => res.sendFile(path.join(__dirname, 'public/portal.html')));
app.get('/docs', cekLogin, (req, res) => res.sendFile(path.join(__dirname, 'public/docs.html')));
app.get('/', cekLogin, (req, res) => res.sendFile(path.join(__dirname, 'public/index.html')));
app.get('/history', cekLogin, (req, res) => res.sendFile(path.join(__dirname, 'public/history.html')));
app.get('/users', cekLogin, cekSupervisorOrAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public/users.html'))); 

app.get('/api/logout', (req, res) => { req.session.destroy(); res.redirect('/login.html'); });
app.get('/api/me', cekLogin, async (req, res) => {
    const [settings] = await pool.query('SELECT ai_mode FROM system_settings WHERE id = 1');
    const aiMode = settings.length > 0 ? settings[0].ai_mode : 'none';
    res.json({ username: req.session.user, role: req.session.role, allowed_session: req.session.allowed_session, ai_mode: aiMode });
});

app.get('/api/users', cekLogin, cekAdmin, async (req, res) => { const [rows] = await pool.query('SELECT id, username, role, allowed_session FROM users ORDER BY id ASC'); res.json(rows); });
app.post('/api/users', cekLogin, cekAdmin, async (req, res) => {
    try { 
        await pool.query('INSERT INTO users (username, password, role, allowed_session) VALUES (?, ?, ?, ?)', [req.body.username, req.body.password, req.body.role, req.body.allowed_session || 'ALL']); 
        res.json({ success: true }); 
    } catch(e) { res.json({ success: false, error: "Username sudah ada" }); }
});
app.post('/api/users/change-password', cekLogin, cekAdmin, async (req, res) => {
    try { await pool.query('UPDATE users SET password = ? WHERE id = ?', [req.body.newPassword, req.body.id]); res.json({ success: true }); } catch(e) { res.json({ success: false, error: e.message }); }
});
app.delete('/api/users/:id', cekLogin, cekAdmin, async (req, res) => {
    if (req.params.id == 1) return res.json({ success: false, error: "Admin utama tidak boleh dihapus!" });
    await pool.query('DELETE FROM users WHERE id = ?', [req.params.id]); res.json({ success: true });
});

// === API SESI WA ===
app.get('/api/sessions', cekLogin, cekSupervisorOrAdmin, async (req, res) => { 
    if (req.session.role === 'administrator') {
        const [rows] = await pool.query('SELECT * FROM whatsapp_sessions ORDER BY id ASC'); 
        res.json(rows);
    } else {
        const [rows] = await pool.query('SELECT * FROM whatsapp_sessions WHERE created_by = ? ORDER BY id ASC', [req.session.user]); 
        res.json(rows);
    }
});

app.post('/api/sessions/generate-qr', cekLogin, cekSupervisorOrAdmin, async (req, res) => {
    const { session_name } = req.body;
    if (!session_name) return res.json({ success: false, error: "Nama sesi tidak boleh kosong." });
    const MY_NODEJS_WEBHOOK_URL = WEBHOOK_URL; 
    try {
        const fetch = (await import('node-fetch')).default;
        await fetch(`${WAHA_URL}/api/sessions/start`, {
            method: 'POST', 
            headers: { 'Content-Type': 'application/json', 'X-Api-Key': API_KEY },
            body: JSON.stringify({ 
                name: session_name,
                config: { webhooks: [{ url: MY_NODEJS_WEBHOOK_URL, events: ["message", "message.ack", "session.status"] }] }
            })
        });
        await new Promise(resolve => setTimeout(resolve, 3000));
        let qrBase64 = null;
        for(let i = 0; i < 5; i++) {
            await new Promise(resolve => setTimeout(resolve, 3000));
            try {
                const qrRes = await fetch(`${WAHA_URL}/api/${session_name}/auth/qr?format=image`, { headers: { 'X-Api-Key': API_KEY } });
                if (qrRes.ok) {
                    const buffer = await qrRes.arrayBuffer();
                    qrBase64 = Buffer.from(buffer).toString('base64');
                    break;
                }
            } catch(e) {}
        }
        if (qrBase64) res.json({ success: true, qrData: `data:image/png;base64,${qrBase64}` });
        else res.json({ success: false, error: "Timeout: Mesin WA belum memunculkan QR." });
    } catch(e) { res.json({ success: false, error: e.message }); }
});

app.post('/api/sessions/check-status', cekLogin, cekSupervisorOrAdmin, async (req, res) => {
    const { session_name } = req.body;
    try {
        const fetch = (await import('node-fetch')).default;
        const statusRes = await fetch(`${WAHA_URL}/api/sessions`, { headers: { 'X-Api-Key': API_KEY, 'accept': 'application/json' } });
        if (statusRes.ok) {
            const sessions = await statusRes.json();
            const mySession = sessions.find(s => s.name === session_name);
            if (mySession && mySession.status === 'WORKING') {
                let waNumber = "Tersambung"; 
                for (let i = 0; i < 4; i++) {
                    try {
                        const meRes = await fetch(`${WAHA_URL}/api/${session_name}/me`, { headers: { 'X-Api-Key': API_KEY, 'accept': 'application/json' } });
                        if (meRes.ok) {
                            const meData = await meRes.json();
                            if (meData && meData.id) { waNumber = meData.id.split('@')[0]; break; } 
                            else if (meData && meData.number) { waNumber = meData.number; break; }
                        }
                    } catch(err) {}
                    await new Promise(resolve => setTimeout(resolve, 2000));
                }
                const [existing] = await pool.query('SELECT id FROM whatsapp_sessions WHERE session_name = ?', [session_name]);
                if (existing.length > 0) {
                    await pool.query('UPDATE whatsapp_sessions SET wa_number = ? WHERE session_name = ?', [waNumber, session_name]);
                } else {
                    await pool.query('INSERT INTO whatsapp_sessions (session_name, wa_number, created_by) VALUES (?, ?, ?)', [session_name, waNumber, req.session.user]);
                }
                return res.json({ success: true, status: 'WORKING', wa_number: waNumber });
            } else if (mySession && mySession.status === 'FAILED') {
                return res.json({ success: true, status: 'FAILED' });
            }
        }
        res.json({ success: true, status: 'WAITING' });
    } catch(e) { res.json({ success: false, error: e.message }); }
});

app.delete('/api/sessions/:id', cekLogin, cekSupervisorOrAdmin, async (req, res) => {
    try { 
        const [sessionData] = await pool.query('SELECT session_name, created_by FROM whatsapp_sessions WHERE id = ?', [req.params.id]);
        if (sessionData.length > 0) {
            if (req.session.role !== 'administrator' && sessionData[0].created_by !== req.session.user) {
                return res.json({ success: false, error: 'Akses Ditolak: Anda tidak berhak menghapus sesi divisi lain.' });
            }
            const sessionName = sessionData[0].session_name;
            const fetch = (await import('node-fetch')).default;
            await fetch(`${WAHA_URL}/api/sessions/stop`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': API_KEY },
                body: JSON.stringify({ name: sessionName, logout: true })
            });
        }
        await pool.query('DELETE FROM whatsapp_sessions WHERE id = ?', [req.params.id]); 
        res.json({ success: true }); 
    } catch(e) { res.json({ success: false, error: e.message }); }
});

// === API META CHANNELS (INSTAGRAM & FACEBOOK OMNICHANNEL) ===
app.get('/api/meta-channels', cekLogin, cekSupervisorOrAdmin, async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT id, page_id, page_name, ig_user_id, verify_token, is_active, created_at FROM meta_channels ORDER BY id ASC');
        res.json({ success: true, data: rows });
    } catch (e) { res.json({ success: false, error: e.message }); }
});

app.post('/api/meta-channels', cekLogin, cekAdmin, async (req, res) => {
    const { page_id, page_name, page_access_token, ig_user_id, verify_token, app_secret } = req.body;
    if (!page_id || !page_access_token || !verify_token) {
        return res.json({ success: false, error: "Page ID, Access Token, dan Verify Token wajib diisi." });
    }
    try {
        await pool.query(
            `INSERT INTO meta_channels (page_id, page_name, page_access_token, ig_user_id, verify_token, app_secret) 
             VALUES (?, ?, ?, ?, ?, ?) 
             ON DUPLICATE KEY UPDATE 
             page_name = VALUES(page_name), 
             page_access_token = VALUES(page_access_token), 
             ig_user_id = VALUES(ig_user_id), 
             verify_token = VALUES(verify_token),
             app_secret = VALUES(app_secret)`,
            [page_id, page_name || 'Meta Page', page_access_token, ig_user_id || null, verify_token, app_secret || null]
        );
        res.json({ success: true, message: "Koneksi Meta Page / Instagram berhasil disimpan!" });
    } catch (e) { res.json({ success: false, error: e.message }); }
});

app.delete('/api/meta-channels/:id', cekLogin, cekAdmin, async (req, res) => {
    try {
        await pool.query('DELETE FROM meta_channels WHERE id = ?', [req.params.id]);
        res.json({ success: true });
    } catch (e) { res.json({ success: false, error: e.message }); }
});

// === ROUTE: HALAMAN SALES ORDER ===
app.get('/sales', cekLogin, (req, res) => res.sendFile(path.join(__dirname, 'public/sales.html')));

app.get('/api/sales', cekLogin, async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT s.*, COALESCE(lm.jid_phone, s.chat_id) as display_number 
            FROM sales_orders s 
            LEFT JOIN lid_mapping lm ON s.chat_id = lm.jid_lid 
            ORDER BY s.created_at DESC
        `);
        res.json({ success: true, data: rows });
    } catch(e) { res.json({ success: false, error: e.message }); }
});

app.post('/api/sales', async (req, res) => {
    const { chat_id, customer_name, email, document_url, notes } = req.body;
    try {
        await pool.query(
            'INSERT INTO sales_orders (chat_id, customer_name, email, document_url, notes) VALUES (?, ?, ?, ?, ?)', 
            [chat_id, customer_name, email, document_url, notes]
        );
        const SALES_GROUP_ID = process.env.SALES_GROUP_ID || '120363208397946800@g.us';  //Kirim Notif ke Group WA Sales Agents
        if (SALES_GROUP_ID) {
            const notifText = `🚨 *PROSPEK TERJEMAHAN BARU!*\n\n*Nama:* ${customer_name}\n*No. WA:* ${chat_id.split('@')[0]}\n*Kebutuhan:* ${notes}\n\n*Dokumen:* ${document_url ? 'Terlampir di Dasbor' : 'Tidak ada'}\n\nTim, mohon segera cek "Daftar Prospek" di Portal Command Center!`;
            try {
                const fetch = (await import('node-fetch')).default;
                fetch(`${WAHA_URL}/api/sendText`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-Api-Key': API_KEY, 'accept': 'application/json' },
                    body: JSON.stringify({ chatId: SALES_GROUP_ID, text: notifText, session: 'transkom' })
                }).catch(err => console.error("[NOTIF ERROR]", err.message));
            } catch(e) {}
        }
        res.json({ success: true, message: "Sales Order berhasil dibuat & Notif dikirim!" });
    } catch(e) { res.json({ success: false, error: e.message }); }
});

app.put('/api/sales/:id', cekLogin, async (req, res) => {
    const { status } = req.body;
    const agenEksekutor = req.session.user; 
    try {
        await pool.query('UPDATE sales_orders SET status = ?, agent_name = ? WHERE id = ?', [status, agenEksekutor, req.params.id]);
        res.json({ success: true });
    } catch(e) { res.json({ success: false, error: e.message }); }
});

// --- API KONFIGURASI AI ---
app.get('/api/settings', cekLogin, cekAdmin, async (req, res) => {
    const [rows] = await pool.query('SELECT * FROM system_settings WHERE id = 1'); res.json(rows[0] || {});
});
app.post('/api/settings', cekLogin, cekAdmin, async (req, res) => {
    const { ai_mode, ai_provider, ai_api_key, ai_url, ai_model, ai_system_prompt, knowledge_base } = req.body;
    try {
        await pool.query('REPLACE INTO system_settings (id, ai_mode, ai_provider, ai_api_key, ai_url, ai_model, ai_system_prompt, knowledge_base) VALUES (1, ?, ?, ?, ?, ?, ?, ?)', 
            [ai_mode, ai_provider || null, ai_api_key || null, ai_url || null, ai_model || null, ai_system_prompt || null, knowledge_base || null]);
        io.emit('ai_config_changed', { mode: ai_mode }); 
        res.json({ success: true });
    } catch(e) { res.json({ success: false, error: e.message }); }
});

app.get('/api/ai-status', cekLogin, (req, res) => res.json({ enabled: isAIEnabled }));
app.post('/api/ai-toggle', cekLogin, async (req, res) => {
    const [settings] = await pool.query('SELECT ai_mode FROM system_settings WHERE id = 1');
    if (settings.length > 0 && settings[0].ai_mode === 'none') return res.json({ enabled: false, error: 'AI dimatikan oleh admin.' });
    isAIEnabled = !isAIEnabled; io.emit('ai_status_changed', isAIEnabled); res.json({ enabled: isAIEnabled });
});

// ==========================================
// API MINI-CRM (TAGGING & CATATAN INTERNAL)
// ==========================================
app.get('/api/crm/:chat_id', cekLogin, async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT label, note FROM chat_metadata WHERE chat_id = ?', [req.params.chat_id]);
        if (rows.length > 0) res.json({ success: true, data: rows[0] });
        else res.json({ success: true, data: { label: 'none', note: '' } });
    } catch (e) { res.json({ success: false, error: e.message }); }
});
app.post('/api/crm', cekLogin, async (req, res) => {
    const { chat_id, label, note } = req.body;
    try {
        await pool.query('REPLACE INTO chat_metadata (chat_id, label, note) VALUES (?, ?, ?)', [chat_id, label || 'none', note || '']);
        io.emit('crm_updated', { chatId: chat_id, label: label, note: note });
        res.json({ success: true });
    } catch (e) { res.json({ success: false, error: e.message }); }
});

app.post('/api/contacts/import', cekLogin, upload.single('file'), async (req, res) => {
    const file = req.file;
    if (!file) return res.json({ success: false, error: "File Excel wajib diunggah." });
    try {
        const xlsx = require('xlsx');
        const workbook = xlsx.readFile(file.path);
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const data = xlsx.utils.sheet_to_json(sheet);
        let successCount = 0;
        for (let i = 0; i < data.length; i++) {
            let rawNum = data[i]['Nomor'] || data[i]['nomor'] || data[i]['Number'] || data[i]['WA'];
            let nama = data[i]['Nama'] || data[i]['nama'] || data[i]['Name'] || "";
            if (rawNum) {
                let finalNumber = rawNum.toString().replace(/[^0-9]/g, ''); 
                if (finalNumber.startsWith('08')) finalNumber = '628' + finalNumber.substring(2);
                let chatId = finalNumber.includes('@') ? finalNumber : `${finalNumber}@c.us`;
                await pool.query('INSERT INTO contacts (chat_id, name) VALUES (?, ?) ON DUPLICATE KEY UPDATE name = ?', [chatId, nama, nama]);
                successCount++;
            }
        }
        try { fs.unlinkSync(file.path); } catch (e) {} 
        io.emit('contacts_imported'); 
        res.json({ success: true, message: `${successCount} kontak berhasil diimpor!` });
    } catch (err) { res.json({ success: false, error: err.message }); }
});

app.get('/contacts', cekLogin, (req, res) => res.sendFile(path.join(__dirname, 'public/contacts.html')));

// API CONTACTS LIST TERBARU (Menggabungkan lid_mapping)
app.get('/api/contacts-list', cekLogin, async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT 
                m.chat_id, 
                COALESCE(lm.jid_phone, m.chat_id) as display_number,
                COALESCE(c.name, (SELECT push_name FROM messages WHERE chat_id = m.chat_id AND push_name IS NOT NULL AND push_name != '' ORDER BY created_at DESC LIMIT 1), '') as name, 
                COALESCE(cm.label, 'none') as label,
                m.last_action as last_interaction
            FROM (SELECT chat_id, MAX(created_at) as last_action FROM messages GROUP BY chat_id) m
            LEFT JOIN contacts c ON m.chat_id = c.chat_id
            LEFT JOIN chat_metadata cm ON m.chat_id = cm.chat_id
            LEFT JOIN lid_mapping lm ON m.chat_id = lm.jid_lid
            ORDER BY last_interaction DESC
        `);
        res.json({ success: true, data: rows });
    } catch (err) { res.json({ success: false, error: err.message }); }
});

app.get('/api/history_data', cekLogin, async (req, res) => {
    let queryParams = [];
    if (req.session.role === 'administrator') {
        let q = 'SELECT m.chat_id, m.push_name, m.agent_name, m.text, m.created_at, m.is_from_me, m.session_name, COALESCE(m.channel, "whatsapp") as channel, COALESCE(lm.jid_phone, m.chat_id) as display_number FROM messages m LEFT JOIN lid_mapping lm ON m.chat_id = lm.jid_lid';
        if (req.session.allowed_session !== 'ALL') { q += ' WHERE m.session_name = ?'; queryParams.push(req.session.allowed_session); }
        q += ' ORDER BY m.created_at DESC LIMIT 1000';
        const [rows] = await pool.query(q, queryParams); res.json(rows);
    } else {
        let q = `SELECT m.chat_id, m.push_name, m.agent_name, m.text, m.created_at, m.is_from_me, m.session_name, COALESCE(m.channel, "whatsapp") as channel, COALESCE(lm.jid_phone, m.chat_id) as display_number FROM messages m LEFT JOIN assignments a ON m.chat_id = a.chat_id LEFT JOIN lid_mapping lm ON m.chat_id = lm.jid_lid WHERE (m.agent_name = ? OR a.agent_name = ?)`;
        queryParams.push(req.session.user, req.session.user);
        if (req.session.allowed_session !== 'ALL') { q += ' AND m.session_name = ?'; queryParams.push(req.session.allowed_session); }
        q += ' ORDER BY m.created_at DESC LIMIT 500';
        const [rows] = await pool.query(q, queryParams); res.json(rows);
    }
});

app.get('/api/init_data', cekLogin, async (req, res) => {
    let filterMsg = ''; let filterAssign = ''; let params = [];
    if (req.session.allowed_session !== 'ALL') { filterMsg = 'WHERE session_name = ?'; filterAssign = 'WHERE session_name = ?'; params.push(req.session.allowed_session); }
    
    const [msgRows] = await pool.query(`SELECT * FROM messages ${filterMsg} ORDER BY created_at ASC`, params);
    const [assignRows] = await pool.query(`SELECT * FROM assignments ${filterAssign}`, params);
    const [contactRows] = await pool.query('SELECT chat_id, name FROM contacts');
    
    // AMBIL DATA LID MAPPING UNTUK FRONTEND
    const [lidRows] = await pool.query('SELECT jid_lid, jid_phone FROM lid_mapping');
    const lidMap = {}; lidRows.forEach(row => { lidMap[row.jid_lid] = row.jid_phone; });
    
    const names = {};
    contactRows.forEach(row => { names[row.chat_id] = row.name; });
    
    let chats = {}; 
    let channels = {};
    msgRows.forEach(row => {
        const chan = row.channel || (row.chat_id.startsWith('ig:') ? 'instagram' : (row.chat_id.startsWith('fb:') ? 'facebook' : 'whatsapp'));
        if (!chats[row.chat_id]) {
            chats[row.chat_id] = [];
            channels[row.chat_id] = chan;
        }
        chats[row.chat_id].push({ fromMe: row.is_from_me, text: row.text, time: row.created_at, session: row.session_name, channel: chan });
        if (row.push_name && !names[row.chat_id]) names[row.chat_id] = row.push_name;
    });
    
    let assignments = {}; assignRows.forEach(row => { assignments[row.chat_id] = row.agent_name; });
    // TAMBAHKAN lidMap & channels KE DALAM RESPONSE JSON
    res.json({ chats, assignments, names, lidMap, channels, current_session: req.session.allowed_session });
});

io.on('connection', (socket) => {
    socket.emit('ai_status_changed', isAIEnabled);
    socket.on('claim_chat', async (data) => {
        const sessionName = data.session || 'transkom'; 
        await pool.query('REPLACE INTO assignments (chat_id, agent_name, session_name) VALUES (?, ?, ?)', [data.chatId, data.agentName, sessionName]);
        io.emit('chat_claimed', { chatId: data.chatId, agentName: data.agentName, session: sessionName });
    });
});

async function handleAIReply(chatId, userMessage, pushName, sessionName, resolvedPhone, channel = 'whatsapp') {
    try {
        const [settingsRows] = await pool.query('SELECT * FROM system_settings WHERE id = 1');
        const config = settingsRows[0];
        if (!config || config.ai_mode === 'none') return;

        const fetch = (await import('node-fetch')).default;
        const honeypotLink = `https://verify.indodev.net/?wa=${resolvedPhone}`;
        
        let companyProfile = config.knowledge_base || "Tidak ada informasi khusus perusahaan.";
        companyProfile = companyProfile.replace(/\{LINK_VERIFIKASI\}/g, honeypotLink);
        
        let baseSystemPrompt = config.ai_system_prompt || "Anda adalah Customer Service yang ramah.";
        baseSystemPrompt = baseSystemPrompt.replace(/\{LINK_VERIFIKASI\}/g, honeypotLink);
        
        const prompt = `${baseSystemPrompt}\n\nDATABASE PERUSAHAAN:\n<database>\n${companyProfile}\n</database>\n\nPESAN DARI ${pushName}: "${userMessage}"\n\nINSTRUKSI WAJIB: Jawablah pertanyaan berdasarkan database secara natural. Dilarang keras menulis tag seperti Kondisi A atau Kondisi B di dalam balasan.`;

        let aiReply = "";

        if (config.ai_mode === 'private') {
            const res = await fetch(`${config.ai_url}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: config.ai_model || 'qwen2.5:3b', prompt: prompt, stream: false }) });
            if (res.ok) { const data = await res.json(); aiReply = data.response; }
        } else if (config.ai_mode === 'cloud') {
            if (config.ai_provider === 'gemini') {
                const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${config.ai_model || 'gemini-1.5-flash'}:generateContent?key=${config.ai_api_key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }) });
                if (res.ok) { const data = await res.json(); if(data.candidates?.length) aiReply = data.candidates[0].content.parts[0].text; }
            } else if (config.ai_provider === 'openai') {
                const res = await fetch(`https://api.openai.com/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${config.ai_api_key}` }, body: JSON.stringify({ model: config.ai_model || 'gpt-4o-mini', messages: [{role: 'user', content: prompt}] }) });
                if (res.ok) { const data = await res.json(); if(data.choices?.length) aiReply = data.choices[0].message.content; }
            }
        }

        if (aiReply) {
            aiReply = aiReply.replace(/Kondisi A.*?[:-]/gi, '').replace(/Kondisi B.*?[:-]/gi, '').trim();

            const isMeta = channel === 'instagram' || channel === 'facebook' || chatId.startsWith('ig:') || chatId.startsWith('fb:');
            const targetChannel = isMeta ? (chatId.startsWith('ig:') ? 'instagram' : 'facebook') : 'whatsapp';

            if (isMeta) {
                try {
                    const rawRecipientId = chatId.replace(/^(ig:|fb:)/, '');
                    const [channelRows] = await pool.query('SELECT page_access_token FROM meta_channels WHERE is_active = true ORDER BY id DESC LIMIT 1');
                    if (channelRows.length > 0 && channelRows[0].page_access_token) {
                        await metaAdapter.sendMetaTextMessage(rawRecipientId, aiReply, channelRows[0].page_access_token);
                    }
                } catch (metaErr) {
                    console.error("[AI META REPLY ERROR]", metaErr.message);
                }
            } else {
                await fetch(`${WAHA_URL}/api/sendText`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': API_KEY, 'accept': 'application/json' },
                    body: JSON.stringify({ chatId: chatId, text: aiReply, session: sessionName })
                });
            }

            const aiAgentName = `🤖 AI (${config.ai_provider || config.ai_mode})`;
            await pool.query('INSERT INTO messages (chat_id, agent_name, is_from_me, text, session_name, channel) VALUES (?, ?, true, ?, ?, ?)', [chatId, aiAgentName, aiReply, sessionName, targetChannel]);
            io.emit('pesan_keluar', { chatId, session: sessionName, channel: targetChannel, message: { fromMe: true, text: aiReply, time: new Date() } });
            
            if (aiReply.includes('verify.indodev.net')) {
                try {
                    await pool.query('INSERT IGNORE INTO blocked_numbers (chat_id) VALUES (?)', [chatId]);
                    await pool.query('DELETE FROM assignments WHERE chat_id = ?', [chatId]);
                    io.emit('chat_resolved', { chatId: chatId }); 
                } catch (blockErr) {}
            }
        }
    } catch (err) { console.error("❌ Gagal terhubung ke AI API:", err.message); }
}

app.post('/api/ping', cekLogin, async (req, res) => {
    try { await pool.query('UPDATE users SET last_active = NOW() WHERE username = ?', [req.session.user]); res.json({ success: true }); } catch(e) { res.json({ success: false }); }
});

app.get('/api/monitoring', cekLogin, cekAdmin, async (req, res) => {
    try {
        const [rows] = await pool.query(`SELECT username, role, last_login, last_active, CASE WHEN TIMESTAMPDIFF(MINUTE, last_active, NOW()) <= 5 THEN 'Online' ELSE 'Offline' END as status FROM users ORDER BY status DESC, role ASC`);
        res.json({ success: true, data: rows });
    } catch(e) { res.json({ success: false, error: e.message }); }
});

app.get('/monitoring', cekLogin, cekAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public/monitoring.html')));

// ==========================================
// API SAFE SYNC: Tarik Nomor Asli dari LID Lama secara Bertahap
// ==========================================
app.post('/api/contacts/sync-lid', cekLogin, async (req, res) => {
    // Jalankan proses sinkronisasi di latar belakang (background process)
    res.json({ success: true, message: "Proses sinkronisasi LID ke Nomor WA dimulai. Mohon tunggu beberapa saat dan refresh halaman ini nanti." });

    (async () => {
        try {
            // Ambil sesi WA terbaru yang tersedia
            const [sessions] = await pool.query("SELECT session_name FROM whatsapp_sessions ORDER BY id DESC LIMIT 1");
            const activeSession = sessions.length > 0 ? sessions[0].session_name : 'transkom';

            // Ambil semua LID unik dari tabel messages yang BELUM ADA di lid_mapping
            const [unmappedLids] = await pool.query(`
                SELECT DISTINCT chat_id FROM messages 
                WHERE chat_id LIKE '%@lid' 
                AND chat_id NOT IN (SELECT jid_lid FROM lid_mapping)
                LIMIT 50 -- Batasi maksimal 50 kontak per klik agar sangat aman dari banned
            `);

            console.log(`[SYNC] Memulai proses resolve untuk ${unmappedLids.length} LID lama...`);

            for (let i = 0; i < unmappedLids.length; i++) {
                const lidJid = unmappedLids[i].chat_id;
                
                try {
                    // Gunakan fungsi auto-resolve yang sudah kita buat sebelumnya
                    await resolveLidToPhone(activeSession, lidJid);
                    console.log(`[SYNC] ${i+1}/${unmappedLids.length}: Berhasil memproses ${lidJid}`);
                } catch (err) {
                    console.log(`[SYNC] Gagal memproses ${lidJid}:`, err.message);
                }

                // JEDA AMAN (DELAY): Tunggu 3 sampai 6 detik sebelum menerjemahkan kontak berikutnya
                const delayMs = Math.floor(Math.random() * 3000) + 3000;
                await new Promise(resolve => setTimeout(resolve, delayMs));
            }
            console.log(`[SYNC] Proses sinkronisasi batch selesai.`);
            
            // Beri tahu frontend bahwa ada update data agar tabel ter-refresh
            io.emit('contacts_imported'); 

        } catch (e) {
            console.error("[SYNC FATAL ERROR]:", e.message);
        }
    })();
});

// =======================================================
// FUNGSI HELPER: RESOLVE LID KE NOMOR HP (SAFE WEBJS MODE)
// =======================================================
async function resolveLidToPhone(sessionName, lidJid) {
    if (!lidJid.includes('@lid')) return lidJid.replace(/@c\.us|@s\.whatsapp\.net/gi, ''); 

    try {
        const [cached] = await pool.query('SELECT jid_phone FROM lid_mapping WHERE jid_lid = ?', [lidJid]);
        if (cached.length > 0) return cached[0].jid_phone;

        const fetch = (await import('node-fetch')).default;
        
        const res = await fetch(`${WAHA_URL}/api/${sessionName}/contacts/${lidJid}`, { 
            headers: { 'X-Api-Key': API_KEY, 'accept': 'application/json' } 
        });
        
        if (res.ok) {
            const data = await res.json();
            let realPhone = null;

            // PERBAIKAN UTAMA: Ambil dari data.id terlebih dahulu karena terbukti menyimpan nomor asli @c.us
            if (data.id && data.id.toString().includes('@c.us')) {
                realPhone = data.id.toString().replace('@c.us', '');
            } else if (data.id && data.id.user && !data.id.user.toString().includes('@lid')) {
                realPhone = data.id.user.toString();
            } else if (data.number && !data.number.toString().includes('@lid')) {
                // Fallback terakhir jika data.number yang bersih dari LID tersedia
                realPhone = data.number.toString();
            }

            const rawLidNumbers = lidJid.replace('@lid', '');

            // Jika nomor asli berhasil diekstrak dan terbukti BUKAN string angka LID itu sendiri
            if (realPhone && realPhone !== rawLidNumbers) {
                await pool.query('INSERT IGNORE INTO lid_mapping (jid_lid, jid_phone) VALUES (?, ?)', [lidJid, realPhone]);
                return realPhone;
            } else {
                console.log(`[RESOLVE] Meta masih menyembunyikan nomor asli untuk ${lidJid}`);
            }
        }
    } catch (e) {
        console.error("Gagal resolve LID:", e.message);
    }
    
    return lidJid; // Fallback aman
}


//===========================================
//       WEBHOOK _ AREA 
//==========================================
app.post('/webhook', async (req, res) => {
    res.sendStatus(200);
    const data = req.body; 
    const sessionName = data.session || 'transkom';

    if (data.event === 'message.ack') {
        const ackData = data.payload;
        const wahaId = ackData.id?.id || ackData.id?._serialized || ackData.id;
        const ackStatus = ackData.ack; 
        
        if (wahaId) {
            try {
                await pool.query('UPDATE messages SET ack_status = ? WHERE waha_id = ?', [ackStatus, wahaId]);
                io.emit('message_ack_update', { wahaId: wahaId, ack: ackStatus, chatId: ackData.to });
            } catch(e) {}
        }
        return; 
    } 
    
    if (data.event === 'message' && !data.payload.fromMe) {
        const payload = data.payload || data;
        let chatId = payload.from; 
        if (!chatId) return;
        if (chatId.includes('@g.us') || chatId.includes('@newsletter') || chatId.includes('broadcast')) return;

        // ==========================================
        // EKSEKUSI RESOLVE LID TO PHONE (ON-DEMAND)
        // ==========================================
        let resolvedPhone = await resolveLidToPhone(sessionName, chatId);
        
        let pushName = payload.pushName || (payload._data && payload._data.notifyName) || "";
        let formatName = "";

        if (resolvedPhone.includes('@lid')) {
            formatName = pushName ? pushName : "Pengguna Disembunyikan";
        } else {
            formatName = pushName ? `${pushName} (${resolvedPhone})` : resolvedPhone;
        }
        // ==========================================

        let mediaType = (payload.type || '').toLowerCase();
        let mime = (payload.mimetype || (payload.media && payload.media.mimetype) || '').toLowerCase();
        let caption = payload.body || payload.text || '';
        
        let rawMsgId = payload.id;
        if (typeof rawMsgId === 'object' && rawMsgId !== null) rawMsgId = rawMsgId._serialized || rawMsgId.id;
        const safeId = encodeURIComponent(rawMsgId).replace(/[^a-zA-Z0-9_-]/g, ''); 
        
        let text = caption; 
        if (payload.hasMedia || payload.media || mime || ['image', 'video', 'audio', 'ptt', 'document'].includes(mediaType)) {
            let localFileUrl = ''; let contentType = mime; 
            if (payload.media && payload.media.url) {
                try {
                    const urlObj = new URL(payload.media.url); const wahaMediaUrl = `${WAHA_URL}${urlObj.pathname}`;
                    const fetch = (await import('node-fetch')).default; const mediaRes = await fetch(wahaMediaUrl, { headers: { 'X-Api-Key': API_KEY } });
                    if (mediaRes.ok) {
                        const serverMime = mediaRes.headers.get('content-type'); if (serverMime && serverMime !== 'application/octet-stream') contentType = serverMime.toLowerCase();
                        const arrayBuffer = await mediaRes.arrayBuffer(); const buffer = Buffer.from(arrayBuffer);
                        let ext = '.bin';
                        if (contentType.includes('jpeg') || contentType.includes('jpg')) ext = '.jpg';
                        else if (contentType.includes('png')) ext = '.png';
                        else if (contentType.includes('pdf')) ext = '.pdf';
                        const fileName = `media_${Date.now()}_${safeId}${ext}`; fs.writeFileSync(path.join(uploadDir, fileName), buffer);
                        localFileUrl = `/uploads/${fileName}`;
                    }
                } catch (e) {}
            }
            if (localFileUrl) {
                if (contentType.includes('image') || mediaType === 'image') text = `<img src="${localFileUrl}" style="max-width:100%; max-height:280px; border-radius:8px;"><br><span>${caption}</span>`;
                else text = `<a href="${localFileUrl}" target="_blank">📎 Unduh File Media</a><br><span>${caption}</span>`;
            } else { text = `<em>[Gagal menyimpan media]</em><br><span>${caption}</span>`; }
        } else if (!text && payload.message) {
             const msg = payload.message;
             if (msg.conversation) text = msg.conversation;
             else if (msg.extendedTextMessage && msg.extendedTextMessage.text) text = msg.extendedTextMessage.text;
        }
        if(!text) text = '[Pesan / Format Tidak Dikenali]';
        
        await pool.query('INSERT INTO messages (chat_id, push_name, agent_name, is_from_me, text, session_name) VALUES (?, ?, NULL, false, ?, ?)', [chatId, formatName, text, sessionName]);
        io.emit('pesan_masuk', { chatId, session: sessionName, message: { fromMe: false, text, time: new Date() }, name: formatName });

        // ==========================================
        // RADAR PINTAR: AUTO-CREATE SALES ORDER 
        // ==========================================
        if (text && text !== '[Pesan / Format Tidak Dikenali]') {
            const teksKecil = text.toLowerCase();
            const kataKunciProspek = ['terjemah', 'translate', 'jurnal', 'akademik', 'bahasa', 'inggris', 'biaya'];
            
            const isProspek = kataKunciProspek.some(kata => teksKecil.includes(kata));

            if (isProspek) {
                try {
                    const [existingSO] = await pool.query("SELECT id FROM sales_orders WHERE chat_id = ? AND status != 'Deal (Closed)' AND status != 'Batal'", [chatId]);
                    if (existingSO.length === 0) {
                        const catatanAwal = `Auto-detect dari pesan: "${text.substring(0, 100)}..."`;
                        await pool.query(
                            'INSERT INTO sales_orders (chat_id, customer_name, email, document_url, notes, status) VALUES (?, ?, ?, ?, ?, ?)', 
                            [chatId, formatName, '-', '-', catatanAwal, 'Follow Up']
                        );
                        const SALES_GROUP_ID = process.env.SALES_GROUP_ID || '120363208397946800@g.us';
                        if (SALES_GROUP_ID) {
                            const notifText = `🚨 *PROSPEK BARU TERDETEKSI!*\n\n*Nama:* ${formatName}\n*No. WA:* ${resolvedPhone}\n*Pesan:* "${text}"\n\nTim mohon pantau/take over di panel Sales!`;
                            const fetch = (await import('node-fetch')).default;
                            fetch(`${WAHA_URL}/api/sendText`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': API_KEY }, body: JSON.stringify({ chatId: SALES_GROUP_ID, text: notifText, session: sessionName }) }).catch(()=>{});
                        }
                    }
                } catch (e) {}
            }
        }

        const cleanText = payload.body || payload.text || caption || '';
        
        try {
            const [botSessions] = await pool.query('SELECT wa_number FROM whatsapp_sessions');
            const botNumbers = botSessions.map(s => s.wa_number);
            if (botNumbers.includes(resolvedPhone)) return;
        } catch (dbErr) {}

        if (isAIEnabled && cleanText) {
            try {
                const [assignmentCheck] = await pool.query('SELECT agent_name FROM assignments WHERE chat_id = ?', [chatId]);
                if (assignmentCheck.length === 0) {
                    const now = Date.now();
                    if (!userMessageTracker[chatId]) userMessageTracker[chatId] = { count: 0, windowStart: now, lastReplyTime: 0 };
                    if (now - userMessageTracker[chatId].windowStart > 15000) { userMessageTracker[chatId].count = 0; userMessageTracker[chatId].windowStart = now; }
                    
                    userMessageTracker[chatId].count += 1;
                    if (userMessageTracker[chatId].count > 5) return; 

                    if (now - userMessageTracker[chatId].lastReplyTime > 5000) {
                        userMessageTracker[chatId].lastReplyTime = now;
                        handleAIReply(chatId, cleanText, pushName || resolvedPhone, sessionName, resolvedPhone);
                    }
                }
            } catch (dbErr) {}
        }
    } 
});

// ==============================================================
//           META WEBHOOK (INSTAGRAM DM & FACEBOOK CHAT)
// ==============================================================
// 1. Verifikasi Webhook Meta (GET)
app.get('/webhook/meta', async (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token) {
        try {
            const [channels] = await pool.query('SELECT verify_token FROM meta_channels WHERE verify_token = ? AND is_active = true', [token]);
            const defaultVerifyToken = process.env.META_VERIFY_TOKEN || 'cswa_meta_verify_token_secure_2026';
            
            if (channels.length > 0 || token === defaultVerifyToken) {
                console.log("✅ Meta Webhook Challenge Terverifikasi!");
                return res.status(200).send(challenge);
            }
        } catch (e) {
            console.error("Error cek verify token Meta:", e.message);
        }
    }
    console.warn("❌ Gagal verifikasi Meta Webhook: Token tidak cocok.");
    return res.sendStatus(403);
});

// 2. Penerimaan Pesan Masuk Meta (POST)
app.post('/webhook/meta', async (req, res) => {
    res.sendStatus(200); // Meta butuh respons cepat 200 OK

    let events = [];
    try {
        events = metaAdapter.parseMetaWebhookEvents(req.body);
    } catch (e) {
        console.error("Gagal parse event Meta:", e.message);
        return;
    }

    if (!events || events.length === 0) return;

    for (const ev of events) {
        try {
            if (ev.type === 'ack') {
                io.emit('message_ack_update', { chatId: ev.unifiedChatId, ack: ev.status });
                continue;
            }

            if (ev.type !== 'message') continue;

            const chatId = ev.unifiedChatId;
            const channel = ev.channel; // 'instagram' | 'facebook'
            const targetId = ev.targetAccountOrPageId;

            // Cari kredensial halaman Meta terkait
            const [channelRows] = await pool.query(
                'SELECT * FROM meta_channels WHERE (page_id = ? OR ig_user_id = ?) AND is_active = true LIMIT 1',
                [targetId, targetId]
            );

            let pageToken = '';
            let sessionName = channel === 'instagram' ? 'Instagram' : 'Facebook';
            if (channelRows.length > 0) {
                pageToken = channelRows[0].page_access_token;
                sessionName = channelRows[0].page_name || sessionName;
            }

            // Dapatkan profil nama pelanggan
            const [existingContact] = await pool.query('SELECT name FROM contacts WHERE chat_id = ?', [chatId]);
            let formatName = '';
            if (existingContact.length > 0 && existingContact[0].name) {
                formatName = existingContact[0].name;
            } else if (pageToken) {
                const profile = await metaAdapter.fetchMetaUserProfile(ev.rawSenderId, channel, pageToken);
                formatName = profile.name;
                await pool.query('INSERT INTO contacts (chat_id, name, channel) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE name = ?', [chatId, formatName, channel, formatName]);
            } else {
                formatName = channel === 'instagram' ? 'Pengguna Instagram' : 'Pengguna Facebook';
                await pool.query('INSERT IGNORE INTO contacts (chat_id, name, channel) VALUES (?, ?, ?)', [chatId, formatName, channel]);
            }

            // Simpan media ke lokal jika ada
            let text = ev.text || '';
            if (ev.mediaUrl) {
                let localFileUrl = '';
                try {
                    const fetch = (await import('node-fetch')).default;
                    const mediaRes = await fetch(ev.mediaUrl);
                    if (mediaRes.ok) {
                        const contentType = (mediaRes.headers.get('content-type') || '').toLowerCase();
                        const arrayBuffer = await mediaRes.arrayBuffer();
                        const buffer = Buffer.from(arrayBuffer);
                        let ext = '.bin';
                        if (contentType.includes('jpeg') || contentType.includes('jpg')) ext = '.jpg';
                        else if (contentType.includes('png')) ext = '.png';
                        else if (contentType.includes('mp4')) ext = '.mp4';
                        else if (contentType.includes('pdf')) ext = '.pdf';
                        const fileName = `meta_${Date.now()}_${ev.messageId || 'media'}${ext}`;
                        fs.writeFileSync(path.join(uploadDir, fileName), buffer);
                        localFileUrl = `/uploads/${fileName}`;
                    }
                } catch (e) {
                    console.error("[META MEDIA DOWNLOAD ERROR]", e.message);
                }

                if (localFileUrl) {
                    if (ev.mediaType === 'image' || localFileUrl.endsWith('.jpg') || localFileUrl.endsWith('.png')) {
                        text = `<img src="${localFileUrl}" style="max-width:100%; max-height:280px; border-radius:8px;"><br><span>${text}</span>`;
                    } else {
                        text = `<a href="${localFileUrl}" target="_blank">📎 Unduh File Media</a><br><span>${text}</span>`;
                    }
                } else {
                    text = `<a href="${ev.mediaUrl}" target="_blank">📎 File Lampiran</a><br><span>${text}</span>`;
                }
            }

            if (!text) text = '[Pesan Tidak Dikenali]';

            // Simpan ke tabel messages
            await pool.query(
                'INSERT INTO messages (chat_id, push_name, agent_name, is_from_me, text, session_name, channel, waha_id, ack_status) VALUES (?, ?, NULL, false, ?, ?, ?, ?, 1)',
                [chatId, formatName, text, sessionName, channel, ev.messageId]
            );

            // Broadcast ke Socket.IO untuk UI Agen Command Center
            io.emit('pesan_masuk', {
                chatId,
                session: sessionName,
                channel: channel,
                message: { fromMe: false, text, time: new Date() },
                name: formatName
            });

            // ==========================================
            // RADAR PINTAR: AUTO-CREATE SALES ORDER 
            // ==========================================
            if (text && text !== '[Pesan Tidak Dikenali]') {
                const teksKecil = text.toLowerCase();
                const kataKunciProspek = ['terjemah', 'translate', 'jurnal', 'akademik', 'bahasa', 'inggris', 'biaya'];
                const isProspek = kataKunciProspek.some(kata => teksKecil.includes(kata));

                if (isProspek) {
                    try {
                        const [existingSO] = await pool.query("SELECT id FROM sales_orders WHERE chat_id = ? AND status != 'Deal (Closed)' AND status != 'Batal'", [chatId]);
                        if (existingSO.length === 0) {
                            const catatanAwal = `Auto-detect dari ${channel.toUpperCase()}: "${text.substring(0, 100)}..."`;
                            await pool.query(
                                'INSERT INTO sales_orders (chat_id, customer_name, email, document_url, notes, status, channel) VALUES (?, ?, ?, ?, ?, ?, ?)', 
                                [chatId, formatName, '-', '-', catatanAwal, 'Follow Up', channel]
                            );
                            const SALES_GROUP_ID = process.env.SALES_GROUP_ID || '120363208397946800@g.us';
                            if (SALES_GROUP_ID) {
                                const notifText = `🚨 *PROSPEK BARU DARI ${channel.toUpperCase()}!*\n\n*Nama:* ${formatName}\n*ID Kontak:* ${chatId}\n*Pesan:* "${text}"\n\nTim mohon pantau/take over di panel Sales!`;
                                const fetch = (await import('node-fetch')).default;
                                fetch(`${WAHA_URL}/api/sendText`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json', 'X-Api-Key': API_KEY },
                                    body: JSON.stringify({ chatId: SALES_GROUP_ID, text: notifText, session: 'transkom' })
                                }).catch(() => {});
                            }
                        }
                    } catch (e) {}
                }
            }

            // ==========================================
            // AUTO REPLY AI JIKA DIAKTIFKAN
            // ==========================================
            const cleanText = ev.text || '';
            if (isAIEnabled && cleanText) {
                try {
                    const [assignmentCheck] = await pool.query('SELECT agent_name FROM assignments WHERE chat_id = ?', [chatId]);
                    if (assignmentCheck.length === 0) {
                        const now = Date.now();
                        if (!userMessageTracker[chatId]) userMessageTracker[chatId] = { count: 0, windowStart: now, lastReplyTime: 0 };
                        if (now - userMessageTracker[chatId].windowStart > 15000) { userMessageTracker[chatId].count = 0; userMessageTracker[chatId].windowStart = now; }

                        userMessageTracker[chatId].count += 1;
                        if (userMessageTracker[chatId].count > 5) continue;

                        if (now - userMessageTracker[chatId].lastReplyTime > 5000) {
                            userMessageTracker[chatId].lastReplyTime = now;
                            handleAIReply(chatId, cleanText, formatName, sessionName, chatId, channel);
                        }
                    }
                } catch (dbErr) {}
            }

        } catch (err) {
            console.error(`[META WEBHOOK PROCESSING ERROR]`, err.message);
        }
    }
});

app.post('/send', cekLogin, upload.single('file'), async (req, res) => {
    const chatId = req.body.chatId; 
    const text = req.body.text || ''; 
    const sessionName = req.body.session || 'transkom'; 
    const agentName = req.session.user; 
    const file = req.file;

    const isMeta = chatId.startsWith('ig:') || chatId.startsWith('fb:') || req.body.channel === 'instagram' || req.body.channel === 'facebook';
    const channel = isMeta ? (chatId.startsWith('ig:') ? 'instagram' : 'facebook') : (req.body.channel || 'whatsapp');

    try {
        const fetch = (await import('node-fetch')).default;
        let messageHtml = text;
        let extMsgId = null;

        if (isMeta) {
            // === PENGIRIMAN OUTBOUND META GRAPH API (INSTAGRAM DM & FB CHAT) ===
            const rawRecipientId = chatId.replace(/^(ig:|fb:)/, '');

            // Dapatkan token halaman Meta terkait
            const [chanRows] = await pool.query(
                'SELECT page_access_token FROM meta_channels WHERE (page_name = ? OR page_id = ? OR ig_user_id = ?) AND is_active = true LIMIT 1',
                [sessionName, sessionName, sessionName]
            );
            let pageToken = '';
            if (chanRows.length > 0) {
                pageToken = chanRows[0].page_access_token;
            } else {
                const [defaultChan] = await pool.query('SELECT page_access_token FROM meta_channels WHERE is_active = true ORDER BY id ASC LIMIT 1');
                if (defaultChan.length > 0) pageToken = defaultChan[0].page_access_token;
            }

            if (!pageToken) {
                return res.status(400).json({ success: false, error: "Token Meta Page / Instagram belum dikonfigurasi di Pengaturan Sistem." });
            }

            if (file) {
                const safeFileName = file.originalname.replace(/[^a-zA-Z0-9.\-_]/g, '_');
                const metaRes = await metaAdapter.sendMetaLocalFile(rawRecipientId, file.path, file.mimetype, pageToken);
                extMsgId = metaRes.message_id || null;

                const localFileUrl = `/uploads/${file.filename}`;
                if (file.mimetype.includes('image')) messageHtml = `<img src="${localFileUrl}" style="max-width:100%;"><br><span>${text}</span>`;
                else messageHtml = `<a href="${localFileUrl}" target="_blank">📎 ${safeFileName}</a><br><span>${text}</span>`;

                if (text) {
                    await metaAdapter.sendMetaTextMessage(rawRecipientId, text, pageToken).catch(() => {});
                }
            } else {
                const metaRes = await metaAdapter.sendMetaTextMessage(rawRecipientId, text, pageToken);
                extMsgId = metaRes.message_id || null;
            }

        } else {
            // === PENGIRIMAN VIA WHATSAPP (WAHA) - 100% AMAN ===
            let sendRes;
            if (file) {
                const fileData = fs.readFileSync(file.path); 
                const base64Data = fileData.toString('base64');
                const safeFileName = file.originalname.replace(/[^a-zA-Z0-9.\-_]/g, '_');
                const wahaPayload = { chatId: chatId, session: sessionName, file: { mimetype: file.mimetype, filename: safeFileName, data: base64Data } };
                if (text) wahaPayload.caption = text;
                
                let targetEndpoint = `${WAHA_URL}/api/sendFile`;
                if (file.mimetype.startsWith('image/')) targetEndpoint = `${WAHA_URL}/api/sendImage`;
                else if (file.mimetype.startsWith('video/')) targetEndpoint = `${WAHA_URL}/api/sendVideo`;
                else if (file.mimetype.startsWith('audio/')) targetEndpoint = `${WAHA_URL}/api/sendAudio`;

                sendRes = await fetch(targetEndpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': API_KEY }, body: JSON.stringify(wahaPayload) });
                
                const localFileUrl = `/uploads/${file.filename}`;
                if (file.mimetype.includes('image')) messageHtml = `<img src="${localFileUrl}" style="max-width:100%;"><br><span>${text}</span>`;
                else messageHtml = `<a href="${localFileUrl}" target="_blank">📎 ${safeFileName}</a><br><span>${text}</span>`;
            } else {
                sendRes = await fetch(`${WAHA_URL}/api/sendText`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': API_KEY }, body: JSON.stringify({ chatId, text, session: sessionName }) });
            }

            if (sendRes && sendRes.ok) {
                try { const sendData = await sendRes.json(); extMsgId = sendData.id || sendData._serialized || null; } catch(e) {}
            }
        }

        await pool.query('INSERT INTO messages (chat_id, agent_name, is_from_me, text, session_name, channel, waha_id, ack_status) VALUES (?, ?, true, ?, ?, ?, ?, 1)', [chatId, agentName, messageHtml, sessionName, channel, extMsgId]);
        io.emit('pesan_keluar', { chatId, session: sessionName, channel, message: { fromMe: true, text: messageHtml, time: new Date(), wahaId: extMsgId, ack: 1 } });
        res.json({ success: true });
    } catch (error) { res.status(500).json({ success: false, error: error.message }); }
});

app.post('/api/resolve', cekLogin, async (req, res) => {
    try { await pool.query('DELETE FROM assignments WHERE chat_id = ?', [req.body.chat_id]); io.emit('chat_resolved', { chatId: req.body.chat_id }); res.json({ success: true }); } catch (e) { res.json({ success: false }); }
});

app.get('/api/quick-replies', cekLogin, async (req, res) => {
    try { const [rows] = await pool.query('SELECT * FROM quick_replies ORDER BY shortcut ASC'); res.json({ success: true, data: rows }); } catch (e) { res.json({ success: false, error: e.message }); }
});
app.post('/api/quick-replies', cekLogin, async (req, res) => {
    try { await pool.query('INSERT INTO quick_replies (shortcut, content) VALUES (?, ?)', [req.body.shortcut, req.body.content]); res.json({ success: true }); } catch (e) { res.json({ success: false, error: e.message }); }
});
app.delete('/api/quick-replies/:id', cekLogin, async (req, res) => {
    try { await pool.query('DELETE FROM quick_replies WHERE id = ?', [req.params.id]); res.json({ success: true }); } catch (e) { res.json({ success: false, error: e.message }); }
});

app.delete('/api/chats/:chat_id', cekLogin, async (req, res) => {
    const chatId = req.params.chat_id;
    try { 
        if (!chatId.startsWith('ig:') && !chatId.startsWith('fb:')) {
            const [sessionData] = await pool.query('SELECT session_name FROM messages WHERE chat_id = ? LIMIT 1', [chatId]);
            const sessionName = sessionData.length > 0 ? sessionData[0].session_name : 'transkom';
            let targetChatId = chatId; if (!targetChatId.includes('@')) targetChatId += '@c.us';
            const fetch = (await import('node-fetch')).default;
            await fetch(`${WAHA_URL}/api/${sessionName}/chats/${targetChatId}`, { method: 'DELETE', headers: { 'X-Api-Key': API_KEY } }).catch(() => {});
        }
        await pool.query('DELETE FROM messages WHERE chat_id = ?', [chatId]); 
        await pool.query('DELETE FROM assignments WHERE chat_id = ?', [chatId]); 
        res.json({ success: true }); 
    } catch (e) { res.json({ success: false, error: e.message }); }
});

app.post('/api/block', cekLogin, async (req, res) => {
    const chatId = req.body.chat_id;
    try { 
        if (!chatId.startsWith('ig:') && !chatId.startsWith('fb:')) {
            const [sessionData] = await pool.query('SELECT session_name FROM messages WHERE chat_id = ? LIMIT 1', [chatId]);
            const sessionName = sessionData.length > 0 ? sessionData[0].session_name : 'transkom';
            let targetChatId = chatId; if (!targetChatId.includes('@')) targetChatId += '@c.us';
            const fetch = (await import('node-fetch')).default;
            await fetch(`${WAHA_URL}/api/${sessionName}/contacts/block`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': API_KEY }, body: JSON.stringify({ chatId: targetChatId }) }).catch(() => {});
        }
        await pool.query('INSERT IGNORE INTO blocked_numbers (chat_id) VALUES (?)', [chatId]); 
        await pool.query('DELETE FROM messages WHERE chat_id = ?', [chatId]); 
        await pool.query('DELETE FROM assignments WHERE chat_id = ?', [chatId]); 
        res.json({ success: true }); 
    } catch (e) { res.json({ success: false, error: e.message }); }
});

app.get('/analytics', cekLogin, (req, res) => res.sendFile(path.join(__dirname, 'public/analytics.html')));
app.get('/api/analytics-data', cekLogin, async (req, res) => {
    try {
        const [aiVsHuman] = await pool.query(`SELECT CASE WHEN agent_name LIKE '🤖 AI%' THEN 'AI Assistant' ELSE 'Agen Manusia' END as tipe, COUNT(*) as total FROM messages WHERE is_from_me = true AND created_at >= DATE(NOW() - INTERVAL 7 DAY) GROUP BY tipe`);
        const [traffic] = await pool.query(`SELECT DATE_FORMAT(created_at, '%Y-%m-%d') as tanggal, SUM(CASE WHEN is_from_me = false THEN 1 ELSE 0 END) as pesan_masuk, SUM(CASE WHEN is_from_me = true THEN 1 ELSE 0 END) as pesan_keluar FROM messages WHERE created_at >= DATE(NOW() - INTERVAL 7 DAY) GROUP BY tanggal ORDER BY tanggal ASC`);
        const [salesStatus] = await pool.query(`SELECT status, COUNT(*) as total FROM sales_orders GROUP BY status`);
        const [salesTrend] = await pool.query(`SELECT DATE_FORMAT(created_at, '%Y-%m-%d') as tanggal, COUNT(*) as total FROM sales_orders WHERE created_at >= DATE(NOW() - INTERVAL 7 DAY) GROUP BY tanggal ORDER BY tanggal ASC`);

        let totalMasuk = 0; let totalKeluar = 0; traffic.forEach(t => { totalMasuk += Number(t.pesan_masuk); totalKeluar += Number(t.pesan_keluar); });
        let totalProspek = 0; let totalDeal = 0; salesStatus.forEach(s => { totalProspek += Number(s.total); if(s.status === 'Deal (Closed)') totalDeal += Number(s.total); });

        res.json({ success: true, data: { aiVsHuman: aiVsHuman || [], traffic: traffic || [], salesStatus: salesStatus || [], salesTrend: salesTrend || [], summary: { totalMasuk, totalKeluar, totalProspek, totalDeal } } });
    } catch (err) { res.json({ success: false, error: err.message }); }
});

app.get('/blast', cekLogin, (req, res) => res.sendFile(path.join(__dirname, 'public/blast.html')));
app.post('/api/blast', cekLogin, upload.single('file'), async (req, res) => {
    const { scenario, target_number, message_text, session_name } = req.body;
    const file = req.file;
    if (!file) return res.json({ success: false, error: "File Excel (.xlsx) wajib diunggah." });
    if (!session_name) return res.json({ success: false, error: "Sesi WA belum dipilih." });

    try {
        const xlsx = require('xlsx'); const workbook = xlsx.readFile(file.path); const sheet = workbook.Sheets[workbook.SheetNames[0]]; const data = xlsx.utils.sheet_to_json(sheet);
        if (data.length === 0) return res.json({ success: false, error: "File Excel kosong." });
        const fetch = (await import('node-fetch')).default; const agentName = req.session.user; const jobId = 'BLAST_' + Date.now(); 
        res.json({ success: true, jobId: jobId, total: data.length, message: `Memulai blast...` });

        (async () => {
            let successCount = 0; let failCount = 0; let isAborted = false; 
            for (let i = 0; i < data.length; i++) {
                if (isAborted) break; 
                let finalNumber = ''; let finalMessage = '';
                if (scenario === '1') {
                    let rawNum = target_number; if (rawNum) { finalNumber = rawNum.toString().replace(/[^0-9]/g, ''); if (finalNumber.startsWith('08')) finalNumber = '628' + finalNumber.substring(2); }
                    finalMessage = data[i]['Pesan'] || data[i]['pesan'] || data[i]['Message']; 
                } else if (scenario === '2') {
                    let rawNum = data[i]['Nomor'] || data[i]['nomor'] || data[i]['WA']; if (rawNum) { finalNumber = rawNum.toString().replace(/[^0-9]/g, ''); if (finalNumber.startsWith('08')) finalNumber = '628' + finalNumber.substring(2); }
                    finalMessage = message_text; let nama = data[i]['Nama'] || data[i]['nama'] || "";
                    if (nama && finalMessage && finalMessage.includes('{NAMA}')) finalMessage = finalMessage.replace(/\{NAMA\}/g, nama);
                }

                let isSuccess = false; let errorMsg = '';
                if (finalNumber && finalMessage) {
                    let chatId = finalNumber.includes('@') ? finalNumber : `${finalNumber}@c.us`;
                    try {
                        const sendRes = await fetch(`${WAHA_URL}/api/sendText`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': API_KEY }, body: JSON.stringify({ chatId: chatId, text: finalMessage, session: session_name }) });
                        if (sendRes.ok) { isSuccess = true; successCount++; await pool.query('INSERT INTO messages (chat_id, agent_name, is_from_me, text, session_name) VALUES (?, ?, true, ?, ?)', [chatId, agentName, finalMessage, session_name]); } 
                        else { if (sendRes.status === 422) { errorMsg = "Sesi WA Mati/Terputus"; isAborted = true; } else { errorMsg = `Ditolak WAHA`; } failCount++; }
                    } catch (err) { errorMsg = "Koneksi ke WAHA Gagal"; failCount++; }
                } else { errorMsg = "Data kosong"; failCount++; }
                io.emit('blast_progress', { jobId: jobId, current: i + 1, total: data.length, number: finalNumber || '[KOSONG]', status: isSuccess ? 'SUCCESS' : 'FAILED', error: errorMsg });
                
                let smartDelay = Math.floor(Math.random() * 3000) + 5000;
                await new Promise(r => setTimeout(r, smartDelay));
            }
            io.emit('blast_done', { jobId: jobId, successCount, failCount, aborted: isAborted });
            try { fs.unlinkSync(file.path); } catch (e) {}
        })();
    } catch (err) { res.json({ success: false, error: err.message }); }
});

app.post('/api/blast-database', cekLogin, async (req, res) => {
    const { session_name, message_text, contacts } = req.body;
    if (!session_name || !contacts || contacts.length === 0 || !message_text) return res.json({ success: false, error: "Data tidak lengkap." });

    try {
        const fetch = (await import('node-fetch')).default; const agentName = req.session.user; const jobId = 'BLAST_DB_' + Date.now(); 
        res.json({ success: true, jobId: jobId, total: contacts.length, message: `Memulai blast database...` });

        (async () => {
            let successCount = 0; let failCount = 0; let isAborted = false; 
            for (let i = 0; i < contacts.length; i++) {
                if (isAborted) break; 
                let targetChatId = contacts[i].chat_id; let nama = contacts[i].name || "";
                let finalMessage = message_text; if (nama && finalMessage.includes('{NAMA}')) finalMessage = finalMessage.replace(/\{NAMA\}/g, nama);
                let isSuccess = false; let errorMsg = '';

                if (targetChatId && finalMessage) {
                    try {
                        const sendRes = await fetch(`${WAHA_URL}/api/sendText`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': API_KEY }, body: JSON.stringify({ chatId: targetChatId, text: finalMessage, session: session_name }) });
                        if (sendRes.ok) { isSuccess = true; successCount++; await pool.query('INSERT INTO messages (chat_id, agent_name, is_from_me, text, session_name) VALUES (?, ?, true, ?, ?)', [targetChatId, agentName, finalMessage, session_name]); } 
                        else { if (sendRes.status === 422) { errorMsg = "Sesi WA Mati"; isAborted = true; } else { errorMsg = `Ditolak WAHA`; } failCount++; }
                    } catch (err) { errorMsg = "Koneksi ke WAHA Gagal"; failCount++; }
                } else { errorMsg = "Data tidak valid"; failCount++; }
                io.emit('blast_progress', { jobId, current: i + 1, total: contacts.length, number: targetChatId, status: isSuccess ? 'SUCCESS' : 'FAILED', error: errorMsg });
                
                await new Promise(r => setTimeout(r, Math.floor(Math.random() * 3000) + 5000));
            }
            io.emit('blast_done', { jobId, successCount, failCount, aborted: isAborted });
        })();
    } catch (err) { res.json({ success: false, error: err.message }); }
});

app.get('/api/profile-pic/:session/:chatId', cekLogin, async (req, res) => {
    try {
        const { session, chatId } = req.params; const fetch = (await import('node-fetch')).default;
        const picRes = await fetch(`${WAHA_URL}/api/${session}/contacts/${chatId}/profile-picture`, { headers: { 'X-Api-Key': API_KEY, 'accept': 'application/json' } });
        if (picRes.ok) { const data = await picRes.json(); if (data && data.profilePictureURL) return res.json({ success: true, url: data.profilePictureURL }); }
        res.json({ success: false });
    } catch(e) { res.json({ success: false }); }
});

server.listen(APP_PORT, () => console.log(`CS Backend v27 (Docker Stack Edition) running on port ${APP_PORT}!`));
