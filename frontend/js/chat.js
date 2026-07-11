/* ======================================
   AI NEXUS — CHAT
   Rendering messages, sending them to the backend, and the
   local "new chat" history kept in the browser as a cache.
====================================== */

const chatBox = document.getElementById("chat-box");
const messageInput = document.getElementById("message");
const sendBtn = document.getElementById("sendBtn");
const clearBtn = document.getElementById("clearBtn");

const chatFileInput = document.getElementById("chatFileInput");
const chatAttachBtn = document.getElementById("chatAttachBtn");
const chatFilePreviews = document.getElementById("chatFilePreviews");

let attachedFiles = [];

const VISION_MODELS = new Set(["google/gemini-2.5-flash", "openai/gpt-4o-mini", "openai/gpt-4o"]);
const DEFAULT_VISION_MODEL = "google/gemini-2.5-flash";

// Small monoline icons (ChatGPT/Claude-style) for the message action buttons.
const ICONS = {
    copy: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`,
    check: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`,
    retry: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"></polyline><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path></svg>`,
    edit: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>`
};

function fileIsImage(file) {
    const ext = file.name.split(".").pop().toLowerCase();
    return file.type.startsWith("image/") || ["jpg", "jpeg", "png", "webp", "gif", "bmp"].includes(ext);
}

function ensureVisionModelForAttachments(files) {
    if (!files.some(fileIsImage)) return;

    const current = localStorage.getItem("selectedModel") || "deepseek/deepseek-chat-v3-0324";
    if (VISION_MODELS.has(current)) return;

    localStorage.setItem("selectedModel", DEFAULT_VISION_MODEL);
    const modelSelect = document.getElementById("modelSelect");
    if (modelSelect) modelSelect.value = DEFAULT_VISION_MODEL;
}

// Shared app-wide state other modules (memory.js, ui.js) also read/write.
const AppState = {
    _currentConversationId: localStorage.getItem("currentConversationId") || null,
    get currentConversationId() {
        if (this._currentConversationId === "null" || this._currentConversationId === "undefined" || !this._currentConversationId) {
            return null;
        }
        return parseInt(this._currentConversationId);
    },
    set currentConversationId(val) {
        this._currentConversationId = val;
        localStorage.setItem("currentConversationId", val);
    }
};

let chatHistory = JSON.parse(localStorage.getItem("chatHistory")) || [];

marked.setOptions({ breaks: true, gfm: true });

function formatMessage(text) {
    return marked.parse(text);
}

function escapeHtml(str) {
    if (!str) return "";
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
}

function saveHistory() {
    localStorage.setItem("chatHistory", JSON.stringify(chatHistory));
}

function currentTime() {
    return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function scrollBottom() {
    chatBox.scrollTop = chatBox.scrollHeight;
}

function addMessage(text, sender, save = true, files = null, messageId = null) {
    const message = document.createElement("div");
    message.className = `message ${sender}`;
    if (messageId) message.dataset.messageId = messageId;

    const avatar = sender === "bot" ? "🤖" : "👤";

    let attachmentsHtml = "";
    if (files && files.length > 0) {
        attachmentsHtml = `<div class="message-attachments">`;
        files.forEach((f) => {
            const ext = f.filename.split('.').pop().toLowerCase();
            const downloadUrl = Api.fileDownloadUrl(f.id);
            
            const isImage = f.content_type?.startsWith("image/") || ["jpg", "jpeg", "png", "webp", "gif"].includes(ext);
            const isVideo = f.content_type?.startsWith("video/") || ["mp4", "webm", "ogg", "mov"].includes(ext);
            
            if (isImage) {
                attachmentsHtml += `
                    <a href="${downloadUrl}" target="_blank" class="attachment-item image-attachment">
                        <img src="${downloadUrl}" alt="${escapeHtml(f.filename)}" title="${escapeHtml(f.filename)}">
                    </a>
                `;
            } else if (isVideo) {
                attachmentsHtml += `
                    <div class="attachment-item video-attachment">
                        <video src="${downloadUrl}" controls preload="metadata"></video>
                    </div>
                `;
            } else {
                let icon = "📄";
                if (ext === "pdf") icon = "📕";
                else if (["doc", "docx"].includes(ext)) icon = "📘";
                else if (["xls", "xlsx", "csv"].includes(ext)) icon = "📗";
                else if (["zip", "rar", "tar", "gz"].includes(ext)) icon = "📦";
                else if (["mp3", "wav", "ogg", "m4a"].includes(ext)) icon = "🎵";
                
                attachmentsHtml += `
                    <a href="${downloadUrl}" target="_blank" class="attachment-item">
                        <span class="attachment-icon">${icon}</span>
                        <span class="attachment-name">${escapeHtml(f.filename)}</span>
                    </a>
                `;
            }
        });
        attachmentsHtml += `</div>`;
    }

    const canEdit = sender === "user" && !!messageId;
    const canRetry = sender === "bot" && !!messageId;

    message.innerHTML = `
        <div class="avatar">${avatar}</div>
        <div class="content">
            <div class="bubble">
                ${formatMessage(text)}
                ${attachmentsHtml}
            </div>
            <div class="message-footer">
                <div class="time">${currentTime()}</div>
                <div class="msg-actions">
                    <button class="icon-btn copy-btn" title="Copy">${ICONS.copy}</button>
                    ${canEdit ? `<button class="icon-btn edit-btn" title="Edit message">${ICONS.edit}</button>` : ""}
                    ${canRetry ? `<button class="icon-btn retry-btn" title="Retry">${ICONS.retry}</button>` : ""}
                </div>
            </div>
        </div>
    `;

    chatBox.appendChild(message);

    if (window.hljs) {
        message.querySelectorAll("pre code").forEach((block) => hljs.highlightElement(block));
    }

    // Copy — icon-only, matches the minimal style ChatGPT/Claude use.
    const copyBtn = message.querySelector(".copy-btn");
    copyBtn.addEventListener("click", () => {
        const code = message.querySelector("pre code");
        navigator.clipboard.writeText(code ? code.innerText : text);
        copyBtn.innerHTML = ICONS.check;
        copyBtn.classList.add("copied");
        setTimeout(() => {
            copyBtn.innerHTML = ICONS.copy;
            copyBtn.classList.remove("copied");
        }, 1500);
    });

    if (canEdit) {
        message.querySelector(".edit-btn").addEventListener("click", () => {
            startEditMessage(message, messageId, text);
        });
    }

    if (canRetry) {
        message.querySelector(".retry-btn").addEventListener("click", () => {
            retryLastResponse(message, messageId);
        });
    }

    scrollBottom();

    if (sender === "bot") updateRetryButtonVisibility();

    if (save) {
        chatHistory.push({ sender, text, files, id: messageId });
        saveHistory();
    }

    return message;
}

// Retry only ever regenerates the most recent bot reply (that's all the
// backend supports), so only the last bot bubble gets a working retry
// button — showing it on older ones would silently retry the wrong turn.
function updateRetryButtonVisibility() {
    const botMessages = chatBox.querySelectorAll(".message.bot:not(#typing)");
    botMessages.forEach((el, idx) => {
        const btn = el.querySelector(".retry-btn");
        if (!btn) return;
        btn.style.display = idx === botMessages.length - 1 ? "" : "none";
    });
}

/* ---------- Edit (user messages) ---------- */

function startEditMessage(messageEl, messageId, currentText) {
    const bubble = messageEl.querySelector(".bubble");
    const original = bubble.innerHTML;

    bubble.innerHTML = `
        <textarea class="edit-textarea">${escapeHtml(currentText)}</textarea>
        <div class="edit-actions">
            <button class="edit-cancel-btn">Cancel</button>
            <button class="edit-save-btn">Save &amp; submit</button>
        </div>
    `;

    const textarea = bubble.querySelector(".edit-textarea");
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);

    bubble.querySelector(".edit-cancel-btn").addEventListener("click", () => {
        bubble.innerHTML = original;
    });

    const saveBtn = bubble.querySelector(".edit-save-btn");
    saveBtn.addEventListener("click", () => {
        const newText = textarea.value.trim();
        if (!newText) return;
        saveBtn.disabled = true;
        saveBtn.textContent = "Sending…";
        submitEdit(messageId, newText);
    });
}

async function submitEdit(messageId, newText) {
    if (!AppState.currentConversationId) return;

    try {
        const selectedModel = localStorage.getItem("selectedModel") || "deepseek/deepseek-chat-v3-0324";
        const data = await Api.editMessage(messageId, AppState.currentConversationId, newText, selectedModel);

        const idx = chatHistory.findIndex((m) => m.id === messageId);
        if (idx !== -1) chatHistory = chatHistory.slice(0, idx);
        chatHistory.push({ sender: "user", text: newText, files: null, id: data.user_message_id });
        chatHistory.push({ sender: "bot", text: data.reply, files: null, id: data.bot_message_id });
        saveHistory();

        rerenderChat();

        if (typeof Voice !== "undefined") Voice.speak(data.reply);
    } catch (error) {
        console.error("Edit failed:", error);
        alert(`Couldn't save that edit: ${error.message}`);
        rerenderChat();
    }
}

