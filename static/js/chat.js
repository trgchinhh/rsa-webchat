(() => {
  const currentUserId = Number(document.body.dataset.userId);
  const socketAvailable = typeof io !== "undefined";
  const socket = socketAvailable
    ? io()
    : { connected: false, on: () => {}, emit: () => {} };

  let me = null;
  let users = [];
  let activePeerId = null;
  let typingUsers = new Set();
  let unreadCounts = {};
  let showCipher = false;

  let isTyping = false;
  let typingTimeout = null;
  let replyingTo = null;
  let messageCache = new Map();
  let pendingMessages = [];
  let usePolling = false;
  let pollTimer = null;

  const REACTION_EMOJIS = ["❤️", "😆", "😮", "😢", "😡", "👍"];

  const sidebarEl = document.getElementById("sidebar");
  const btnToggleSidebarEl = document.getElementById("btnToggleSidebar");
  const btnNotifyToggleEl = document.getElementById("btnNotifyToggle");
  const btnThemeToggleEl = document.getElementById("btnThemeToggle");
  const toastContainerEl = document.getElementById("toastContainer");
  const baseTitle = document.title;
  let lastNotifySenderName = "";

  const userListEl = document.getElementById("userList");
  const searchUserEl = document.getElementById("searchUser");
  const chatEmptyEl = document.getElementById("chatEmpty");
  const chatActiveEl = document.getElementById("chatActive");
  const peerInitialEl = document.getElementById("peerInitial");
  const peerStatusDotEl = document.getElementById("peerStatusDot");
  const peerNameEl = document.getElementById("peerName");
  const peerStatusTextEl = document.getElementById("peerStatusText");
  const messagesAreaEl = document.getElementById("messagesArea");
  const typingIndicatorEl = document.getElementById("typingIndicator");
  const typingAvatarEl = document.getElementById("typingAvatar");
  const messageFormEl = document.getElementById("messageForm");
  const messageInputEl = document.getElementById("messageInput");
  const toggleCipherEl = document.getElementById("toggleCipher");
  const replyBarEl = document.getElementById("replyBar");
  const replyBarNameEl = document.getElementById("replyBarName");
  const replyBarTextEl = document.getElementById("replyBarText");
  const btnCancelReplyEl = document.getElementById("btnCancelReply");

  const keyModalEl = document.getElementById("keyModal");
  const modalTitleEl = document.getElementById("modalTitle");
  const modalDescEl = document.getElementById("modalDesc");
  const modalPubKeyTextEl = document.getElementById("modalPubKeyText");
  const modalPrivKeyTextEl = document.getElementById("modalPrivKeyText");
  const secretKeySectionEl = document.getElementById("secretKeySection");
  const closeModalEl = document.getElementById("closeModal");
  const btnMyKeyEl = document.getElementById("btnMyKey");
  const btnPeerKeyEl = document.getElementById("btnPeerKey");

  // Theme, Notification & Sidebar state init
  const SUN_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>';
  const MOON_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>';
  const BELL_ON_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>';
  const BELL_OFF_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13.73 21a2 2 0 0 1-3.46 0"></path><path d="M18.63 13A17.89 17.89 0 0 1 18 8"></path><path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14"></path><path d="M18 8a6 6 0 0 0-9.33-5"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>';

  let notifyEnabled = localStorage.getItem("rsa_notify_sound") !== "false";
  let audioCtx = null;

  function ensureAudioContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioCtx) {
      audioCtx = new AudioCtx();
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  // Unlock Web Audio on first user interaction
  ["pointerdown", "keydown"].forEach((evt) => {
    window.addEventListener(evt, ensureAudioContext, { once: true });
  });

  function playMessengerSound() {
    if (!notifyEnabled) return;
    const ctx = ensureAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    // 1. Crisp Messenger bubble-pop attack
    const popOsc = ctx.createOscillator();
    const popGain = ctx.createGain();
    popOsc.type = "sine";
    popOsc.frequency.setValueAtTime(220, now);
    popOsc.frequency.exponentialRampToValueAtTime(680, now + 0.032);
    popGain.gain.setValueAtTime(0.001, now);
    popGain.gain.exponentialRampToValueAtTime(0.18, now + 0.008);
    popGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    popOsc.connect(popGain);
    popGain.connect(ctx.destination);
    popOsc.start(now);
    popOsc.stop(now + 0.05);

    // 2. Signature bright Messenger "ba-ding" chime (B5 -> E6 + overtone)
    const tones = [
      { freq: 987.77, type: "triangle", start: 0.02, dur: 0.14, peak: 0.15 },
      { freq: 1318.51, type: "sine", start: 0.07, dur: 0.28, peak: 0.18 },
      { freq: 2637.02, type: "sine", start: 0.07, dur: 0.16, peak: 0.045 },
    ];

    tones.forEach(({ freq, type, start, dur, peak }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + start);

      gain.gain.setValueAtTime(0.001, now + start);
      gain.gain.exponentialRampToValueAtTime(peak, now + start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur + 0.01);
    });
  }

  function updateNotifyUI() {
    const totalUnread = Object.values(unreadCounts).reduce((a, b) => a + b, 0);
    btnNotifyToggleEl.innerHTML =
      (notifyEnabled ? BELL_ON_SVG : BELL_OFF_SVG) +
      `<span class="notify-dot ${totalUnread > 0 ? "" : "hidden"}" id="notifyUnreadDot"></span>`;
    btnNotifyToggleEl.title = notifyEnabled
      ? "Thông báo âm thanh: Đang bật (bấm để tắt)"
      : "Thông báo âm thanh: Đang tắt (bấm để bật)";

    if (totalUnread > 0 && lastNotifySenderName) {
      document.title = `(${totalUnread}) ${lastNotifySenderName} đã gửi tin nhắn`;
    } else if (totalUnread > 0) {
      document.title = `(${totalUnread}) ${baseTitle}`;
    } else if (document.hidden && lastNotifySenderName) {
      document.title = `${lastNotifySenderName} đã gửi tin nhắn`;
    } else {
      document.title = baseTitle;
    }
  }

  window.addEventListener("focus", () => {
    const totalUnread = Object.values(unreadCounts).reduce((a, b) => a + b, 0);
    if (totalUnread === 0) {
      lastNotifySenderName = "";
      updateNotifyUI();
    }
  });

  function renderAvatarInner(user, fallbackName) {
    const name = (user && (user.display_name || user.username)) || fallbackName || "U";
    const initial = name[0].toUpperCase();
    if (user && user.avatar) {
      return `<img src="${escapeHtml(user.avatar)}" alt="${escapeHtml(name)}" class="avatar-img" />`;
    }
    return `<span>${escapeHtml(initial)}</span>`;
  }

  function showToast(sender, msg) {
    const name = sender ? sender.display_name : "Người dùng";
    const isOnline = sender ? Boolean(sender.online) : true;

    const card = document.createElement("div");
    card.className = "toast-card";
    card.innerHTML = `
      <div class="avatar">
        ${renderAvatarInner(sender, name)}
        <span class="status-dot ${isOnline ? "online" : "offline"}"></span>
      </div>
      <div class="toast-content">
        <div class="toast-head">
          <span class="toast-sender">${escapeHtml(name)}</span>
          <span class="toast-tag">Tin nhắn mới</span>
        </div>
        <div class="toast-preview">${escapeHtml(msg.text)}</div>
      </div>
      <button type="button" class="toast-close" title="Đóng">✕</button>
    `;

    const dismiss = () => {
      if (!card.parentElement) return;
      card.classList.add("closing");
      setTimeout(() => card.remove(), 180);
    };

    card.addEventListener("click", (e) => {
      if (e.target.closest(".toast-close")) {
        e.stopPropagation();
        dismiss();
        return;
      }
      if (sender) {
        selectPeer(sender.id);
      }
      dismiss();
    });

    toastContainerEl.appendChild(card);
    // Keep at most 4 toasts visible at once
    while (toastContainerEl.children.length > 4) {
      toastContainerEl.firstElementChild.remove();
    }
    setTimeout(dismiss, 4500);
  }

  btnNotifyToggleEl.addEventListener("click", () => {
    notifyEnabled = !notifyEnabled;
    localStorage.setItem("rsa_notify_sound", String(notifyEnabled));
    updateNotifyUI();
    if (notifyEnabled) {
      playMessengerSound();
    }
  });

  function syncThemeButton() {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    btnThemeToggleEl.innerHTML = current === "dark" ? SUN_SVG : MOON_SVG;
  }

  btnThemeToggleEl.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("rsa_theme", next);
    syncThemeButton();
  updateNotifyUI();
  });

  if (localStorage.getItem("rsa_sidebar_collapsed") === "true") {
    sidebarEl.classList.add("collapsed");
  }

  btnToggleSidebarEl.addEventListener("click", () => {
    const collapsed = sidebarEl.classList.toggle("collapsed");
    localStorage.setItem("rsa_sidebar_collapsed", String(collapsed));
  });

  syncThemeButton();
  updateNotifyUI();

  async function init() {
    const [meRes, usersRes] = await Promise.all([
      fetch("/api/me"),
      fetch("/api/users"),
    ]);
    if (meRes.ok) {
      me = await meRes.json();
    }
    if (usersRes.ok) {
      const data = await usersRes.json();
      users = data.users || [];
      renderUserList();
    }
  }

  function getPeer(userId) {
    return users.find((u) => u.id === userId) || null;
  }

  function renderUserList() {
    const keyword = (searchUserEl.value || "").trim().toLowerCase();
    const filtered = users.filter(
      (u) =>
        u.display_name.toLowerCase().includes(keyword) ||
        u.username.toLowerCase().includes(keyword)
    );

    if (filtered.length === 0) {
      userListEl.innerHTML =
        '<div class="empty-users">Chưa có người dùng khác. Hãy đăng ký thêm tài khoản ở tab ẩn danh để thử chat.</div>';
      return;
    }

    userListEl.innerHTML = "";
    filtered.forEach((user) => {
      const item = document.createElement("div");
      item.className = "user-item" + (user.id === activePeerId ? " active" : "");
      item.title = user.display_name;
      item.onclick = () => selectPeer(user.id);

      const statusClass = user.online ? "online" : "offline";
      const isPeerTyping = typingUsers.has(user.id);
      const unread = unreadCounts[user.id] || 0;

      const subText = isPeerTyping
        ? "Đang soạn tin nhắn..."
        : user.online
        ? "Đang hoạt động"
        : `@${user.username}`;

      item.innerHTML = `
        <div class="avatar">
          ${renderAvatarInner(user)}
          <span class="status-dot ${statusClass}"></span>
        </div>
        <div class="user-item-info">
          <div class="user-item-top">
            <span class="user-item-name">${escapeHtml(user.display_name)}</span>
            ${unread > 0 ? `<span class="unread-badge">${unread}</span>` : ""}
          </div>
          <div class="user-item-sub ${isPeerTyping ? "typing-text" : ""}">
            ${escapeHtml(subText)}
          </div>
        </div>
      `;
      userListEl.appendChild(item);
    });
  }

  function updateActivePeerHeader() {
    const peer = getPeer(activePeerId);
    if (!peer) return;

    peerInitialEl.innerHTML = renderAvatarInner(peer);
    typingAvatarEl.innerHTML = renderAvatarInner(peer);
    peerNameEl.textContent = peer.display_name;

    peerStatusDotEl.className = "status-dot " + (peer.online ? "online" : "offline");
    if (typingUsers.has(peer.id)) {
      peerStatusTextEl.textContent = "Đang soạn tin nhắn...";
      peerStatusTextEl.className = "peer-status-text online";
    } else if (peer.online) {
      peerStatusTextEl.textContent = "Đang hoạt động";
      peerStatusTextEl.className = "peer-status-text online";
    } else {
      peerStatusTextEl.textContent = "Ngoại tuyến";
      peerStatusTextEl.className = "peer-status-text";
    }

    if (typingUsers.has(peer.id)) {
      typingIndicatorEl.classList.remove("hidden");
    } else {
      typingIndicatorEl.classList.add("hidden");
    }
  }

  async function selectPeer(peerId) {
    if (activePeerId && activePeerId !== peerId) {
      emitStopTyping();
    }
    activePeerId = peerId;
    unreadCounts[peerId] = 0;
    const remainingUnread = Object.values(unreadCounts).reduce((a, b) => a + b, 0);
    if (remainingUnread === 0) {
      lastNotifySenderName = "";
    }
    updateNotifyUI();

    chatEmptyEl.classList.add("hidden");
    chatActiveEl.classList.remove("hidden");

    renderUserList();
    updateActivePeerHeader();
    messagesAreaEl.innerHTML = '<div class="empty-users">Đang giải mã tin nhắn RSA...</div>';

    const res = await fetch(`/api/messages/${peerId}`);
    if (res.ok) {
      const data = await res.json();
      renderMessages(data.messages || []);
    }
    messageInputEl.focus();
  }

  function renderMessages(messages) {
    messagesAreaEl.innerHTML = "";
    messageCache.clear();
    clearReply();
    if (messages.length === 0) {
      messagesAreaEl.innerHTML =
        '<div class="empty-users">Chưa có tin nhắn nào. Hãy gửi lời chào được mã hóa RSA 1024-bit.</div>';
      return;
    }
    messages.forEach(appendMessageElement);
    scrollToBottom();
  }

  function startReply(msg) {
    const peer = getPeer(activePeerId);
    const senderName =
      msg.sender_id === currentUserId
        ? me
          ? me.display_name
          : "Bạn"
        : peer
        ? peer.display_name
        : "Người dùng";

    replyingTo = { id: msg.id, senderName, text: msg.text };
    replyBarNameEl.textContent = senderName;
    replyBarTextEl.textContent = msg.text;
    replyBarEl.classList.remove("hidden");
    messageInputEl.focus();
  }

  function clearReply() {
    replyingTo = null;
    replyBarEl.classList.add("hidden");
    replyBarNameEl.textContent = "";
    replyBarTextEl.textContent = "";
  }

  btnCancelReplyEl.addEventListener("click", clearReply);

  function renderReactionsHtml(msg) {
    const reactions = msg.reactions || {};
    const entries = Object.entries(reactions);
    if (entries.length === 0 || msg.recalled) return "";

    const counts = {};
    entries.forEach(([, emoji]) => {
      counts[emoji] = (counts[emoji] || 0) + 1;
    });
    const myEmoji = reactions[String(currentUserId)];

    return Object.entries(counts)
      .map(([emoji, count]) => {
        const mineClass = myEmoji === emoji ? " mine-reacted" : "";
        return `<button type="button" class="reaction-pill${mineClass}" data-emoji="${escapeHtml(emoji)}">${escapeHtml(emoji)} <span>${count}</span></button>`;
      })
      .join("");
  }

  function buildMessageRowInner(msg) {
    const isMine = msg.sender_id === currentUserId;
    const recalled = Boolean(msg.recalled);
    const isPending = String(msg.id).startsWith("pending-");

    const quoteHtml =
      msg.reply_to && !recalled
        ? `<div class="msg-reply-quote" data-jump-id="${msg.reply_to.id}">
            <div class="msg-reply-quote-name">${escapeHtml(msg.reply_to.sender_name)}</div>
            <div class="msg-reply-quote-text">${escapeHtml(msg.reply_to.text)}</div>
          </div>`
        : "";

    const reactBtnsHtml = REACTION_EMOJIS.map(
      (e) => `<button type="button" class="msg-react-btn" data-emoji="${e}" title="Thả ${e}">${e}</button>`
    ).join("");

    const recallBtnHtml = isMine
      ? `<button type="button" class="msg-act-btn recall" data-action="recall" title="Thu hồi tin nhắn">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="1 4 1 10 7 10"></polyline>
            <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path>
          </svg>
        </button>`
      : "";

    const actionsHtml = recalled || isPending
      ? ""
      : `<div class="msg-actions">
          ${reactBtnsHtml}
          <button type="button" class="msg-act-btn" data-action="reply" title="Trả lời">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 17 4 12 9 7"></polyline>
              <path d="M20 18v-2a4 4 0 0 0-4-4H4"></path>
            </svg>
          </button>
          ${recallBtnHtml}
        </div>`;

    const bubbleText = recalled ? "Tin nhắn đã được thu hồi" : escapeHtml(msg.text);
    const bubbleClass = recalled ? "msg-bubble recalled" : "msg-bubble";
    const reactionsInner = renderReactionsHtml(msg);
    const reactionsHtml = reactionsInner
      ? `<div class="msg-reactions">${reactionsInner}</div>`
      : `<div class="msg-reactions hidden"></div>`;

    const cipherHtml =
      msg.cipher_preview && !recalled
        ? `<div class="msg-cipher ${showCipher ? "" : "hidden"}">RSA: ${escapeHtml(msg.cipher_preview)}</div>`
        : "";

    return `
      ${quoteHtml}
      <div class="msg-wrap">
        <div class="${bubbleClass}">${bubbleText}</div>
        ${actionsHtml}
      </div>
      ${reactionsHtml}
      ${cipherHtml}
      <div class="msg-time">${formatTime(msg.created_at)}</div>
    `;
  }

  function bindMessageRowEvents(row, msg) {
    const bubble = row.querySelector(".msg-bubble");
    if (bubble && !msg.recalled) {
      bubble.addEventListener("click", (e) => {
        e.stopPropagation();
        document.querySelectorAll(".msg-row.show-actions").forEach((el) => {
          if (el !== row) el.classList.remove("show-actions");
        });
        row.classList.toggle("show-actions");
      });
    }

    row.querySelectorAll(".msg-react-btn, .reaction-pill").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const emoji = btn.getAttribute("data-emoji");
        row.classList.remove("show-actions");
        sendReaction(msg.id, emoji);
      });
    });

    const replyBtn = row.querySelector('[data-action="reply"]');
    if (replyBtn) {
      replyBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        row.classList.remove("show-actions");
        startReply(msg);
      });
    }

    const recallBtn = row.querySelector('[data-action="recall"]');
    if (recallBtn) {
      recallBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        row.classList.remove("show-actions");
        sendRecall(msg.id);
      });
    }

    const quoteEl = row.querySelector(".msg-reply-quote");
    if (quoteEl) {
      quoteEl.addEventListener("click", () => {
        const targetId = quoteEl.getAttribute("data-jump-id");
        const targetRow = messagesAreaEl.querySelector(`.msg-row[data-msg-id="${targetId}"]`);
        if (targetRow) {
          targetRow.scrollIntoView({ behavior: "smooth", block: "center" });
          targetRow.classList.add("highlight");
          setTimeout(() => targetRow.classList.remove("highlight"), 1400);
        }
      });
    }
  }

  document.addEventListener("click", () => {
    document.querySelectorAll(".msg-row.show-actions").forEach((el) => {
      el.classList.remove("show-actions");
    });
  });

  function appendMessageElement(msg) {
    if (messageCache.has(msg.id)) return;
    const placeholder = messagesAreaEl.querySelector(".empty-users");
    if (placeholder) placeholder.remove();

    messageCache.set(msg.id, msg);
    const isMine = msg.sender_id === currentUserId;
    const row = document.createElement("div");
    row.className = "msg-row " + (isMine ? "mine" : "theirs");
    row.setAttribute("data-msg-id", String(msg.id));
    row.innerHTML = buildMessageRowInner(msg);
    bindMessageRowEvents(row, msg);
    messagesAreaEl.appendChild(row);
  }

  function addPendingMessage(text, peerId) {
    const id = `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const msg = {
      id,
      sender_id: currentUserId,
      receiver_id: peerId,
      text,
      created_at: new Date().toISOString(),
      reactions: {},
    };
    pendingMessages.push({ id, text, peerId });
    appendMessageElement(msg);
    scrollToBottom();
    return id;
  }

  function removePendingMessage(id) {
    const row = messagesAreaEl.querySelector(`[data-msg-id="${id}"]`);
    if (row) row.remove();
    messageCache.delete(id);
    pendingMessages = pendingMessages.filter((item) => item.id !== id);
  }

  function reconcilePendingMessage(msg) {
    if (msg.sender_id !== currentUserId) return;
    const pendingIndex = pendingMessages.findIndex(
      (item) => item.peerId === msg.receiver_id && item.text === msg.text
    );
    if (pendingIndex < 0) return;
    removePendingMessage(pendingMessages[pendingIndex].id);
  }

  function scrollToBottom() {
    messagesAreaEl.scrollTop = messagesAreaEl.scrollHeight;
  }

  function emitStopTyping() {
    if (isTyping && activePeerId) {
      if (usePolling) {
        fetch("/api/typing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ to_user_id: activePeerId, typing: false }),
        }).catch(() => {});
      } else {
        socket.emit("stop_typing", { to_user_id: activePeerId });
      }
    }
    isTyping = false;
    if (typingTimeout) {
      clearTimeout(typingTimeout);
      typingTimeout = null;
    }
  }

  messageInputEl.addEventListener("input", () => {
    if (!activePeerId) return;
    if (!isTyping) {
      isTyping = true;
      if (usePolling) {
        fetch("/api/typing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ to_user_id: activePeerId, typing: true }),
        }).catch(() => {});
      } else {
        socket.emit("typing", { to_user_id: activePeerId });
      }
    }
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
      emitStopTyping();
    }, 1500);
  });

  messageInputEl.addEventListener("blur", () => {
    emitStopTyping();
  });

  async function sendReaction(messageId, emoji) {
    if (!usePolling && socket.connected) {
      socket.emit("react_message", { message_id: messageId, emoji });
      return;
    }
    const res = await fetch("/api/messages/react", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message_id: messageId, emoji }),
    });
    if (res.ok) {
      const data = await res.json();
      applyMessageReaction(data.message_id, data.reactions);
    }
  }

  async function sendRecall(messageId) {
    if (!usePolling && socket.connected) {
      socket.emit("recall_message", { message_id: messageId });
      return;
    }
    const res = await fetch("/api/messages/recall", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message_id: messageId }),
    });
    if (res.ok) {
      const data = await res.json();
      applyMessageRecall(data.message_id);
    }
  }

  messageFormEl.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activePeerId) return;
    const text = messageInputEl.value.trim();
    if (!text) return;

    const replyId = replyingTo ? replyingTo.id : null;
    const peerId = activePeerId;
    messageInputEl.value = "";
    clearReply();
    emitStopTyping();
    const pendingId = addPendingMessage(text, peerId);

    if (!usePolling && socket.connected) {
      socket.emit("send_message", {
        to_user_id: peerId,
        text,
        reply_to_id: replyId,
      });
    } else {
      try {
        const res = await fetch("/api/messages/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            to_user_id: peerId,
            text,
            reply_to_id: replyId,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.message) {
            reconcilePendingMessage(data.message);
            appendMessageElement(data.message);
            scrollToBottom();
          } else {
            removePendingMessage(pendingId);
          }
        } else {
          removePendingMessage(pendingId);
          messageInputEl.value = text;
        }
      } catch {
        removePendingMessage(pendingId);
        messageInputEl.value = text;
      }
    }
  });

  toggleCipherEl.addEventListener("change", () => {
    showCipher = toggleCipherEl.checked;
    document.querySelectorAll(".msg-cipher").forEach((el) => {
      el.classList.toggle("hidden", !showCipher);
    });
  });

  searchUserEl.addEventListener("input", renderUserList);

  // Modal helpers
  function openKeyModal(title, desc, pubPem, privPem = null) {
    modalTitleEl.textContent = title;
    modalDescEl.textContent = desc;
    modalPubKeyTextEl.value = pubPem || "";

    if (privPem) {
      modalPrivKeyTextEl.value = privPem;
      secretKeySectionEl.classList.remove("hidden");
    } else {
      modalPrivKeyTextEl.value = "";
      secretKeySectionEl.classList.add("hidden");
    }
    keyModalEl.classList.remove("hidden");
  }

  btnMyKeyEl.addEventListener("click", async () => {
    if (!me) {
      try {
        const res = await fetch("/api/me");
        if (res.ok) {
          me = await res.json();
        }
      } catch {
        // ignore network error
      }
    }
    if (!me) {
      openKeyModal(
        "Không thể tải khóa RSA",
        "Không lấy được thông tin khóa từ máy chủ. Hãy tải lại trang hoặc đăng nhập lại.",
        "",
        null
      );
      return;
    }
    openKeyModal(
      `Cặp khóa RSA 1024-bit (@${me.username})`,
      "Public Key dùng để người khác mã hóa tin nhắn gửi cho bạn. Secret Key (skey) dùng để giải mã tin nhắn của bạn.",
      me.public_key,
      me.private_key
    );
  });

  btnPeerKeyEl.addEventListener("click", () => {
    const peer = getPeer(activePeerId);
    if (!peer) return;
    openKeyModal(
      `Public Key của ${peer.display_name} (@${peer.username})`,
      "Mỗi tin nhắn bạn gửi sẽ được mã hóa bằng khóa công khai RSA 1024-bit này.",
      peer.public_key,
      null
    );
  });

  document.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetId = btn.getAttribute("data-copy-target");
      const textarea = document.getElementById(targetId);
      if (!textarea) return;
      try {
        await navigator.clipboard.writeText(textarea.value);
        const orig = btn.textContent;
        btn.textContent = "Đã chép";
        setTimeout(() => {
          btn.textContent = orig;
        }, 1200);
      } catch {
        textarea.select();
      }
    });
  });

  closeModalEl.addEventListener("click", () => keyModalEl.classList.add("hidden"));
  keyModalEl.addEventListener("click", (e) => {
    if (e.target === keyModalEl) keyModalEl.classList.add("hidden");
  });

  // Socket.IO Listeners
  socket.on("online_users_list", (data) => {
    const onlineSet = new Set(data.user_ids || []);
    users.forEach((u) => {
      u.online = onlineSet.has(u.id);
    });
    renderUserList();
    updateActivePeerHeader();
  });

  socket.on("user_status", async (data) => {
    const peer = getPeer(data.user_id);
    if (peer) {
      peer.online = Boolean(data.online);
      if (!peer.online) {
        typingUsers.delete(peer.id);
      }
      renderUserList();
      updateActivePeerHeader();
    } else if (data.user_id !== currentUserId) {
      const res = await fetch("/api/users");
      if (res.ok) {
        const listData = await res.json();
        users = listData.users || [];
        renderUserList();
      }
    }
  });

  socket.on("user_typing", (data) => {
    const fromId = data.from_user_id;
    if (!fromId || fromId === currentUserId) return;
    typingUsers.add(fromId);
    renderUserList();
    if (fromId === activePeerId) {
      updateActivePeerHeader();
      scrollToBottom();
    }
  });

  socket.on("user_stop_typing", (data) => {
    const fromId = data.from_user_id;
    if (!fromId) return;
    typingUsers.delete(fromId);
    renderUserList();
    if (fromId === activePeerId) {
      updateActivePeerHeader();
    }
  });

  socket.on("new_message", (msg) => {
    const peerId = msg.sender_id === currentUserId ? msg.receiver_id : msg.sender_id;
    const isIncoming = msg.sender_id !== currentUserId;
    const sender = getPeer(msg.sender_id);
    reconcilePendingMessage(msg);

    if (peerId === activePeerId) {
      appendMessageElement(msg);
      scrollToBottom();
      if (isIncoming && document.hidden) {
        lastNotifySenderName = sender ? sender.display_name : "Ai đó";
        updateNotifyUI();
        showToast(sender, msg);
      }
    } else {
      unreadCounts[peerId] = (unreadCounts[peerId] || 0) + 1;
      if (isIncoming) {
        lastNotifySenderName = sender ? sender.display_name : "Ai đó";
        showToast(sender, msg);
      }
      renderUserList();
      updateNotifyUI();
    }

    if (isIncoming) {
      playMessengerSound();
    }
  });

  function applyMessageReaction(messageId, reactions) {
    const msg = messageCache.get(messageId);
    const row = messagesAreaEl.querySelector(`.msg-row[data-msg-id="${messageId}"]`);
    if (!msg || !row) return;

    msg.reactions = reactions || {};
    const reactionsBox = row.querySelector(".msg-reactions");
    if (!reactionsBox) return;

    const html = renderReactionsHtml(msg);
    if (html) {
      reactionsBox.innerHTML = html;
      reactionsBox.classList.remove("hidden");
      reactionsBox.querySelectorAll(".reaction-pill").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const emoji = btn.getAttribute("data-emoji");
          sendReaction(msg.id, emoji);
        });
      });
    } else {
      reactionsBox.innerHTML = "";
      reactionsBox.classList.add("hidden");
    }
  }

  function applyMessageRecall(messageId) {
    const msg = messageCache.get(messageId);
    const row = messagesAreaEl.querySelector(`.msg-row[data-msg-id="${messageId}"]`);
    if (!msg || !row) return;

    msg.recalled = true;
    msg.reactions = {};
    msg.text = "";
    row.classList.remove("show-actions");
    row.innerHTML = buildMessageRowInner(msg);
  }

  socket.on("message_reacted", (data) => {
    applyMessageReaction(data.message_id, data.reactions);
  });

  socket.on("message_recalled", (data) => {
    applyMessageRecall(data.message_id);
  });

  async function runPoll() {
    if (!usePolling) return;
    try {
      const url = activePeerId ? `/api/poll?peer_id=${activePeerId}` : "/api/poll";
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        const onlineSet = new Set(data.online_user_ids || []);
        const knownIds = new Set(users.map((u) => u.id));
        const hasNewUser = [...onlineSet].some(
          (id) => id !== currentUserId && !knownIds.has(id)
        );
        if (hasNewUser) {
          const usersRes = await fetch("/api/users");
          if (usersRes.ok) {
            const listData = await usersRes.json();
            users = listData.users || [];
          }
        }
        users.forEach((u) => {
          u.online = onlineSet.has(u.id);
        });
        typingUsers = new Set(data.typing_user_ids || []);
        renderUserList();
        updateActivePeerHeader();

        if (Array.isArray(data.messages)) {
          let addedNew = false;
          data.messages.forEach((m) => {
            const existing = messageCache.get(m.id);
            if (!existing) {
              appendMessageElement(m);
              addedNew = true;
              if (m.sender_id !== currentUserId) {
                playMessengerSound();
              }
            } else if (m.recalled && !existing.recalled) {
              applyMessageRecall(m.id);
            } else if (JSON.stringify(m.reactions) !== JSON.stringify(existing.reactions)) {
              applyMessageReaction(m.id, m.reactions);
            }
          });
          if (addedNew) scrollToBottom();
        }
      }
    } catch {
      // ignore transient poll errors
    }
  }

  socket.on("connect", () => {
    usePolling = false;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  });

  socket.on("connect_error", () => {
    if (!usePolling) {
      usePolling = true;
      runPoll();
      pollTimer = setInterval(runPoll, 1500);
    }
  });

  function formatTime(ts) {
    if (!ts) return "";
    const normalized = ts.includes("T") ? ts : ts.replace(" ", "T") + "Z";
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) return ts;
    return date.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  if (!socketAvailable) {
    usePolling = true;
    runPoll();
    pollTimer = setInterval(runPoll, 1500);
  }

  init();
})();
