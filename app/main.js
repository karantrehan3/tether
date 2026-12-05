const log = document.getElementById("log");
const input = document.getElementById("input");
const subtitle = document.getElementById("subtitle");
const renameBtn = document.getElementById("rename");
const toastEl = document.getElementById("toast");

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

let toastTimer = null;
const toast = (text) => {
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), 2200);
};

// The name lives in this browser's localStorage: asked once on the first visit, reused after.
const MAX_NAME = 40;
const nameDialog = document.getElementById("nameDialog");
const nameInput = document.getElementById("nameInput");
let name = (localStorage.name || "").trim().slice(0, MAX_NAME);
let isOnline = false;
const typers = new Map(); // clientId -> { name, timer }
const typingText = () => {
  const names = [...new Set([...typers.values()].map((t) => t.name))];
  if (!names.length) return "";
  return names.length === 1
    ? names[0] + " is typing\u{2026}"
    : names.join(", ") + " are typing\u{2026}";
};
const updateSubtitle = () =>
  (subtitle.textContent =
    typingText() ||
    (isOnline ? "online" : "connecting\u{2026}") + " \u{00B7} you: " + (name || "?"));

const askName = () => {
  nameInput.value = name;
  nameDialog.showModal();
  nameInput.focus();
};
document.getElementById("nameForm").onsubmit = (e) => {
  e.preventDefault();
  const picked = nameInput.value.trim().slice(0, MAX_NAME);
  if (!picked) return nameInput.focus();
  name = picked;
  localStorage.name = name;
  updateSubtitle();
  nameDialog.close();
  input.focus();
};
// First visit: a name is required, so Esc can't dismiss the dialog
nameDialog.addEventListener("cancel", (e) => {
  if (!name) e.preventDefault();
});
renameBtn.onclick = askName;
updateSubtitle();
if (!name) askName();