/* ---------- Retry (bot messages) ---------- */

async function retryLastResponse(messageEl, messageId) {
    if (!AppState.currentConversationId) return;

    const retryBtn = messageEl.querySelector(".retry-btn");
    if (retryBtn) {
        retryBtn.disabled = true;
    }

    try {
        const selectedModel = localStorage.getItem("selectedModel") || "deepseek/deepseek-chat-v3-0324";
        const data = await Api.retryMessage(AppState.currentConversationId, selectedModel);

        if (chatHistory.length > 0 && chatHistory[chatHistory.length - 1].sender === "bot") {
            chatHistory.pop();
        }
        chatHistory.push({ sender: "bot", text: data.reply, files: null, id: data.bot_message_id });
        saveHistory();

        rerenderChat();

        if (typeof Voice !== "undefined") Voice.speak(data.reply);
    } catch (error) {
        console.error("Retry failed:", error);
        alert(`Couldn't regenerate that reply: ${error.message}`);
        if (retryBtn) {
            retryBtn.disabled = false;
        }
    }
}

function rerenderChat() {
    chatBox.innerHTML = "";
    chatHistory.forEach((m) => addMessage(m.text, m.sender, false, m.files, m.id));
    updateRetryButtonVisibility();
}

function showTyping() {
    const typing = document.createElement("div");
    typing.className = "message bot";
    typing.id = "typing";
    typing.innerHTML = `
        <div class="avatar">🤖</div>
        <div class="bubble typing-bubble">
            <div class="dot"></div>
            <div class="dot"></div>
            <div class="dot"></div>
        </div>
    `;
    chatBox.appendChild(typing);
    scrollBottom();
}

