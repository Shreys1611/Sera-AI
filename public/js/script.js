document.addEventListener('DOMContentLoaded', () => {
    /* ------------------- Short helper selectors ------------------- */
    const $ = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => Array.from((root || document).querySelectorAll(sel));

    /* ------------------- DOM refs (match your index.html) ------------------- */
    const canvasParticles = $('#bg-particles');
    const splash = $('#splash-screen');
    const app = $('#app');

    const splashHeartPath = $('.splash-heart path');

    const convoListEl = $('#convoList');   // sidebar list container (titles only)
    const newChatBtn = $('#newChatBtn');   // New Chat button

    const chatMessagesEl = $('#chatMessages'); // messages container (main)
    let composerForm = $('#composer'); // form
    let composerInput = $('#userInput'); // input or textarea
    const sendBtn = $('#sendBtn');

    const sidebar = $('.sidebar');
    const sidebarToggle = $('#sidebarToggle');
    const sidebarCollapsed = $('#sidebarCollapsed');
    const collapsedExpandBtn = $('#collapsedExpandBtn');
    const collapsedNewChatBtn = $('#collapsedNewChatBtn');

    // Topbar controls (optional)
    const chatTitleEl = $('#chatTitle');
    const chatOptionsBtn = $('#chatOptionsBtn');
    const chatOptionsMenu = $('#chatOptionsMenu');
    const renameChatBtn = $('#renameChatBtn');
    const deleteChatBtn = $('#deleteChatBtn');

    // Modals (optional)
    const renameModal = $('#renameModal');
    const renameInput = $('#renameInput');
    const renameSaveBtn = $('#renameSave');
    const renameCancelBtn = $('#renameCancel');
    const deleteModal = $('#deleteModal');
    const deleteConfirmBtn = $('#deleteConfirm');
    const deleteCancelBtn = $('#deleteCancel');

    /* ------------------- Runtime state ------------------- */
    let currentConversationId = null;
    let sending = false;
    let serverAvailable = false;
    let stopParticlesFn = null;
    const draftsKeyPrefix = 'sera_draft_';
    const localStoreKey = 'sera_local_conversations_v1';
    let offlineNotified = false; // show "offline" snackbar only once
    let sidebarIsCollapsed = false;

    /* ================= Data Adapter (server first, else localStorage) ================= */
    // Server adapter
    const serverAdapter = {
        async listConvos() {
            const res = await fetch('/api/conversations', { cache: 'no-store' });
            if (!res.ok) throw new Error('server list failed');
            return res.json();
        },
        async createConvo() {
            const res = await fetch('/api/conversations', { method: 'POST' });
            if (!res.ok) throw new Error('server create failed');
            return res.json();
        },
        async getMessages(id) {
            const res = await fetch(`/api/conversations/${id}/messages`, { cache: 'no-store' });
            if (!res.ok) throw new Error('server messages failed');
            return res.json();
        },
        async sendMessage(conversationId, text) {
            const res = await fetch('/api/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ conversationId, message: text })
            });
            if (!res.ok) throw new Error('server chat failed');
            return res.json(); // { reply: "..." }
        },
        async rename(conversationId, title) {
            const res = await fetch(`/api/conversations/${conversationId}/title`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title })
            });
            if (!res.ok) throw new Error('rename failed');
            return res.json();
        },
        async delete(conversationId) {
            const res = await fetch(`/api/conversations/${conversationId}`, { method: 'DELETE' });
            if (!res.ok) throw new Error('delete failed');
            return res.json();
        }
    };

    // Local adapter: stores everything in localStorage under localStoreKey
    const localAdapter = {
        _read() {
            const raw = localStorage.getItem(localStoreKey);
            if (!raw) return [];
            try { return JSON.parse(raw) || []; } catch { return []; }
        },
        _write(data) {
            localStorage.setItem(localStoreKey, JSON.stringify(data || []));
        },
        async listConvos() {
            return this._read().map(c => ({ id: c.id, title: c.title, created_at: c.created_at }));
        },
        async createConvo() {
            const convos = this._read();
            const id = Date.now().toString();
            const newC = { id, title: 'New chat', created_at: new Date().toISOString(), messages: [] };
            convos.unshift(newC);
            this._write(convos);
            return { id, title: newC.title };
        },
        async getMessages(id) {
            const convos = this._read();
            const c = convos.find(x => x.id === String(id));
            return (c && c.messages) ? c.messages.map(m => ({ role: m.role, content: m.content, created_at: m.created_at })) : [];
        },
        async sendMessage(conversationId, text) {
            const convos = this._read();
            let c = convos.find(x => x.id === String(conversationId));
            if (!c) {
                // create if missing (helps when falling back from server mid-chat)
                const id = conversationId || Date.now().toString();
                c = { id, title: 'New chat', created_at: new Date().toISOString(), messages: [] };
                convos.unshift(c);
            }
            const userMsg = { role: 'user', content: text, created_at: new Date().toISOString() };
            c.messages.push(userMsg);

            // local "Sera" brain (simple)
            const replyText = localBrainReply(text);
            const assistantMsg = { role: 'assistant', content: replyText, created_at: new Date().toISOString() };
            c.messages.push(assistantMsg);

            // save and return reply
            this._write(convos);
            return { reply: replyText };
        },
        async rename(conversationId, title) {
            const convos = this._read();
            const c = convos.find(x => x.id === String(conversationId));
            if (c) { c.title = title; this._write(convos); }
            return { ok: true };
        },
        async delete(conversationId) {
            let convos = this._read();
            convos = convos.filter(x => x.id !== String(conversationId));
            this._write(convos);
            return { ok: true };
        }
    };

    // Simple local "Sera" brain used when offline/localAdapter is active.
    function localBrainReply(text) {
        const lower = (text || '').toLowerCase();
        if (/(^|\s)(hi|hello|hey|hiya|yo)\b/i.test(lower)) return "Hey — I'm Sera! What are you in the mood for?";
        if (lower.includes('surprise me')) {
            const arr = [
                "Tiny idea: take 60 seconds to stare out a window and breathe.",
                "Quick tip: stand up, stretch your shoulders and roll your neck.",
                "You deserve a compliment: you show up. That's enough today."
            ];
            return arr[Math.floor(Math.random() * arr.length)];
        }
        if (lower.includes('remember that i like')) {
            const like = text.split(/remember that i like/i)[1]?.trim();
            if (like) {
                const k = 'sera_mem';
                const memRaw = localStorage.getItem(k);
                const mem = memRaw ? JSON.parse(memRaw) : { likes: [] };
                if (!mem.likes.includes(like)) mem.likes.push(like);
                localStorage.setItem(k, JSON.stringify(mem));
                return `Got it — I'll remember you like "${like}". 💜`;
            }
        }
        return "Got it — tell me more, or say 'surprise me' for something fun.";
    }

    // Choose adapter at runtime: try server first
    let adapter = localAdapter; // default
    async function detectServer() {
        try {
            const res = await fetch('/api/conversations', { method: 'GET', cache: 'no-store' });
            if (res.ok) {
                serverAvailable = true;
                adapter = serverAdapter;
            } else {
                serverAvailable = false;
                adapter = localAdapter;
            }
        } catch {
            serverAvailable = false;
            adapter = localAdapter;
        }
    }

    /* ==================== UI helpers ==================== */

    // Create message element
    function appendMessageToUI(text, who = 'bot') {
        if (!chatMessagesEl) return;
        const wrap = document.createElement('div');
        wrap.className = `message ${who === 'user' ? 'user' : 'bot'}`;
        wrap.textContent = text;
        chatMessagesEl.appendChild(wrap);
        chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
        return wrap;
    }

    function createTypingIndicator() {
        if (!chatMessagesEl) return null;
        const el = document.createElement('div');
        el.className = 'message bot typing-dots';
        el.innerHTML = '<span class="dot dot1"></span><span class="dot dot2"></span><span class="dot dot3"></span><span class="typing-label">Sera is typing…</span>';
        chatMessagesEl.appendChild(el);
        chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
        return el;
    }

    // Snackbar (undo delete)
    function showSnackbar(message, actionText, actionHandler, timeout = 6000) {
        const sn = document.createElement('div');
        sn.className = 'sera-snackbar';
        sn.innerHTML = `<span class="sn-label">${message}</span>`;
        if (actionText && actionHandler) {
            const btn = document.createElement('button');
            btn.className = 'sn-action';
            btn.textContent = actionText;
            btn.addEventListener('click', () => {
                actionHandler();
                if (sn.parentNode) sn.parentNode.removeChild(sn);
            });
            sn.appendChild(btn);
        }
        document.body.appendChild(sn);
        const tid = setTimeout(() => {
            if (sn.parentNode) sn.parentNode.removeChild(sn);
            clearTimeout(tid);
        }, timeout);
    }

    function scrollChatToBottom() {
        if (!chatMessagesEl) return;
        chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
    }

    /* ==================== Conversation UI & Flow ==================== */

    async function loadConversations() {
        try {
            const list = await adapter.listConvos();
            renderConvoList(list || []);
            // auto select first if nothing selected
            if (!currentConversationId && list && list.length) {
                await selectConversation(list[0].id);
            } else if (!currentConversationId) {
                // nothing exists: create one
                const created = await adapter.createConvo();
                await loadConversations(); // refresh
                if (created && created.id) await selectConversation(created.id);
            }
        } catch (e) {
            console.error('loadConversations error', e);
            // fallback: if adapter is server and fails, switch to local and retry once
            if (adapter === serverAdapter) {
                adapter = localAdapter;
                serverAvailable = false;
                await loadConversations();
            }
        }
    }

    function renderConvoList(list = []) {
        if (!convoListEl) return;
        convoListEl.innerHTML = '';
        if (!list.length) {
            convoListEl.innerHTML = `<div class="empty">No conversations yet</div>`;
            return;
        }
        list.forEach(item => {
            const btn = document.createElement('button');
            btn.className = 'conv-item';
            btn.textContent = item.title || 'New chat'; // TITLES ONLY (no previews)
            btn.dataset.id = item.id;
            if (String(item.id) === String(currentConversationId)) btn.classList.add('active');
            btn.addEventListener('click', () => selectConversation(item.id));
            // right-click context menu (quick rename/delete)
            btn.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                showContextMenuForConv(e.clientX, e.clientY, item.id);
            });
            convoListEl.appendChild(btn);
        });
    }

    function showContextMenuForConv(x, y, convoId) {
        const menu = document.createElement('div');
        menu.className = 'conv-context-menu';
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;
        menu.innerHTML = `
      <button data-action="rename">Rename</button>
      <button data-action="delete" class="danger">Delete</button>
    `;
        document.body.appendChild(menu);

        menu.addEventListener('click', async (ev) => {
            const target = ev.target;
            if (!target) return;
            const act = target.getAttribute('data-action');
            if (act === 'rename') {
                openRenameInline(convoId);
            } else if (act === 'delete') {
                await handleDeleteConversation(convoId);
            }
            menu.remove();
        });

        const rm = () => { if (menu.parentNode) menu.parentNode.removeChild(menu); document.removeEventListener('click', rm); };
        setTimeout(() => document.addEventListener('click', rm), 10);
    }

    async function selectConversation(convoId) {
        try {
            currentConversationId = convoId;
            $$('.conv-item').forEach(b => b.classList.toggle('active', String(b.dataset.id) === String(convoId)));
            // update title in topbar
            if (chatTitleEl) {
                const btn = $(`.conv-item[data-id="${convoId}"]`);
                chatTitleEl.textContent = btn ? btn.textContent : 'Conversation';
            }

            // clear messages and load
            if (chatMessagesEl) chatMessagesEl.innerHTML = '';

            const msgs = await adapter.getMessages(convoId);
            msgs.forEach(m => {
                if (m.role === 'user') appendMessageToUI(m.content, 'user');
                else appendMessageToUI(m.content, 'bot');
            });

            // load draft if exists
            const draftKey = draftsKeyPrefix + convoId;
            const draft = localStorage.getItem(draftKey);
            if (composerInput) {
                composerInput.value = draft || '';
                composerInput.style.height = 'auto'; // Reset height
            }
            scrollChatToBottom();
        } catch (e) {
            console.error('selectConversation', e);
        }
    }

    async function createNewConversation() {
        try {
            const created = await adapter.createConvo();
            await loadConversations();
            if (created && created.id) {
                await selectConversation(created.id);
            } else {
                const list = await adapter.listConvos();
                if (list && list.length) await selectConversation(list[0].id);
            }
        } catch (e) {
            console.error('createNewConversation', e);
        }
    }

    /* ------------------- Send flow with typing delay & fallback ------------------- */

    async function handleSendMessage() {
        if (!composerInput || sending) return;
        const text = (composerInput.value || '').trim();
        if (!text) return;

        // ensure conversation exists
        if (!currentConversationId) {
            await createNewConversation();
            const list = await adapter.listConvos();
            if (list && list.length) currentConversationId = list[0].id;
        }

        // append user message locally
        appendMessageToUI(text, 'user');
        // clear input and clear draft
        composerInput.value = '';
        if (currentConversationId) localStorage.removeItem(draftsKeyPrefix + currentConversationId);

        // show typing indicator
        const typingEl = createTypingIndicator();

        // disable UI
        sending = true;
        setComposerDisabled(true);

        const start = performance.now();
        try {
            // try server/local (current adapter)
            let res = null;
            try {
                res = await adapter.sendMessage(currentConversationId, text);
            } catch (err) {
                // If server failed, fall back to local once
                if (adapter === serverAdapter) {
                    adapter = localAdapter;
                    serverAvailable = false;
                    if (!offlineNotified) {
                        showSnackbar('Offline mode enabled — using local memory.', null, null, 3500);
                        offlineNotified = true;
                    }
                    // send again via local
                    res = await adapter.sendMessage(currentConversationId, text);
                    await loadConversations();
                } else {
                    throw err; // local also failed
                }
            }

            const elapsed = performance.now() - start;
            const wait = Math.max(0, 900 - elapsed); // guarantee ~900ms min
            setTimeout(() => {
                if (typingEl && typingEl.parentNode) typingEl.parentNode.removeChild(typingEl);
                const replyText = res && res.reply ? res.reply : "…";
                appendMessageToUI(replyText, 'bot');

                // after sending, refresh conversation names (server may rename)
                adapter.listConvos().then(list => {
                    renderConvoList(list || []);
                    $$('.conv-item').forEach(b => b.classList.toggle('active', String(b.dataset.id) === String(currentConversationId)));
                    scrollChatToBottom();
                }).catch(() => { /* ignore */ });

                sending = false;
                setComposerDisabled(false);
            }, wait);
        } catch (err) {
            console.error('handleSendMessage error', err);
            if (typingEl && typingEl.parentNode) typingEl.parentNode.removeChild(typingEl);
            appendMessageToUI("Sorry — couldn't reach Sera right now.", 'bot');
            sending = false;
            setComposerDisabled(false);
        }
    }

    function setComposerDisabled(dis) {
        if (composerInput) composerInput.disabled = !!dis;
        if (sendBtn) sendBtn.disabled = !!dis;
    }

    /* ------------------- Rename & Delete (with Undo for local) ------------------- */

    // Inline rename: replace sidebar title with input
    function openRenameInline(convoId) {
        const btn = $(`.conv-item[data-id="${convoId}"]`);
        if (!btn) return;
        const old = btn.textContent;
        const input = document.createElement('input');
        input.type = 'text';
        input.value = old;
        input.className = 'conv-inline-input';
        btn.textContent = '';
        btn.appendChild(input);
        input.focus();
        input.select();

        function finish(newVal) {
            const title = (newVal || '').trim() || 'New chat';
            // restore UI
            btn.removeChild(input);
            btn.textContent = title;
            // call adapter
            adapter.rename(convoId, title).catch(e => console.error('rename failed', e));
            // update topbar if renaming current
            if (String(convoId) === String(currentConversationId) && chatTitleEl) chatTitleEl.textContent = title;
        }

        input.addEventListener('blur', () => finish(input.value));
        input.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') { ev.preventDefault(); finish(input.value); }
            if (ev.key === 'Escape') { btn.removeChild(input); btn.textContent = old; }
        });
    }

    function setSidebarCollapsed(collapsed) {
        sidebarIsCollapsed = collapsed;
        if (collapsed) {
            if (sidebar) sidebar.classList.add('collapsed');
            if (sidebarCollapsed) sidebarCollapsed.style.display = 'flex';
        } else {
            if (sidebar) sidebar.classList.remove('collapsed');
            if (sidebarCollapsed) sidebarCollapsed.style.display = 'none';
        }
    }

    // Bind collapse/expand buttons
    if (sidebarToggle) {
        sidebarToggle.addEventListener('click', () => setSidebarCollapsed(true));
    }
    if (collapsedExpandBtn) {
        collapsedExpandBtn.addEventListener('click', () => setSidebarCollapsed(false));
    }
    if (collapsedNewChatBtn) {
        collapsedNewChatBtn.addEventListener('click', async () => {
            await createNewConversation();
            //setSidebarCollapsed(false);
        });
    }

    async function handleDeleteConversation(convoId) {
        let backup = null;
        if (adapter === localAdapter) {
            // backup local state
            backup = localStorage.getItem(localStoreKey);
        }

        try {
            await adapter.delete(convoId);
            // refresh UI
            const list = await adapter.listConvos();
            renderConvoList(list || []);
            // if current deleted -> clear messages and pick first
            if (String(convoId) === String(currentConversationId)) {
                if (chatMessagesEl) chatMessagesEl.innerHTML = '';
                currentConversationId = null;
                if (list && list.length) await selectConversation(list[0].id);
            }
            // show undo only for local
            if (adapter === localAdapter) {
                showSnackbar('Conversation deleted', 'Undo', async () => {
                    if (backup) localStorage.setItem(localStoreKey, backup);
                    await loadConversations();
                }, 6000);
            }
        } catch (e) {
            console.error('handleDeleteConversation', e);
            showSnackbar("Couldn't delete conversation");
        }
    }

    /* ------------------- Autosave drafts ------------------- */
    function autosaveDraft(convoId, text) {
        if (!convoId) return;
        localStorage.setItem(draftsKeyPrefix + convoId, text || '');
    }

    /* ------------------- UI wiring ------------------- */
    function ensureTextarea() {
        // If composerInput exists and is <input>, replace with textarea to support Shift+Enter.
        if (!composerInput) return;
        if (composerInput.tagName.toLowerCase() === 'textarea') return;
        const ta = document.createElement('textarea');
        ta.id = composerInput.id;
        ta.placeholder = composerInput.placeholder || '';
        ta.autocomplete = composerInput.autocomplete || 'off';
        ta.className = composerInput.className || '';
        ta.style.cssText = composerInput.style.cssText || '';
        ta.value = composerInput.value || '';
        composerForm.replaceChild(ta, composerInput);
        composerInput = ta;

        // autoresize
        composerInput.addEventListener('input', () => {
            composerInput.style.height = 'auto';
            composerInput.style.height = Math.min(composerInput.scrollHeight, Math.round(window.innerHeight * 0.38)) + 'px';
            // autosave draft
            if (currentConversationId) autosaveDraft(currentConversationId, composerInput.value);
        });

        // key handling: Enter to send (no shift), Shift+Enter newline
        composerInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (composerForm && typeof composerForm.requestSubmit === 'function') composerForm.requestSubmit();
                else handleSendMessage();
            }
        });
    }

    function bindUI() {
        if (composerForm) {
            composerForm.addEventListener('submit', (ev) => {
                ev.preventDefault(); // stop page refresh
                if (sending) return;
                handleSendMessage();
            });
        }

        if (newChatBtn) newChatBtn.addEventListener('click', async () => {
            await createNewConversation();
            const list = await adapter.listConvos();
            if (list && list.length) await selectConversation(list[0].id);
        });

        if (sendBtn) sendBtn.addEventListener('click', (ev) => {
            ev.preventDefault();
            if (sending) return;
            if (composerForm && typeof composerForm.requestSubmit === 'function') composerForm.requestSubmit();
            else handleSendMessage();
        });

        // Topbar options if present (menu, rename modal, delete modal)
        if (chatOptionsBtn && chatOptionsMenu) {
            chatOptionsBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const open = chatOptionsMenu.classList.toggle('show');
                chatOptionsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
            });
            document.addEventListener('click', () => {
                if (chatOptionsMenu) chatOptionsMenu.classList.remove('show');
            });

            if (renameChatBtn && renameModal && renameInput && renameSaveBtn && renameCancelBtn) {
                renameChatBtn.addEventListener('click', () => {
                    chatOptionsMenu.classList.remove('show');
                    renameModal.classList.add('show');
                    renameModal.setAttribute('aria-hidden', 'false');
                    renameInput.value = chatTitleEl ? chatTitleEl.textContent : '';
                    renameInput.focus();
                });
                renameSaveBtn.addEventListener('click', async () => {
                    const newTitle = (renameInput.value || '').trim();
                    renameModal.classList.remove('show');
                    if (newTitle && currentConversationId) {
                        await adapter.rename(currentConversationId, newTitle).catch(e => console.error(e));
                        const list = await adapter.listConvos();
                        renderConvoList(list || []);
                        if (chatTitleEl) chatTitleEl.textContent = newTitle;
                    }
                });
                renameCancelBtn.addEventListener('click', () => renameModal.classList.remove('show'));
            }

            if (deleteChatBtn && deleteModal && deleteConfirmBtn && deleteCancelBtn) {
                deleteChatBtn.addEventListener('click', () => {
                    chatOptionsMenu.classList.remove('show');
                    deleteModal.classList.add('show');
                    deleteModal.setAttribute('aria-hidden', 'false');
                });
                deleteConfirmBtn.addEventListener('click', async () => {
                    deleteModal.classList.remove('show');
                    if (currentConversationId) await handleDeleteConversation(currentConversationId);
                });
                deleteCancelBtn.addEventListener('click', () => deleteModal.classList.remove('show'));
            }
        }

        // Inline double-click rename of topbar title
        if (chatTitleEl) {
            chatTitleEl.addEventListener('dblclick', () => {
                if (!currentConversationId) return;
                openRenameInline(currentConversationId);
            });
        }

        // modal overlay click close
        $$('.modal-overlay').forEach(ov => {
            ov.addEventListener('click', (e) => {
                if (e.target === ov) ov.classList.remove('show');
            });
        });

        // keyboard helpers
        window.addEventListener('keydown', (ev) => {
            if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
                ev.preventDefault();
                composerInput && composerInput.focus();
            }
            if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'n') {
                ev.preventDefault();
                createNewConversation();
            }
        });
    }

    /* ------------------- Particles & splash (optional) ------------------- */

    function initParticles() {
        if (!canvasParticles) return () => { };
        const ctx = canvasParticles.getContext('2d');
        let dpr = Math.max(1, window.devicePixelRatio || 1);
        let W = 0, H = 0, particles = [], raf = null;

        function resize() {
            dpr = Math.max(1, window.devicePixelRatio || 1);
            W = canvasParticles.width = Math.floor(window.innerWidth * dpr);
            H = canvasParticles.height = Math.floor(window.innerHeight * dpr);
            canvasParticles.style.width = window.innerWidth + 'px';
            canvasParticles.style.height = window.innerHeight + 'px';
            spawn();
        }
        function spawn() {
            const base = (W * H) / (900 * 900);
            const count = Math.min(140, Math.max(30, Math.floor(base * 80)));
            particles = Array.from({ length: count }, () => ({
                x: Math.random() * W,
                y: Math.random() * H,
                r: (Math.random() * 2.3 + 0.8) * dpr,
                a: Math.random() * Math.PI * 2,
                v: 0.03 + Math.random() * 0.16,
                hue: Math.random() < 0.6 ? 300 + Math.random() * 40 : 330 + Math.random() * 20
            }));
        }
        function step() {
            ctx.clearRect(0, 0, W, H);
            for (const p of particles) {
                p.a += 0.001 + p.v / 100;
                p.x += Math.cos(p.a) * p.v * 1.2;
                p.y += Math.sin(p.a) * p.v;
                if (p.x < -20) p.x = W + 20;
                if (p.x > W + 20) p.x = -20;
                if (p.y < -20) p.y = H + 20;
                if (p.y > H + 20) p.y = -20;
                const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 3);
                glow.addColorStop(0, `hsla(${p.hue},85%,64%,0.95)`);
                glow.addColorStop(1, `hsla(${p.hue},85%,64%,0)`);
                ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 3, 0, Math.PI * 2); ctx.fill();
                ctx.fillStyle = 'rgba(226,155,219,0.88)'; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
            }
            raf = requestAnimationFrame(step);
        }
        resize(); window.addEventListener('resize', resize); step();
        return () => { if (raf) cancelAnimationFrame(raf); window.removeEventListener('resize', resize); };
    }

    function runSplashSequence() {
        return new Promise(resolve => {
            try {
                if (splashHeartPath) {
                    const L = splashHeartPath.getTotalLength();
                    splashHeartPath.style.strokeDasharray = L;
                    splashHeartPath.style.strokeDashoffset = L;
                }
            } catch { }
            const splashHeart = document.querySelector('.splash-heart');
            if (splashHeart) {
                splashHeart.style.animation = 'pulse 1.6s ease-in-out 2';
            }
            if (!window.anime) { setTimeout(() => { if (splash) splash.style.display = 'none'; resolve(); }, 400); return; }
            const tl = anime.timeline({ autoplay: true });
            tl.add({ targets: '.splash-logo', opacity: [0, 1], translateY: [6, 0], duration: 500, easing: 'easeOutQuad' })
                .add({ targets: '.sera-name', opacity: [0, 1], translateY: [8, 0], duration: 480, easing: 'easeOutQuad' }, '-=300')
                .add({ targets: '.splash-heart', opacity: [0, 1], duration: 80 }, '-=280')
                .add({ targets: '.splash-heart path', strokeDashoffset: [anime.setDashoffset, 0], duration: 900, easing: 'easeInOutSine' }, '-=200')
                .add({
                    targets: '#splash-screen', opacity: [1, 0], duration: 450, delay: 600, easing: 'easeInOutQuad',
                    complete: () => { if (splash) splash.style.display = 'none'; resolve(); }
                });
        });
    }

    function revealAppAndBrand() {
        if (app) {
            app.style.display = 'flex';
            if (window.anime) anime({ targets: '#app', opacity: [0, 1], translateY: [6, 0], duration: 500, easing: 'easeOutQuad' });
            else app.style.opacity = '1';
        }
        const brand = $('.brand');
        if (brand && window.anime) anime({ targets: '.brand', opacity: [0, 1], translateY: [-6, 0], duration: 500, delay: 100, easing: 'easeOutQuad' });
    }

    /* ------------------- Boot ------------------- */
    (async () => {
        await detectServer();

        // particles + splash (optional)
        stopParticlesFn = initParticles();
        try { await runSplashSequence(); } catch (e) { console.warn('splash error', e); }

        revealAppAndBrand();

        // ensure composer exists
        composerForm = composerForm || $('#composer');
        composerInput = composerInput || $('#userInput');

        // if composerInput missing, create it (failsafe)
        if (!composerInput && composerForm) {
            const ta = document.createElement('textarea');
            ta.id = 'userInput';
            ta.placeholder = 'Type your message...';
            ta.rows = 2;
            composerForm.insertBefore(ta, composerForm.firstChild);
            composerInput = ta;
        }

        ensureTextarea();
        bindUI();
        await loadConversations();
        if (composerInput) composerInput.focus();
    })();
});