// Hand-picked hues that stay distinguishable from each other
const PERSON_HUES = [12, 210, 140, 280, 42, 330, 180, 95, 250, 0, 160, 300];
const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;
const hue = (n) => {
  let h = FNV_OFFSET;
  for (const c of n) h = Math.imul(h ^ c.codePointAt(0), FNV_PRIME) >>> 0;
  return PERSON_HUES[h % PERSON_HUES.length];
};
const isEmojiOnly = (t) =>
  /^(\p{Extended_Pictographic}|\p{Emoji_Component}|\u{200D}|\u{FE0F}|\s){1,16}$/u.test(t.trim()) &&
  !/^[\d\s#*]+$/.test(t.trim());
const GROUP_MS = 2 * 60 * 1000;

// navigator.clipboard needs a secure page, so fall back to execCommand over plain HTTP
const copyText = async (t) => {
  if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(t);
  else {
    const ta = el("textarea");
    ta.value = t;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  toast("Copied");
};

const KB = 1024;
const formatSize = (b) => {
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (b >= KB && i < units.length - 1) {
    b /= KB;
    i++;
  }
  return (i ? b.toFixed(1) : b) + " " + units[i];
};
const extOf = (n) => (n.includes(".") ? n.split(".").pop().slice(0, 4).toUpperCase() : "FILE");

const statusText = (f, mine) =>
  f.online === false ? "sender offline" : mine ? "shared from this tab" : "tap to download";

const buildDoc = (f, mine) => {
  const link = el("a", "doc");
  link.href = "/files/" + f.id;
  link.download = f.name;
  const badge = el("span", "doc-ico");
  badge.append(icon("file"), el("span", "doc-ext", extOf(f.name)));
  const info = el("span", "doc-info");
  info.append(
    el("span", "doc-name", f.name),
    el("span", "doc-meta", formatSize(f.size) + " \u{00B7} " + statusText(f, mine))
  );
  const dl = el("span", "doc-dl");
  dl.append(icon("download"));
  link.append(badge, info, dl);
  return link;
};

const buildFile = (f, mine, label) => {
  const wrap = el("div", "file-card" + (f.online === false ? " offline" : ""));
  wrap.dataset.fileId = f.id;
  if (isVoiceNote(f)) {
    wrap.appendChild(buildVoicePlayer(f, mine));
    return wrap;
  }
  if (hasMediaPreview(f)) {
    wrap.classList.add("media-card");
    wrap.appendChild(buildMedia(f, mine, label));
    return wrap;
  }
  if (isPlayable(f)) wrap.appendChild(buildVoicePlayer(f, mine));
  const doc = buildDoc(f, mine);
  doc.onclick = (e) => {
    if (wrap.classList.contains("offline")) e.preventDefault();
  };
  wrap.appendChild(doc);
  return wrap;
};

const postJson = (url, body) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);

// The last block of a message gets an invisible spacer so the timestamp sits beside it
const INLINE_END = new Set(["P", "LI", "H1", "H2", "H3"]);
const padForTime = (body) => {
  let target = body.lastElementChild;
  while (target && ["UL", "OL", "BLOCKQUOTE"].includes(target.tagName))
    target = target.lastElementChild;
  if (target && INLINE_END.has(target.tagName)) target.append(el("span", "time-pad"));
  else body.append(el("div", "time-pad block"));
};

const fillBody = (body, text) => {
  body.innerHTML = renderMarkdown(text);
  body
    .querySelectorAll(".code .copy")
    .forEach(
      (b) => (b.onclick = () => copyText(b.closest(".code").querySelector("pre").textContent))
    );
  padForTime(body);
};

const startEdit = (row, m) => {
  const body = row.querySelector(".md");
  if (!body || row.classList.contains("editing")) return;
  row.classList.add("editing");
  const box = el("textarea", "edit-box");
  box.value = m.text;
  const hint = el("div", "edit-hint", "Enter to save \u{00B7} Esc to cancel");
  const stop = () => {
    row.classList.remove("editing");
    box.remove();
    hint.remove();
    body.hidden = false;
  };
  box.onkeydown = async (e) => {
    if (e.key === "Escape") return stop();
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    if (!box.value.trim() || box.value === m.text) return stop();
    const r = await postJson("/edit", { id: m.id, text: box.value });
    if (!r || !r.ok) return toast("Could not edit the message");
    stop();
  };
  body.hidden = true;
  body.after(box, hint);
  box.focus();
};

const deleteForEveryone = async (m) => {
  if (!confirm("Delete this message for everyone?")) return;
  const r = await postJson("/delete", { id: m.id });
  if (!r || !r.ok) toast("Could not delete the message");
};

// "Delete for me" only hides the message in this browser, per server run
let hiddenKey = "";
let hidden = new Set();
const loadHidden = (instance) => {
  hiddenKey = "tether-hidden-" + instance;
  try {
    hidden = new Set(JSON.parse(localStorage.getItem(hiddenKey) || "[]"));
  } catch {
    hidden = new Set();
  }
};
const deleteForMe = (m) => {
  hidden.add(m.id);
  localStorage.setItem(hiddenKey, JSON.stringify([...hidden]));
  removeRow(m.id);
};

// WhatsApp-style chevron menu on each bubble
let openMenuEl = null;
const closeMenu = () => {
  if (openMenuEl) openMenuEl.remove();
  openMenuEl = null;
};
document.addEventListener("click", (e) => {
  if (openMenuEl && !e.target.closest(".menu, .chev")) closeMenu();
});
const menuItems = (m, row) =>
  [
    !m.file && !m.deleted && ["Copy", () => copyText(m.current)],
    m.mine && !m.file && !m.deleted && !isEmojiOnly(m.text) && ["Edit", () => startEdit(row, m)],
    ["Delete for me", () => deleteForMe(m)],
    m.mine && !m.deleted && ["Delete for everyone", () => deleteForEveryone(m)],
  ].filter(Boolean);

const buildChevron = (m) => {
  const chev = el("button", "chev");
  chev.type = "button";
  chev.setAttribute("aria-label", "Message options");
  chev.append(icon("chevron"));
  chev.onclick = () => {
    const bubble = chev.closest(".bubble");
    const wasOpen = openMenuEl && openMenuEl.parentElement === bubble;
    closeMenu();
    if (wasOpen) return;
    const menu = el("div", "menu");
    menuItems(m, bubble.closest(".row")).forEach(([label, run]) => {
      const item = el("button", "", label);
      item.type = "button";
      item.onclick = () => {
        closeMenu();
        run();
      };
      menu.append(item);
    });
    bubble.append(menu);
    openMenuEl = menu;
  };
  return chev;
};

const timeText = (m) =>
  (m.editedAt ? "edited \u{00B7} " : "") +
  new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const buildBubble = (m) => {
  const bubble = el("div", "bubble");
  bubble.title = new Date(m.at).toLocaleString();
  bubble.append(el("div", "who", m.name));
  if (m.deleted) {
    bubble.classList.add("deleted");
    const note = el("div", "deleted-text");
    note.append(
      icon("ban"),
      el("span", "", m.mine ? "You deleted this message" : "This message was deleted")
    );
    bubble.append(note, el("span", "time", timeText(m)), buildChevron(m));
    return bubble;
  }
  if (m.preview) bubble.append(buildLinkCard(m.preview));
  if (m.file) {
    const label =
      (m.mine ? "You" : m.name) +
      " \u{00B7} " +
      new Date(m.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const card = buildFile(m.file, m.mine, label);
    bubble.classList.add(card.classList.contains("media-card") ? "has-media" : "has-file");
    bubble.append(card);
  } else if (isEmojiOnly(m.text)) {
    bubble.classList.add("emoji");
    bubble.append(el("div", "emoji-text", m.text.trim()));
  } else {
    const body = el("div", "md");
    fillBody(body, m.text);
    bubble.append(body);
  }
  bubble.append(el("span", "time", timeText(m)));
  if (menuItems(m).length) bubble.append(buildChevron(m));
  return bubble;
};

const dayKey = (t) => new Date(t).toDateString();
const dayLabel = (t) => {
  if (dayKey(t) === dayKey(Date.now())) return "Today";
  if (dayKey(t) === dayKey(Date.now() - 864e5)) return "Yesterday";
  return new Date(t).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });
};