function hideTyping() {
    const typing = document.getElementById("typing");
    if (typing) typing.remove();
}

async function sendMessage() {
    const text = messageInput.value.trim();
    if (text === "" && attachedFiles.length === 0) return;

    // Save attached files and reset input
    const filesToSend = [...attachedFiles];
    attachedFiles = [];
    renderFilePreviews();

    // Disable input buttons
    sendBtn.disabled = true;
    sendBtn.innerHTML = "⏳";
    if (chatAttachBtn) chatAttachBtn.disabled = true;

    const fileIds = [];
    const uploadedFilesMeta = [];

    // Upload any attached files first
    if (filesToSend.length > 0) {
        for (let file of filesToSend) {
            try {
                const res = await Api.uploadFile(file);
                fileIds.push(res.id);
                uploadedFilesMeta.push(res);
            } catch (err) {
                console.error("Attachment upload failed:", err);
                alert(`Upload failed for "${file.name}": ${err.message}`);
                // Re-enable input UI
                sendBtn.disabled = false;
                sendBtn.innerHTML = "➤";
                if (chatAttachBtn) chatAttachBtn.disabled = false;
                return;
            }
        }
    }

    const userMessageEl = addMessage(text, "user", true, uploadedFilesMeta);
    messageInput.value = "";
    messageInput.focus();
    showTyping();

    try {
        ensureVisionModelForAttachments(filesToSend);
        const selectedModel = localStorage.getItem("selectedModel") || "deepseek/deepseek-chat-v3-0324";
        const data = await Api.sendMessage(text, AppState.currentConversationId, selectedModel, fileIds);

        hideTyping();
        sendBtn.disabled = false;
        sendBtn.innerHTML = "➤";
        if (chatAttachBtn) chatAttachBtn.disabled = false;

        if (!data.reply) {
            throw new Error("No 'reply' received from backend.");
        }

        if (data.conversation_id) {
            AppState.currentConversationId = data.conversation_id;
            if (typeof Memory !== "undefined") {
                Memory.refreshList();
            }
        }

        // The user message was rendered optimistically before we had its
        // real id — now that it's back, make it editable and remember the
        // id in the local cache too.
        attachEditCapability(userMessageEl, data.user_message_id, text);
        const lastEntry = chatHistory[chatHistory.length - 1];
        if (lastEntry) lastEntry.id = data.user_message_id;
        saveHistory();

        addMessage(data.reply, "bot", true, null, data.bot_message_id);
        
        if (typeof Voice !== "undefined") {
            Voice.speak(data.reply);
        }
    } catch (error) {
        hideTyping();
        sendBtn.disabled = false;
        sendBtn.innerHTML = "➤";
        if (chatAttachBtn) chatAttachBtn.disabled = false;

        addMessage("⚠️ Sorry, something went wrong while contacting the AI.", "bot");
        console.error("Frontend Error:", error);
    }
}

