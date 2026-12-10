/**
 * META ADAPTER MODULE
 * Penanganan integrasi Meta Graph API untuk Instagram DM & Facebook Messenger.
 * Dirancang modular dan terisolasi agar tidak mengganggu logika WhatsApp (WAHA).
 */

const GRAPH_API_VERSION = 'v19.0';
const GRAPH_BASE_URL = `https://graph.facebook.com/${GRAPH_API_VERSION}`;

/**
 * Verifikasi webhook saat pertama kali didaftarkan di Meta Developer Dashboard (GET request).
 * @param {Object} query - req.query dari Express
 * @param {string} configuredToken - Token verifikasi yang sudah ditentukan
 * @returns {string|null} challenge string jika valid, null jika invalid
 */
function verifyWebhookChallenge(query, configuredToken) {
    const mode = query['hub.mode'];
    const token = query['hub.verify_token'];
    const challenge = query['hub.challenge'];

    if (mode === 'subscribe' && token === configuredToken) {
        return challenge;
    }
    return null;
}

/**
 * Parsing payload event webhook yang dikirimkan oleh Meta (POST request).
 * Mengubah struktur kompleks Meta menjadi array pesan terstandarisasi (normalized messages).
 * @param {Object} body - req.body dari Express
 * @returns {Array<Object>} List objek pesan terstandarisasi
 */
function parseMetaWebhookEvents(body) {
    const results = [];
    if (!body || body.object !== 'page' && body.object !== 'instagram') {
        return results;
    }

    const isInstagramObject = body.object === 'instagram';

    for (const entry of (body.entry || [])) {
        const entryId = entry.id; // Page ID atau Instagram Business Account ID

        for (const event of (entry.messaging || [])) {
            // Abaikan echo message (pesan yang dikirim oleh halaman sendiri)
            if (event.message && event.message.is_echo) {
                continue;
            }

            const senderId = event.sender?.id;
            const recipientId = event.recipient?.id;

            if (!senderId || senderId === entryId) {
                continue; // Abaikan pesan dari diri sendiri
            }

            // Tentukan channel
            const channel = isInstagramObject ? 'instagram' : 'facebook';
            const unifiedChatId = `${channel === 'instagram' ? 'ig' : 'fb'}:${senderId}`;

            if (event.message) {
                let messageText = event.message.text || '';
                const attachments = event.message.attachments || [];
                let mediaUrl = null;
                let mediaType = null;

                if (attachments.length > 0) {
                    const firstAttachment = attachments[0];
                    mediaType = firstAttachment.type; // image, video, audio, file
                    if (firstAttachment.payload && firstAttachment.payload.url) {
                        mediaUrl = firstAttachment.payload.url;
                    }
                }

                results.push({
                    type: 'message',
                    channel: channel,
                    unifiedChatId: unifiedChatId,
                    rawSenderId: senderId,
                    targetAccountOrPageId: entryId,
                    messageId: event.message.mid,
                    text: messageText,
                    mediaUrl: mediaUrl,
                    mediaType: mediaType,
                    timestamp: event.timestamp || Date.now()
                });
            } else if (event.delivery || event.read) {
                // Tanda terima terkirim / dibaca (ack)
                results.push({
                    type: 'ack',
                    channel: channel,
                    unifiedChatId: unifiedChatId,
                    rawSenderId: senderId,
                    status: event.read ? 3 : 2, // 3: read, 2: delivered
                    watermark: (event.read || event.delivery).watermark
                });
            }
        }
    }

    return results;
}

/**
 * Mengirim pesan teks ke pengguna Facebook Messenger atau Instagram DM melalui Graph API.
 * @param {string} rawRecipientId - ID pengguna (PSID untuk FB atau IGSID untuk IG)
 * @param {string} text - Isi pesan
 * @param {string} pageAccessToken - Page Access Token
 * @returns {Promise<Object>} Respon dari Meta Graph API
 */
async function sendMetaTextMessage(rawRecipientId, text, pageAccessToken) {
    const fetch = (await import('node-fetch')).default;
    const url = `${GRAPH_BASE_URL}/me/messages?access_token=${encodeURIComponent(pageAccessToken)}`;

    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            recipient: { id: rawRecipientId },
            message: { text: text },
            messaging_type: 'RESPONSE'
        })
    });

    const data = await response.json();
    if (!response.ok) {
        throw new Error(data.error?.message || `Meta API Error ${response.status}`);
    }
    return data;
}