const byId = new Map(); // message id -> { row, m }
let last = null;

// Link preview card; every field is set as text, and the image is a data: URL the host made
const buildLinkCard = (p) => {
  const card = el("a", "link-card");
  card.href = p.url;
  card.target = "_blank";
  card.rel = "noopener noreferrer";
  if (/^\/preview\/[a-f0-9]{32}$/.test(p.image || "")) {
    const media = el("span", "lc-media");
    const img = el("img", "lc-image");
    img.src = p.image;
    img.alt = "";
    media.append(img);
    if (p.video) {
      const badge = el("span", "play-badge");
      badge.append(icon("play"));
      media.append(badge);
    }
    card.append(media);
  }
  const text = el("span", "lc-text");
  text.append(el("span", "lc-site", p.site), el("span", "lc-title", p.title));
  if (p.description) text.append(el("span", "lc-desc", p.description));
  card.append(text);
  return card;
};

// ---- typing indicator ----
const TYPING_SEND_MS = 2500;
const TYPING_SHOW_MS = 4000;
let typingRow = null;
let lastTypingSent = 0;

const renderTyping = () => {
  updateSubtitle();
  if (!typers.size) {
    typingRow?.remove();
    typingRow = null;
    return;
  }
  if (!typingRow) {
    typingRow = el("div", "row typing-row");
    const bubble = el("div", "bubble");
    const dots = el("span", "dots");
    dots.append(el("i"), el("i"), el("i"));
    bubble.append(el("div", "who"), dots);
    typingRow.append(bubble);
  }
  const first = [...typers.values()][0].name;
  typingRow.style.setProperty("--h", hue(first));
  typingRow.querySelector(".who").textContent = typingText();
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  log.append(typingRow); // always last
  if (atBottom) log.scrollTop = log.scrollHeight;
};