function attachEditCapability(messageEl, messageId, text) {
    if (!messageEl || !messageId) return;
    messageEl.dataset.messageId = messageId;

    const actions = messageEl.querySelector(".msg-actions");
    if (!actions || actions.querySelector(".edit-btn")) return;

    const editBtn = document.createElement("button");
    editBtn.className = "icon-btn edit-btn";
    editBtn.title = "Edit message";
    editBtn.innerHTML = ICONS.edit;
    editBtn.addEventListener("click", () => startEditMessage(messageEl, messageId, text));
    actions.appendChild(editBtn);
}

function renderFilePreviews() {
    if (!chatFilePreviews) return;

    if (attachedFiles.length === 0) {
        chatFilePreviews.classList.add("hidden");
        chatFilePreviews.innerHTML = "";
        return;
    }

    chatFilePreviews.classList.remove("hidden");
    chatFilePreviews.innerHTML = "";

    attachedFiles.forEach((file, index) => {
        const card = document.createElement("div");
        card.className = "chat-preview-card";

        const ext = file.name.split('.').pop().toLowerCase();
        const isImage = file.type.startsWith("image/") || ["jpg", "jpeg", "png", "webp", "gif"].includes(ext);

        if (isImage) {
            const img = document.createElement("img");
            img.src = URL.createObjectURL(file);
            img.onload = () => {
                URL.revokeObjectURL(img.src);
            };
            card.appendChild(img);
        } else {
            const iconEl = document.createElement("span");
            iconEl.className = "chat-preview-icon";
            let icon = "📄";
            if (file.type.startsWith("video/") || ["mp4", "webm", "ogg", "mov"].includes(ext)) icon = "🎥";
            else if (file.type.startsWith("audio/") || ["mp3", "wav", "m4a"].includes(ext)) icon = "🎵";
            else if (ext === "pdf") icon = "📕";
            else if (["doc", "docx"].includes(ext)) icon = "📘";
            else if (["xls", "xlsx", "csv"].includes(ext)) icon = "📗";
            else if (["zip", "rar"].includes(ext)) icon = "📦";
            
            iconEl.textContent = icon;
            card.appendChild(iconEl);

            const nameEl = document.createElement("span");
            nameEl.className = "chat-preview-name";
            nameEl.textContent = file.name;
            card.appendChild(nameEl);
        }

        const removeBtn = document.createElement("button");
        removeBtn.className = "chat-preview-remove";
        removeBtn.innerHTML = "×";
        removeBtn.addEventListener("click", () => {
            attachedFiles.splice(index, 1);
            renderFilePreviews();
        });
        card.appendChild(removeBtn);

        chatFilePreviews.appendChild(card);
    });
}

if (chatAttachBtn && chatFileInput) {
    chatAttachBtn.addEventListener("click", () => {
        chatFileInput.click();
    });

    chatFileInput.addEventListener("change", () => {
        const newFiles = Array.from(chatFileInput.files);
        if (newFiles.length > 0) {
            attachedFiles = attachedFiles.concat(newFiles);
            ensureVisionModelForAttachments(attachedFiles);
            renderFilePreviews();
        }
        chatFileInput.value = ""; // Reset file input
    });
}

function startNewChat(showWelcome = true) {
    chatHistory = [];
    AppState.currentConversationId = null;
    localStorage.removeItem("chatHistory");
    chatBox.innerHTML = "";

    if (showWelcome) {
        addMessage(
            "👋 Welcome to AI Nexus 2.0.<br><br>I'm your intelligent AI assistant.<br><br>Ask me anything about Programming, AI, SQL, Python, Java, or General Knowledge.",
            "bot",
            false
        );
    }

    messageInput.focus();
}

sendBtn.addEventListener("click", sendMessage);

messageInput.addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
        event.preventDefault();
        sendMessage();
    }
});

clearBtn.addEventListener("click", function () {
    if (!confirm("Start a new chat?")) return;
    startNewChat();
});