/**
 * Mengirim pesan media (gambar/dokumen) ke Facebook Messenger atau Instagram DM.
 * @param {string} rawRecipientId - ID pengguna (PSID atau IGSID)
 * @param {string} mediaUrl - URL publik media
 * @param {string} mediaType - 'image' | 'video' | 'audio' | 'file'
 * @param {string} pageAccessToken - Page Access Token
 * @returns {Promise<Object>} Respon dari Meta Graph API
 */
async function sendMetaMediaMessage(rawRecipientId, mediaUrl, mediaType, pageAccessToken) {
    const fetch = (await import('node-fetch')).default;
    const url = `${GRAPH_BASE_URL}/me/messages?access_token=${encodeURIComponent(pageAccessToken)}`;

    let type = 'file';
    if (mediaType && mediaType.startsWith('image/')) type = 'image';
    else if (mediaType && mediaType.startsWith('video/')) type = 'video';
    else if (mediaType && mediaType.startsWith('audio/')) type = 'audio';

    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            recipient: { id: rawRecipientId },
            message: {
                attachment: {
                    type: type,
                    payload: { url: mediaUrl, is_reusable: true }
                }
            },
            messaging_type: 'RESPONSE'
        })
    });

    const data = await response.json();
    if (!response.ok) {
        throw new Error(data.error?.message || `Meta API Media Error ${response.status}`);
    }
    return data;
}

/**
 * Mengunggah file lokal (gambar/dokumen) secara langsung ke Meta Graph API via multipart FormData.
 * @param {string} rawRecipientId - ID pengguna (PSID atau IGSID)
 * @param {string} filePath - Path absolut file di server lokal
 * @param {string} mimeType - Tipe MIME file
 * @param {string} pageAccessToken - Page Access Token
 * @returns {Promise<Object>} Respon dari Meta Graph API
 */
async function sendMetaLocalFile(rawRecipientId, filePath, mimeType, pageAccessToken) {
    const fs = require('fs');
    const path = require('path');

    let type = 'file';
    if (mimeType && mimeType.startsWith('image/')) type = 'image';
    else if (mimeType && mimeType.startsWith('video/')) type = 'video';
    else if (mimeType && mimeType.startsWith('audio/')) type = 'audio';

    const url = `${GRAPH_BASE_URL}/me/messages?access_token=${encodeURIComponent(pageAccessToken)}`;

    const fileBuffer = fs.readFileSync(filePath);
    const fileName = path.basename(filePath);
    const blob = new Blob([fileBuffer], { type: mimeType });

    const formData = new FormData();
    formData.append('recipient', JSON.stringify({ id: rawRecipientId }));
    formData.append('message', JSON.stringify({
        attachment: {
            type: type,
            payload: {}
        }
    }));
    formData.append('filedata', blob, fileName);

    const response = await fetch(url, {
        method: 'POST',
        body: formData
    });

    const data = await response.json();
    if (!response.ok) {
        throw new Error(data.error?.message || `Meta API Local File Error ${response.status}`);
    }
    return data;
}

/**
 * Mengambil nama dan foto profil pengguna dari Meta Graph API.
 * @param {string} rawUserId - PSID / IGSID
 * @param {string} channel - 'instagram' atau 'facebook'
 * @param {string} pageAccessToken - Page Access Token
 * @returns {Promise<{name: string, profilePic: string}>}
 */
async function fetchMetaUserProfile(rawUserId, channel, pageAccessToken) {
    try {
        const fetch = (await import('node-fetch')).default;
        let fields = 'first_name,last_name,profile_pic';
        if (channel === 'instagram') {
            fields = 'name,username,profile_pic';
        }

        const url = `${GRAPH_BASE_URL}/${rawUserId}?fields=${fields}&access_token=${encodeURIComponent(pageAccessToken)}`;
        const res = await fetch(url);
        if (res.ok) {
            const data = await res.json();
            let name = data.name || '';
            if (!name && (data.first_name || data.last_name)) {
                name = `${data.first_name || ''} ${data.last_name || ''}`.trim();
            }
            if (!name && data.username) {
                name = `@${data.username}`;
            }
            return {
                name: name || (channel === 'instagram' ? 'Pengguna Instagram' : 'Pengguna Facebook'),
                profilePic: data.profile_pic || ''
            };
        }
    } catch (e) {
        console.warn(`[META PROFILE WARN] Gagal mengambil profil untuk ${rawUserId}:`, e.message);
    }
    return {
        name: channel === 'instagram' ? 'Pengguna Instagram' : 'Pengguna Facebook',
        profilePic: ''
    };
}

module.exports = {
    GRAPH_API_VERSION,
    verifyWebhookChallenge,
    parseMetaWebhookEvents,
    sendMetaTextMessage,
    sendMetaMediaMessage,
    sendMetaLocalFile,
    fetchMetaUserProfile
};