const onTyping = ({ id, name: who }) => {
  clearTimeout(typers.get(id)?.timer);
  typers.set(id, {
    name: who,
    timer: setTimeout(() => {
      typers.delete(id);
      renderTyping();
    }, TYPING_SHOW_MS),
  });
  renderTyping();
};

const stopTypingFor = (who) => {
  typers.forEach((t, id) => {
    if (t.name !== who) return;
    clearTimeout(t.timer);
    typers.delete(id);
  });
  renderTyping();
};

const announceTyping = () => {
  if (!input.value.trim() || !clientId || Date.now() - lastTypingSent < TYPING_SEND_MS) return;
  lastTypingSent = Date.now();
  postJson("/typing", { clientId, name });
};

// ---- call log entries ----
const callDuration = (ms) => {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? h + ":" + String(mm).padStart(2, "0") + ":" + ss : mm + ":" + ss;
};
const callSummary = (c) => {
  const kind = c.video ? "Video call" : "Voice call";
  const status = c.endedAt ? callDuration(c.endedAt - c.startedAt) : "ongoing";
  const count = c.people.length;
  return [
    kind + " started by " + c.startedBy,
    status,
    count + (count === 1 ? " person" : " people") + " joined: " + c.people.join(", "),
  ].join(" \u{00B7} ");
};
const fillCallLog = (chip, m) => {
  chip.replaceChildren(
    icon(m.call.video ? "video" : "phone"),
    el("span", "call-log-text", callSummary(m.call)),
    el("span", "call-log-time", timeText(m))
  );
  chip.classList.toggle("ongoing", !m.call.endedAt);
};
const renderCallLog = (m) => {
  const row = el("div", "row system");
  row.dataset.name = "";
  const chip = el("div", "call-log");
  fillCallLog(chip, m);
  row.append(chip);
  byId.set(m.id, { row, m: { ...m } });
  log.appendChild(row);
  if (typingRow) log.append(typingRow);
  last = null; // the next message starts a fresh group
};
const applyCallLog = ({ id, call }) => {
  const entry = byId.get(id);
  if (!entry) return;
  entry.m.call = call;
  fillCallLog(entry.row.querySelector(".call-log"), entry.m);
};

const render = (m) => {
  if (byId.has(m.id) || hidden.has(m.id)) return;
  if (m.call) {
    if (!last || dayKey(last.at) !== dayKey(m.at))
      log.appendChild(el("div", "day-chip", dayLabel(m.at)));
    renderCallLog(m);
    last = { name: "", at: m.at };
    return;
  }
  if (typers.size) stopTypingFor(m.name);
  const msg = { ...m, current: m.text };
  const sameDay = last && dayKey(last.at) === dayKey(m.at);
  if (!sameDay) log.appendChild(el("div", "day-chip", dayLabel(m.at)));
  const cont = sameDay && last.name === m.name && m.at - last.at < GROUP_MS;
  last = m;

  const row = el("div", "row" + (m.mine ? " me" : "") + (cont ? " cont" : ""));
  row.dataset.name = m.name;
  row.style.setProperty("--h", hue(m.name));
  row.append(buildBubble(msg));
  byId.set(m.id, { row, m: msg });

  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  log.appendChild(row);
  if (typingRow) log.append(typingRow);
  if (atBottom || m.mine) log.scrollTop = log.scrollHeight;
};

const rebuildRow = (entry) => {
  entry.m.file = { ...entry.m.file, online: false };
  const row = entry.row.cloneNode(false);
  row.append(buildBubble(entry.m));
  entry.row = row;
  return row;
};

