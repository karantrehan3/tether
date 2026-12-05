const log = document.getElementById("log");
const input = document.getElementById("input");
const status = document.getElementById("status");
const renameBtn = document.getElementById("rename");

// The name lives in this browser's localStorage: asked once on the first visit, reused after.
const MAX_NAME = 40;
const nameDialog = document.getElementById("nameDialog");
const nameInput = document.getElementById("nameInput");
let name = (localStorage.name || "").trim().slice(0, MAX_NAME);
const showName = () => (renameBtn.textContent = "you: " + (name || "?") + " \u{270E}");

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
  showName();
  nameDialog.close();
  input.focus();
};
// First visit: a name is required, so Esc can't dismiss the dialog
nameDialog.addEventListener("cancel", (e) => {
  if (!name) e.preventDefault();
});
renameBtn.onclick = askName;
showName();
if (!name) askName();

// Hand-picked hues that stay distinguishable from each other on the cream background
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

// navigator.clipboard needs HTTPS off localhost, so fall back to execCommand
const copyText = (t, btn) => {
  const ok = () => {
    btn.textContent = "copied";
    setTimeout(() => (btn.textContent = "copy"), 1200);
  };
  if (navigator.clipboard && window.isSecureContext)
    return navigator.clipboard.writeText(t).then(ok);
  const ta = document.createElement("textarea");
  ta.value = t;
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  ta.remove();
  ok();
};

let last = null;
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

const buildFile = (f, mine) => {
  const wrap = document.createElement("div");
  wrap.className = "file-card" + (f.online === false ? " offline" : "");
  wrap.dataset.fileId = f.id;
  if (isPlayable(f)) wrap.appendChild(buildAudioPlayer(f, mine));
  if (f.inline && f.online !== false) {
    const img = document.createElement("img");
    img.className = "preview";
    img.src = "/files/" + f.id + "?inline";
    img.alt = f.name;
    img.loading = "lazy";
    wrap.appendChild(img);
  }
  const link = document.createElement("a");
  link.className = "file";
  link.href = "/files/" + f.id;
  link.download = f.name;
  link.onclick = (e) => {
    if (wrap.classList.contains("offline")) e.preventDefault();
  };
  const ico = document.createElement("span");
  ico.className = "file-ico";
  const ext = f.name.includes(".") ? f.name.split(".").pop() : "file";
  ico.textContent = ext.slice(0, 4);
  const info = document.createElement("span");
  const fname = document.createElement("div");
  fname.className = "file-name";
  fname.textContent = f.name;
  const fsize = document.createElement("div");
  fsize.className = "file-size";
  const hint = mine ? "shared from your tab, keep it open" : "download";
  fsize.textContent =
    formatSize(f.size) + " \u{00B7} " + (f.online === false ? "sender offline" : hint);
  info.append(fname, fsize);
  link.append(ico, info);
  wrap.appendChild(link);
  return wrap;
};

const postJson = (url, body) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);

const actionButton = (label, onClick) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "copy";
  b.textContent = label;
  b.onclick = () => onClick(b);
  return b;
};

const fillBody = (body, text) => {
  body.innerHTML = renderMarkdown(text);
  body
    .querySelectorAll(".code .copy")
    .forEach(
      (b) => (b.onclick = () => copyText(b.closest(".code").querySelector("pre").textContent, b))
    );
};

const startEdit = (row, m) => {
  const body = row.querySelector(".md");
  if (!body || row.classList.contains("editing")) return;
  row.classList.add("editing");
  const box = document.createElement("textarea");
  box.className = "edit-box";
  box.value = m.text;
  const hint = document.createElement("div");
  hint.className = "edit-hint";
  hint.textContent = "Enter to save \u{00B7} Esc to cancel";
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
    if (!r || !r.ok) return alert("Could not edit the message.");
    stop();
  };
  body.hidden = true;
  body.after(box, hint);
  box.focus();
};

const deleteMessage = async (m) => {
  if (!confirm("Delete this message for everyone?")) return;
  const r = await postJson("/delete", { id: m.id });
  if (!r || !r.ok) alert("Could not delete the message.");
};

const buildActions = (m) => {
  const bar = document.createElement("div");
  bar.className = "actions";
  if (!m.file) bar.append(actionButton("copy", (b) => copyText(m.current, b)));
  if (m.mine && !m.file && !isEmojiOnly(m.text))
    bar.append(actionButton("edit", () => startEdit(bar.closest(".row"), m)));
  if (m.mine) bar.append(actionButton("delete", () => deleteMessage(m)));
  return bar;
};

