(function () {
  "use strict";

  const STORAGE_KEY = "remember-me:user-id";
  const elements = {
    app: document.querySelector(".app"),
    conversation: document.getElementById("conversation"),
    conversationScroll: document.getElementById("conversationScroll"),
    emptyState: document.getElementById("emptyState"),
    composer: document.getElementById("composer"),
    input: document.getElementById("messageInput"),
    sendBtn: document.getElementById("sendBtn"),
    newChatBtn: document.getElementById("newChatBtn"),
    sessionPill: document.getElementById("sessionPill"),
    memoryList: document.getElementById("memoryList"),
    memoryEmpty: document.getElementById("memoryEmpty"),
    memoryCount: document.getElementById("memoryCount"),
    memoryCountTop: document.getElementById("memoryCountTop"),
    forgetAllBtn: document.getElementById("forgetAllBtn"),
    memoryToggle: document.getElementById("memoryToggle"),
    memoryClose: document.getElementById("memoryClose"),
    backdrop: document.getElementById("backdrop"),
    errorBanner: document.getElementById("errorBanner"),
    statusText: document.getElementById("statusText"),
  };

  const state = {
    userId: resolveUserId(),
    sessionId: makeSessionId(),
    busy: false,
    epoch: 0,
    memories: [],
  };

  function randomToken(length) {
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    let out = "";
    const bytes = new Uint8Array(length);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
      for (let i = 0; i < length; i += 1) out += alphabet[bytes[i] % alphabet.length];
      return out;
    }
    for (let i = 0; i < length; i += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)];
    return out;
  }

  function resolveUserId() {
    try {
      const existing = window.localStorage.getItem(STORAGE_KEY);
      if (existing && /^[a-zA-Z0-9_-]{1,80}$/.test(existing)) return existing;
      const created = `u${randomToken(14)}`;
      window.localStorage.setItem(STORAGE_KEY, created);
      return created;
    } catch {
      return `u${randomToken(14)}`;
    }
  }

  function makeSessionId() {
    return `s${Date.now().toString(36)}${randomToken(8)}`;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function scrollToBottom() {
    elements.conversationScroll.scrollTop = elements.conversationScroll.scrollHeight;
  }

  function hideEmptyState() {
    elements.emptyState.classList.add("hidden");
  }

  function showError(message) {
    elements.errorBanner.textContent = message;
    elements.errorBanner.hidden = false;
  }

  function clearError() {
    elements.errorBanner.hidden = true;
    elements.errorBanner.textContent = "";
  }

  function setStatus(message) {
    if (message) {
      elements.statusText.textContent = message;
      return;
    }
    elements.statusText.textContent = "local · encrypted at rest";
  }

  function addChip(parent, className, text, title) {
    const chip = el("span", `chip ${className}`, text);
    if (title) chip.title = title;
    parent.appendChild(chip);
    return chip;
  }

  function buildMeta(result) {
    const meta = el("div", "msg-meta");
    const written = Array.isArray(result.written) ? result.written : [];
    const removed = Array.isArray(result.removed) ? result.removed : [];
    const used = Array.isArray(result.used) ? result.used : [];

    if (written.length > 0) {
      addChip(
        meta,
        "written",
        `remembered ${written.length}`,
        written.map((m) => m.content).join("\n"),
      );
    }
    if (removed.length > 0) {
      addChip(
        meta,
        "removed",
        `forgot ${removed.length}`,
        removed.map((m) => m.content).join("\n"),
      );
    }
    if (used.length > 0) {
      addChip(
        meta,
        "used",
        `recalled ${used.length}`,
        used.map((m) => m.content).join("\n"),
      );
    }
    if (written.length === 0 && removed.length === 0 && used.length === 0 && result.traceId) {
      addChip(meta, "trace", "grounded reply");
    }
    if (result.traceId) {
      addChip(meta, "trace", `trace ${String(result.traceId).slice(0, 8)}`, result.traceId);
    }
    return meta.children.length > 0 ? meta : null;
  }

  function appendMessage(role, text, result, isError) {
    hideEmptyState();
    const message = el("div", `msg ${role}${isError ? " error" : ""}`);
    if (role === "assistant") {
      message.appendChild(el("div", "avatar", "r"));
    }
    const body = el("div", "msg-body");
    if (text !== undefined && text !== null) {
      body.appendChild(el("div", "bubble", text));
    }
    if (result) {
      const meta = buildMeta(result);
      if (meta) body.appendChild(meta);
    }
    message.appendChild(body);
    elements.conversation.appendChild(message);
    scrollToBottom();
    return message;
  }

  function appendTyping() {
    hideEmptyState();
    const message = el("div", "msg assistant");
    message.appendChild(el("div", "avatar", "r"));
    const body = el("div", "msg-body");
    const bubble = el("div", "bubble typing");
    bubble.appendChild(el("span"));
    bubble.appendChild(el("span"));
    bubble.appendChild(el("span"));
    body.appendChild(bubble);
    message.appendChild(body);
    elements.conversation.appendChild(message);
    scrollToBottom();
    return message;
  }

  function setBusy(busy) {
    state.busy = busy;
    elements.sendBtn.disabled = busy;
    elements.newChatBtn.disabled = busy;
    elements.input.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function updateCounts() {
    const count = state.memories.length;
    elements.memoryCount.textContent = String(count);
    elements.memoryCountTop.textContent = String(count);
    elements.forgetAllBtn.disabled = count === 0;
    elements.memoryEmpty.classList.toggle("hidden", count > 0);
    elements.memoryList.classList.toggle("hidden", count === 0);
  }

  function renderMemories(memories) {
    state.memories = memories;
    updateCounts();
    elements.memoryList.replaceChildren();
    for (const memory of memories) {
      const item = el("li", "memory-item");
      const head = el("div", "memory-item-head");
      const slot = memory.slot || "memory";
      head.appendChild(el("span", "memory-slot", String(slot).replace(/[:_]/g, " ")));
      if (typeof memory.importance === "number") {
        head.appendChild(el("span", "memory-importance", `p${Math.round(memory.importance * 100)}`));
      }
      item.appendChild(head);
      item.appendChild(el("div", "memory-content", memory.content || ""));
      elements.memoryList.appendChild(item);
    }
  }

  async function refreshMemories() {
    try {
      const response = await fetch(`/api/memories?userId=${encodeURIComponent(state.userId)}`, {
        headers: { accept: "application/json" },
      });
      if (!response.ok) return;
      const data = await response.json();
      renderMemories(Array.isArray(data.memories) ? data.memories : []);
    } catch {
      // Keep the last known list; the main chat error banner reports connectivity.
    }
  }

  async function sendMessage(rawText) {
    const text = rawText.trim();
    if (!text || state.busy) return;
    clearError();
    const epoch = state.epoch;
    appendMessage("user", text);
    elements.input.value = "";
    setBusy(true);
    setStatus("thinking…");
    const typing = appendTyping();
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          userId: state.userId,
          sessionId: state.sessionId,
          message: text,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (epoch !== state.epoch) {
        await refreshMemories();
        return;
      }
      typing.remove();
      if (!response.ok) {
        const message = typeof data.error === "string" ? data.error : "Request failed.";
        appendMessage("assistant", `I couldn't process that: ${message}`, null, true);
        showError(message);
        return;
      }
      appendMessage("assistant", data.reply, data);
      await refreshMemories();
      const recalled = Array.isArray(data.used) ? data.used.length : 0;
      setStatus(recalled > 0 ? `local · recalled ${recalled}` : "local · encrypted at rest");
    } catch {
      if (epoch === state.epoch) {
        typing.remove();
        appendMessage(
          "assistant",
          "I can't reach the memory service right now. Make sure the local server is running and try again.",
          null,
          true,
        );
        showError("Connection lost. Is the server running on this port?");
        setStatus("offline");
      }
    } finally {
      setBusy(false);
      if (epoch === state.epoch) elements.input.focus();
    }
  }

  function startNewConversation() {
    state.epoch += 1;
    state.sessionId = makeSessionId();
    elements.conversation.replaceChildren();
    elements.emptyState.classList.remove("hidden");
    elements.sessionPill.textContent = `chat ${state.sessionId.slice(-4)}`;
    clearError();
    setStatus("new conversation · memory preserved");
    window.setTimeout(() => {
      if (!state.busy) setStatus();
    }, 2600);
    elements.conversationScroll.scrollTop = 0;
    elements.input.focus();
    closeMemoryPanel();
  }

  async function forgetEverything() {
    if (state.memories.length === 0) return;
    const confirmed = window.confirm("Forget everything this agent remembers about you? This cannot be undone.");
    if (!confirmed) return;
    clearError();
    elements.forgetAllBtn.disabled = true;
    try {
      const response = await fetch("/api/reset", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ userId: state.userId }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = typeof data.error === "string" ? data.error : "Could not reset memory.";
        showError(message);
        return;
      }
      renderMemories(Array.isArray(data.memories) ? data.memories : []);
      const removedCount = Array.isArray(data.removed) ? data.removed.length : 0;
      appendMessage("assistant", data.reply || "I've forgotten everything you told me.", {
        removed: data.removed || [],
        written: [],
        used: [],
        traceId: "",
      }, false);
      setStatus("memory cleared");
      closeMemoryPanel();
    } catch {
      showError("Connection lost while clearing memory.");
      await refreshMemories();
    } finally {
      await refreshMemories();
    }
  }

  function openMemoryPanel() {
    elements.app.classList.add("memory-open");
    elements.backdrop.hidden = false;
    elements.memoryToggle.setAttribute("aria-expanded", "true");
  }

  function closeMemoryPanel() {
    elements.app.classList.remove("memory-open");
    elements.backdrop.hidden = true;
    elements.memoryToggle.setAttribute("aria-expanded", "false");
  }

  elements.composer.addEventListener("submit", (event) => {
    event.preventDefault();
    sendMessage(elements.input.value);
  });

  elements.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage(elements.input.value);
    }
  });

  for (const chip of document.querySelectorAll(".prompt-chip")) {
    chip.addEventListener("click", () => {
      const prompt = chip.getAttribute("data-prompt") || "";
      if (prompt) sendMessage(prompt);
    });
  }

  elements.newChatBtn.addEventListener("click", startNewConversation);
  elements.forgetAllBtn.addEventListener("click", forgetEverything);
  elements.memoryToggle.addEventListener("click", () => {
    if (elements.app.classList.contains("memory-open")) closeMemoryPanel();
    else openMemoryPanel();
  });
  elements.memoryClose.addEventListener("click", closeMemoryPanel);
  elements.backdrop.addEventListener("click", closeMemoryPanel);
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeMemoryPanel();
  });
  window.addEventListener("resize", () => {
    if (window.innerWidth > 980) closeMemoryPanel();
  });

  setStatus();
  refreshMemories();
  elements.input.focus();
})();