const applyEdit = ({ id, text, editedAt }) => {
  const entry = byId.get(id);
  if (!entry) return;
  entry.m.text = text;
  entry.m.current = text;
  entry.m.editedAt = editedAt;
  entry.m.preview = null; // a fresh preview follows if the new text still has a link
  entry.row.querySelector(".link-card")?.remove();
  const body = entry.row.querySelector(".md");
  if (body) fillBody(body, text);
  entry.row.querySelector(".time").textContent = timeText(entry.m);
};

const applyUnfurl = ({ id, preview }) => {
  const entry = byId.get(id);
  if (!entry) return;
  entry.m.preview = preview;
  entry.row.querySelector(".link-card")?.remove();
  entry.row.querySelector(".who").after(buildLinkCard(preview));
};

// Deleted for everyone: the bubble becomes a placeholder
const applyDelete = ({ id }) => {
  const entry = byId.get(id);
  if (!entry || entry.m.call) return removeRow(id);
  const { file, preview, ...rest } = entry.m;
  entry.m = { ...rest, text: "", current: "", deleted: true };
  entry.row.replaceChildren(buildBubble(entry.m));
};

const removeRow = (id) => {
  const entry = byId.get(id);
  if (!entry) return;
  const next = entry.row.nextElementSibling;
  const prev = entry.row.previousElementSibling;
  // Keep the sender's name and bubble tail on the message that now starts their group.
  if (next && next.classList.contains("cont") && (!prev || prev.dataset.name !== next.dataset.name))
    next.classList.remove("cont");
  entry.row.remove();
  byId.delete(id);
};

const resetLog = () => {
  log.replaceChildren();
  typingRow = null;
  byId.clear();
  last = null;
};

const reconnectBtn = document.getElementById("reconnect");
let es = null;
// voice.js and call.js load after this file and subscribe to every new event stream
const streamHooks = [];
const onStream = (hook) => {
  streamHooks.push(hook);
  if (es) hook(es);
};
const setOnline = (on) => {
  isOnline = on;
  reconnectBtn.hidden = on;
  updateSubtitle();
};

// The session cookie survives reloads, so the server still knows which messages are ours.
const connect = () => {
  if (es) es.close();
  es = new EventSource("/events");
  es.onopen = () => setOnline(true);
  es.onerror = async () => {
    setOnline(false);
    if (es.readyState !== EventSource.CLOSED) return;
    const probe = await fetch("/main.js", { method: "HEAD" }).catch(() => null);
    if (probe && probe.status === 401) location.reload(); // session gone: show the login page
  };
  es.onmessage = (e) => render(JSON.parse(e.data));
  es.addEventListener("hello", (e) => {
    const hello = JSON.parse(e.data);
    clientId = hello.clientId;
    loadHidden(hello.instance);
    myFiles.clear(); // a new connection is a new identity for file offers
    resetLog(); // the server replays the full current history next
  });
  es.addEventListener("pull", (e) => {
    const { fileId, transferId } = JSON.parse(e.data);
    pushFile(fileId, transferId);
  });
  es.addEventListener("gone", (e) => markOffline(JSON.parse(e.data).ids));
  es.addEventListener("edit", (e) => applyEdit(JSON.parse(e.data)));
  es.addEventListener("delete", (e) => applyDelete(JSON.parse(e.data)));
  es.addEventListener("call-log", (e) => applyCallLog(JSON.parse(e.data)));
  es.addEventListener("unfurl", (e) => applyUnfurl(JSON.parse(e.data)));
  es.addEventListener("typing", (e) => onTyping(JSON.parse(e.data)));
  streamHooks.forEach((hook) => hook(es));
};
reconnectBtn.onclick = connect;