const buildBubble = (m) => {
  const bubble = document.createElement("div");
  bubble.title = new Date(m.at).toLocaleString();
  if (m.file) {
    bubble.className = "bubble";
    bubble.appendChild(buildFile(m.file, m.mine));
  } else if (isEmojiOnly(m.text)) {
    bubble.className = "bubble emoji";
    bubble.textContent = m.text.trim();
  } else {
    bubble.className = "bubble";
    const body = document.createElement("div");
    body.className = "md";
    fillBody(body, m.text);
    bubble.appendChild(body);
  }
  bubble.prepend(buildActions(m));
  return bubble;
};

const metaText = (m) =>
  " \u{00B7} " +
  new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) +
  (m.editedAt ? " \u{00B7} edited" : "");

const byId = new Map(); // message id -> { row, m }

const render = (m) => {
  if (byId.has(m.id)) return;
  const msg = { ...m, current: m.text };
  const cont = last && last.name === m.name && m.at - last.at < GROUP_MS;
  last = m;

  const row = document.createElement("div");
  row.className = "row" + (m.mine ? " me" : "") + (cont ? " cont" : "");
  row.dataset.name = m.name;
  row.style.setProperty("--h", hue(m.name));
  const avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.textContent = m.name.slice(0, 1).toUpperCase();
  const stack = document.createElement("div");
  stack.className = "stack";
  const meta = document.createElement("div");
  meta.className = "meta";
  const who = document.createElement("b");
  who.textContent = m.name;
  const when = document.createElement("span");
  when.textContent = metaText(m);
  meta.append(who, when);
  stack.append(meta, buildBubble(msg));
  row.append(avatar, stack);
  byId.set(m.id, { row, m: msg });

  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  log.appendChild(row);
  if (atBottom || m.mine) log.scrollTop = log.scrollHeight;
};

const applyEdit = ({ id, text, editedAt }) => {
  const entry = byId.get(id);
  if (!entry) return;
  entry.m.text = text;
  entry.m.current = text;
  entry.m.editedAt = editedAt;
  const body = entry.row.querySelector(".md");
  if (body) fillBody(body, text);
  entry.row.querySelector(".meta span").textContent = metaText(entry.m);
};

const applyDelete = ({ id }) => {
  const entry = byId.get(id);
  if (!entry) return;
  const next = entry.row.nextElementSibling;
  const prev = entry.row.previousElementSibling;
  // Keep the sender's name and avatar visible on the message that now starts their group.
  if (next && next.classList.contains("cont") && (!prev || prev.dataset.name !== next.dataset.name))
    next.classList.remove("cont");
  entry.row.remove();
  byId.delete(id);
};

const resetLog = () => {
  log.replaceChildren();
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
  status.classList.toggle("on", on);
  reconnectBtn.hidden = on;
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
    clientId = JSON.parse(e.data).clientId;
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
  streamHooks.forEach((hook) => hook(es));
};
reconnectBtn.onclick = connect;

const send = async () => {
  const text = input.value;
  if (!text.trim()) return;
  input.value = "";
  const r = await fetch("/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, text }),
  }).catch(() => null);
  if (!r || !r.ok) {
    input.value = text;
    alert("Send failed - is the server running?");
  }
};
const sendBtn = document.getElementById("sendBtn");
const fileInput = document.getElementById("fileInput");
// Files never leave this tab until someone downloads them; then the server relays the bytes.
const myFiles = new Map();
let clientId = null;

const shareOne = async (file) => {
  if (!clientId) return alert("Not connected yet, try again in a second.");
  const r = await fetch("/offer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      clientId,
      name,
      file: { name: file.name, size: file.size, type: file.type },
    }),
  }).catch(() => null);
  if (!r || !r.ok) return alert("Could not share " + file.name);
  const { fileId } = await r.json();
  myFiles.set(fileId, file);
};

const pushFile = (fileId, transferId) => {
  const file = myFiles.get(fileId);
  if (!file) return;
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/push/" + transferId);
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable)
      sendBtn.textContent = "\u{2191} " + Math.round((e.loaded / e.total) * 100) + "%";
  };
  xhr.onloadend = () => (sendBtn.textContent = "Send");
  xhr.send(file);
};

const markOffline = (ids) =>
  ids.forEach((id) => {
    const card = document.querySelector('[data-file-id="' + id + '"]');
    if (!card) return;
    card.classList.add("offline");
    card.querySelector(".preview")?.remove();
    const size = card.querySelector(".file-size");
    size.textContent = size.textContent.replace(/[^\u{00B7}]*$/u, " sender offline");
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

document.getElementById("form").onsubmit = (e) => {
  e.preventDefault();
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
