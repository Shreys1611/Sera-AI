// server.js
const express = require('express');
const bodyParser = require('body-parser');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
require('dotenv').config(); // Load environment variables

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'public')));

const { GPT4All } = require('gpt4all');
let gpt4all;

(async () => {
    gpt4all = new GPT4All('ggml-gpt4all-j-v1.3-groovy'); // Use your downloaded model filename
    await gpt4all.init();
    console.log('✅ GPT4All model loaded.');
})();

// DB
const db = new sqlite3.Database('./sera.db', (err) => {
    if (err) console.error(err.message);
    console.log('✅ Connected to Sera database.');
});

// Ensure foreign keys (so ON DELETE CASCADE works)
db.run(`PRAGMA foreign_keys = ON;`);

// --- Schema ---
db.serialize(() => {
    // Conversations
    db.run(`CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);

    // Messages
    db.run(`CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    role TEXT CHECK(role IN ('user','assistant')) NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
  )`);

    // Simple “memory” table for preferences / profile
    db.run(`CREATE TABLE IF NOT EXISTS memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT UNIQUE,
    value TEXT
  )`);
});

// Helpers
function generateTitleFromFirstMessage(text) {
    if (!text) return 'New chat';
    const trimmed = text.trim().replace(/\s+/g, ' ');
    return (trimmed.length > 36 ? trimmed.slice(0, 36) + '…' : trimmed);
}

// --- A tiny, friendly rule-based brain you can expand ---
async function seraBrain({ text, memory }) {
    const prompt = `You are Sera, a helpful assistant. Here is some context: ${JSON.stringify(memory)}\nUser: ${text}\nSera:`;
    if (!gpt4all) return "Sorry, my brain isn't loaded yet!";
    try {
        const response = await gpt4all.chat(prompt);
        return response;
    } catch (err) {
        console.error('GPT4All error:', err);
        return "Sorry, I'm having trouble thinking right now.";
    }
}

// memory helpers
function getMemory(cb) {
    db.all(`SELECT key, value FROM memory`, [], (err, rows) => {
        if (err) return cb(err);
        const out = { likes: [] };
        for (const r of rows) {
            if (r.key === 'likes') out.likes = JSON.parse(r.value || '[]');
        }
        cb(null, out);
    });
}
function saveLikes(updatedLikes, cb) {
    const val = JSON.stringify(updatedLikes);
    db.run(
        `INSERT INTO memory (key, value) VALUES ('likes', ?) 
     ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
        [val],
        cb
    );
}

// --- Routes ---

// Serve app
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Create a new conversation
app.post('/api/conversations', (req, res) => {
    db.run(`INSERT INTO conversations (title) VALUES ('New chat')`, [], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ id: this.lastID, title: 'New chat' });
    });
});

// List conversations
app.get('/api/conversations', (req, res) => {
    db.all(`SELECT id, title, created_at FROM conversations ORDER BY id DESC`, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// Get messages for a conversation
app.get('/api/conversations/:id/messages', (req, res) => {
    const id = req.params.id;
    db.all(
        `SELECT id, role, content, created_at FROM messages 
     WHERE conversation_id = ? ORDER BY id ASC`,
        [id],
        (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json(rows);
        }
    );
});

// Send a message → get Sera reply
app.post('/api/chat', (req, res) => {
    const { conversationId, message } = req.body;
    if (!conversationId || !message) {
        return res.status(400).json({ error: 'conversationId and message are required' });
    }

    db.run(
        `INSERT INTO messages (conversation_id, role, content) VALUES (?, 'user', ?)`,
        [conversationId, message],
        function (err) {
            if (err) return res.status(500).json({ error: err.message });

            getMemory(async (memErr, memory) => {
                if (memErr) return res.status(500).json({ error: memErr.message });

                const replyText = await seraBrain({ text: message, memory });

                db.run(
                    `INSERT INTO messages (conversation_id, role, content) VALUES (?, 'assistant', ?)`,
                    [conversationId, replyText],
                    function (err2) {
                        if (err2) return res.status(500).json({ error: err2.message });
                        db.get(
                            `SELECT COUNT(*) as c FROM messages WHERE conversation_id = ? AND role='user'`,
                            [conversationId],
                            (cntErr, row) => {
                                if (!cntErr && row && row.c === 1) {
                                    db.run(
                                        `UPDATE conversations SET title = ? WHERE id = ?`,
                                        [generateTitleFromFirstMessage(message), conversationId]
                                    );
                                }
                                res.json({ reply: replyText });
                            }
                        );
                    }
                );
            });
        }
    );
});

// Optional: rename conversation title
app.post('/api/conversations/:id/title', (req, res) => {
    const { title } = req.body;
    const id = req.params.id;
    db.run(`UPDATE conversations SET title = ? WHERE id = ?`, [title || 'New chat', id], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ ok: true });
    });
});

// NEW: delete conversation (and messages via cascade)
app.delete('/api/conversations/:id', (req, res) => {
    const id = req.params.id;
    db.run(`DELETE FROM conversations WHERE id = ?`, [id], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        // rows affected available as this.changes in sqlite3, but not necessary to return
        res.json({ ok: true });
    });
});

// Start
app.listen(PORT, () => {
    console.log(`🚀 Sera is running at http://localhost:${PORT}`);
});