const MAX_INPUT_HEIGHT = 140;
const sendBtn = document.getElementById("sendBtn");
const fitInput = () => {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, MAX_INPUT_HEIGHT) + "px";
};
// voice.js turns the send button into a mic while the box is empty
const composerHooks = [];
const onComposerChange = () => {
  fitInput();
  composerHooks.forEach((hook) => hook());
};
input.addEventListener("input", () => {
  onComposerChange();
  announceTyping();
});

const send = async () => {
  const text = input.value;
  if (!text.trim()) return;
  input.value = "";
  onComposerChange();
  const r = await postJson("/send", { name, text });
  if (!r || !r.ok) {
    input.value = text;
    onComposerChange();
    toast("Send failed: is the server running?");
  }
};
const fileInput = document.getElementById("fileInput");
// Files never leave this tab until someone downloads them; then the server relays the bytes.
const myFiles = new Map();
let clientId = null;

// The offer's own message can arrive (and be pulled) before /offer answers, so pulls wait for it
let sharing = Promise.resolve();
const shareOne = (file, extra = {}) => {
  sharing = sharing
    .then(() => offerFile(file, extra))
    .catch(() => toast("Could not share " + file.name));
  return sharing;
};
const offerFile = async (file, extra) => {
  if (!clientId) return toast("Not connected yet, try again in a second");
  const preview = await mediaInfo(file);
  const r = await postJson("/offer", {
    clientId,
    name,
    file: { name: file.name, size: file.size, type: file.type, ...preview, ...extra },
  });
  if (!r || !r.ok) return toast("Could not share " + file.name);
  const { fileId } = await r.json();
  myFiles.set(fileId, file);
  document.querySelector('[data-file-id="' + fileId + '"] .media')?.loadFull?.();
};

const setCardStatus = (fileId, text) => {
  const meta = document.querySelector('[data-file-id="' + fileId + '"] .doc-meta');
  if (meta) meta.textContent = meta.textContent.replace(/[^\u{00B7}]*$/u, " " + text);
};

const pushFile = async (fileId, transferId) => {
  if (!myFiles.has(fileId)) await sharing;
  const file = myFiles.get(fileId);
  if (!file) return;
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/push/" + transferId);
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable)
      setCardStatus(fileId, "sending " + Math.round((e.loaded / e.total) * 100) + "%");
  };
  xhr.onloadend = () => setCardStatus(fileId, "shared from this tab");
  xhr.send(file);
};

const markOffline = (ids) =>
  ids.forEach((id) => {
    const card = document.querySelector('[data-file-id="' + id + '"]');
    if (!card) return;
    card.classList.add("offline");
    const entry = [...byId.values()].find((e) => e.m.file && e.m.file.id === id);
    if (entry) entry.row.replaceWith(rebuildRow(entry));
    setCardStatus(id, "sender offline");
  });

window.addEventListener("beforeunload", (e) => {
  if (myFiles.size) e.preventDefault();
});

const uploadAll = async (list) => {
  for (const f of list) await shareOne(f);
};

document.getElementById("attach").onclick = () => fileInput.click();
fileInput.onchange = () => {
  uploadAll([...fileInput.files]);
  fileInput.value = "";
};
input.addEventListener("paste", (e) => {
  const pasted = [...(e.clipboardData?.files || [])];
  if (pasted.length) {
    e.preventDefault();
    uploadAll(pasted);
  }
});
let dragDepth = 0;
const endDrag = () => {
  dragDepth = 0;
  document.body.classList.remove("dragging");
};
document.addEventListener("dragenter", (e) => {
  e.preventDefault();
  dragDepth++;
  document.body.classList.add("dragging");
});
document.addEventListener("dragleave", () => {
  if (--dragDepth <= 0) endDrag();
});
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  endDrag();
  uploadAll([...e.dataTransfer.files]);
});

// voice.js may take over the send button (record / stop) when the box is empty
let sendOverride = null;
document.getElementById("form").onsubmit = (e) => {
  e.preventDefault();
  if (sendOverride && sendOverride()) return;
  send();
};
input.onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    send();
  }
};
connect();
input.focus();
