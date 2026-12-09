#!/usr/bin/env node
const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const os = require("node:os");
const crypto = require("node:crypto");
const { unfurl, firstUrl } = require("./unfurl");
const { createSelfSignedCert } = require("./cert");
const banner = require("./banner");
const qr = require("./qr");

const PORT = Number(process.env.PORT) || 8787;
const MAX_MESSAGES = 500;
const MAX_TEXT = 20000;
const MAX_BODY = 64 * 1024;
const MAX_CLIENTS = 64;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const LOGIN_LIMIT = { max: 5, windowMs: 60_000 };
const SEND_LIMIT = { max: 30, windowMs: 10_000 };
// One cookie per port, so two hosts on one machine don't overwrite each other's logins
let COOKIE = "tether_" + PORT;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 1000;
const MAX_PORT_TRIES = 10;
const PREVIEW_IMAGES_MAX = 64;
// HTTPS is the default because browsers only allow the mic and camera on secure pages
const WANT_HTTPS = !process.argv.includes("--http") && process.env.TETHER_HTTPS !== "0";
const CERT_DIR = path.join(os.homedir(), ".tether");
const CERT_DAYS = 825;
const MB = 1024 * 1024;
const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const INLINE_MAX = 10 * MB;
const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime", "video/ogg"]);
const PULL_TIMEOUT_MS = 20_000;
const MAX_CALL = 6; // full mesh: every member sends to every other member
const MAX_SIGNAL = 32 * 1024;
const TYPING_LIMIT = { max: 20, windowMs: 10_000 };
const UNFURL = process.env.TETHER_UNFURL !== "0";
const SIGNAL_LIMIT = { max: 400, windowMs: 10_000 }; // ICE candidates come in bursts

const randomCode = (n) =>
  Array.from(crypto.randomBytes(n), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
const ACCESS_CODE = (process.env.TETHER_CODE || randomCode(8)).toUpperCase();
const sea = (() => {
  try {
    const s = require("node:sea");
    return s.isSea() ? s : null;
  } catch {
    return null;
  }
})();
const readApp = (f) =>
  sea ? sea.getAsset(f, "utf8") : fs.readFileSync(path.join(__dirname, "app", f), "utf8");
const asset = (f, type) => ({ body: readApp(f), type });
const PUBLIC_ASSETS = { "/login.css": asset("login.css", "text/css; charset=utf-8") };
const PRIVATE_ASSETS = {
  "/": asset("index.html", "text/html; charset=utf-8"),
  "/style.css": asset("style.css", "text/css; charset=utf-8"),
  "/markdown.js": asset("markdown.js", "text/javascript; charset=utf-8"),
  "/icons.js": asset("icons.js", "text/javascript; charset=utf-8"),
  "/main.js": asset("main.js", "text/javascript; charset=utf-8"),
  "/media.js": asset("media.js", "text/javascript; charset=utf-8"),
  "/voice.js": asset("voice.js", "text/javascript; charset=utf-8"),
  "/call.js": asset("call.js", "text/javascript; charset=utf-8"),
};

const messages = [];
// Message ids restart with the server; clients key "delete for me" by this run's id
const INSTANCE = crypto.randomBytes(8).toString("hex");
const sessions = new Map(); // id -> expiresAt
const previewImages = new Map(); // content hash -> { type, body }, least recently added first
const hits = new Map();
const clientsById = new Map(); // clientId -> { res, session }
const offers = new Map(); // fileId -> { meta, owner: clientId }
const pending = new Map(); // transferId -> { res, offer, timer, inline }
const callMembers = new Map(); // clientId -> { name }
let nextId = 1;

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)),
    y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const limited = (key, { max, windowMs }) => {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
  hits.set(key, [...recent, now]);
  return recent.length >= max;
};

const SECURITY_HEADERS = {
  "Content-Security-Policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(self), microphone=(self), display-capture=(self), geolocation=()",
  "Cache-Control": "no-store",
};

const send = (res, status, body = "", headers = {}) => {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    ...headers,
  });
  res.end(body);
};

// Only answer to IP literals, localhost, mDNS (.local) and Tailscale names: blocks DNS-rebinding attacks.
const allowedHost = (host = "") => {
  const h = host
    .replace(/:\d+$/, "")
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  return (
    h === "localhost" ||
    /^[\d.]+$/.test(h) ||
    h.includes(":") ||
    h.endsWith(".local") ||
    h.endsWith(".ts.net")
  );
};

// Browsers send Sec-Fetch-Site on every request; fall back to Origin for older clients and curl
const sameOrigin = (req) => {
  const site = req.headers["sec-fetch-site"];
  if (site) return site === "same-origin" || site === "none";
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
};

const getCookie = (req, name) => {
  const match = (req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(name + "="));
  return match ? match.slice(name.length + 1) : "";
};
const isAuthed = (req) => (sessions.get(getCookie(req, COOKIE)) || 0) > Date.now();

const startSession = (res) => {
  const id = crypto.randomBytes(32).toString("hex");
  if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
  sessions.set(id, Date.now() + SESSION_TTL_MS);
  send(res, 303, "", {
    Location: "/",
    "Set-Cookie":
      COOKIE +
      "=" +
      id +
      "; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800" +
      (USE_HTTPS ? "; Secure" : ""),
  });
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c) => {
      body += c;
      if (body.length > MAX_BODY) {
        reject(new Error("too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });

const loginHtml = readApp("login.html");
const loginPage = (error) =>
  loginHtml.replace("<!--ERROR-->", error ? '<p class="err">' + error + "</p>" : "");

const handleLogin = async (req, res, ip) => {
  if (limited("login:" + ip, LOGIN_LIMIT))
    return send(res, 429, loginPage("Too many attempts. Wait a minute."), {
      "Content-Type": "text/html; charset=utf-8",
      "Retry-After": "60",
    });
  const code = new URLSearchParams(await readBody(req)).get("code") || "";
  if (!safeEqual(code.trim().toUpperCase(), ACCESS_CODE))
    return send(res, 401, loginPage("Wrong code."), { "Content-Type": "text/html; charset=utf-8" });
  startSession(res);
};

const handleSend = async (req, res, ip) => {
  if (!(req.headers["content-type"] || "").startsWith("application/json")) return send(res, 415);
  if (limited("send:" + ip, SEND_LIMIT)) return send(res, 429, "slow down");
  const { name, text } = JSON.parse(await readBody(req));
  if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT)
    return send(res, 400, "bad message");
  const msg = {
    owner: sessionOf(req),
    id: nextId++,
    name: String(name || "anon").slice(0, 40),
    text,
    at: Date.now(),
  };
  broadcast(msg);
  addPreview(msg);
  send(res, 204);
};

// Fetch a link preview in the background, then attach it to the message for everyone
const addPreview = (msg) => {
  const url = UNFURL && firstUrl(msg.text);
  if (!url) return;
  unfurl(url).then((found) => {
    const i = messages.findIndex((m) => m.id === msg.id);
    if (!found || i < 0 || firstUrl(messages[i].text) !== url) return;
    const preview = { ...found, image: storePreviewImage(found.image) };
    messages[i] = { ...messages[i], preview };
    sendAll("unfurl", { id: msg.id, preview });
  });
};

// Preview images are served from here rather than inlined, so the history stays small
const storePreviewImage = (image) => {
  if (!image) return "";
  const id = crypto.createHash("sha256").update(image.body).digest("hex").slice(0, 32);
  previewImages.delete(id);
  previewImages.set(id, image);
  if (previewImages.size > PREVIEW_IMAGES_MAX)
    previewImages.delete(previewImages.keys().next().value);
  return "/preview/" + id;
};

const servePreviewImage = (res, id) => {
  const image = previewImages.get(id);
  if (!image) return send(res, 404);
  send(res, 200, image.body, {
    "Content-Type": image.type,
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "private, max-age=86400, immutable",
  });
};

// Typing indicator: relayed to everyone else, never stored
const handleTyping = async (req, res, ip) => {
  if (limited("typing:" + ip, TYPING_LIMIT)) return send(res, 429, "slow down");
  const { clientId, name } = await readJson(req);
  if (!callerOf(req, clientId)) return send(res, 403, "unknown client");
  const data = { id: clientId, name: String(name || "anon").slice(0, 40) };
  clientsById.forEach(({ res: other }, id) => id !== clientId && sendEvent(other, "typing", data));
  send(res, 204);
};

// Messages remember the session that wrote them; that id never leaves the server.
const view = (m, session) => {
  const { owner, ...pub } = withOnline(m);
  return { ...pub, mine: owner === session };
};
const sendAll = (event, data) => clientsById.forEach(({ res }) => sendEvent(res, event, data));

const broadcast = (msg) => {
  messages.push(msg);
  if (messages.length > MAX_MESSAGES) messages.shift();
  clientsById.forEach(({ res, session }) =>
    res.write("data: " + JSON.stringify(view(msg, session)) + "\n\n")
  );
};

const readJson = async (req) => {
  if (!(req.headers["content-type"] || "").startsWith("application/json")) throw new Error("415");
  return JSON.parse(await readBody(req));
};

const ownMessage = (req, id) => {
  const msg = messages.find((m) => m.id === id);
  return msg && msg.owner === sessionOf(req) ? msg : null;
};

const handleEdit = async (req, res, ip) => {
  if (limited("send:" + ip, SEND_LIMIT)) return send(res, 429, "slow down");
  const { id, text } = await readJson(req);
  if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT)
    return send(res, 400, "bad message");
  const msg = ownMessage(req, id);
  if (!msg || msg.file || msg.call || msg.deleted) return send(res, 403, "not your message");
  const { preview, ...rest } = msg;
  const edited = { ...rest, text, editedAt: Date.now() };
  messages[messages.indexOf(msg)] = edited;
  sendAll("edit", { id, text, editedAt: edited.editedAt });
  addPreview(edited);
  send(res, 204);
};

const handleDelete = async (req, res, ip) => {
  if (limited("send:" + ip, SEND_LIMIT)) return send(res, 429, "slow down");
  const { id } = await readJson(req);
  const msg = ownMessage(req, id);
  if (!msg || msg.deleted) return send(res, 403, "not your message");
  if (msg.file) offers.delete(msg.file.id);
  // Deleted for everyone: keep a placeholder in the history, drop the content
  const { owner, name, at } = msg;
  messages[messages.indexOf(msg)] = { owner, id, name, at, text: "", deleted: true };
  sendAll("delete", { id });
  send(res, 204);
};

const cleanName = (raw) => {
  let decoded = "";
  try {
    decoded = decodeURIComponent(raw || "");
  } catch {
    decoded = "";
  }
  return (
    decoded
      .replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, "_")
      .replace(/^\.+/, "")
      .slice(0, 200) || "file"
  );
};

const sendEvent = (res, event, data) =>
  res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n");
const sessionOf = (req) => getCookie(req, COOKIE);
const newId = () => crypto.randomBytes(16).toString("hex");

const fileHeaders = (meta, inline) => ({
  ...SECURITY_HEADERS,
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Content-Type": inline ? meta.type : "application/octet-stream",
  "Content-Length": meta.size,
  "Content-Disposition":
    (inline ? "inline" : "attachment") + "; filename*=UTF-8''" + encodeURIComponent(meta.name),
});

const MAX_DURATION_S = 24 * 60 * 60;
const cleanDuration = (raw) => {
  const s = Math.round(Number(raw));
  return Number.isFinite(s) && s > 0 && s <= MAX_DURATION_S ? s : undefined;
};

// A small JPEG the sender's tab drew, plus the real pixel size, so bubbles get their shape at once
const MAX_THUMB = 40 * 1024;
const MAX_SIDE = 20_000;
const THUMB_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/;
const cleanPreview = (file) => {
  const w = Number(file.w);
  const h = Number(file.h);
  const sized = [w, h].every((n) => Number.isInteger(n) && n > 0 && n <= MAX_SIDE);
  const thumb =
    typeof file.thumb === "string" && file.thumb.length <= MAX_THUMB && THUMB_RE.test(file.thumb);
  return { ...(sized && { w, h }), ...(thumb && { thumb: file.thumb }) };
};

// The sender's tab keeps the File; we only announce it. Bytes flow later, on demand, straight through.
const handleOffer = async (req, res, ip) => {
  if (!(req.headers["content-type"] || "").startsWith("application/json")) return send(res, 415);
  if (limited("send:" + ip, SEND_LIMIT)) return send(res, 429, "slow down");
  const { clientId, name, file } = JSON.parse(await readBody(req));
  const owner = clientsById.get(clientId);
  if (!owner || owner.session !== sessionOf(req)) return send(res, 403, "unknown client");
  const size = Number(file && file.size);
  if (!Number.isSafeInteger(size) || size < 0) return send(res, 400, "bad file size");
  const type = String(file.type || "")
    .toLowerCase()
    .slice(0, 100);
  const meta = {
    id: newId(),
    name: cleanName(encodeURIComponent(String(file.name || ""))),
    size,
    type,
    inline: INLINE_TYPES.has(type) && size <= INLINE_MAX,
    video: VIDEO_TYPES.has(type),
    duration: cleanDuration(file.duration),
    ...cleanPreview(file),
  };
  offers.set(meta.id, { meta, owner: clientId });
  broadcast({
    owner: sessionOf(req),
    id: nextId++,
    name: String(name || "anon").slice(0, 40),
    text: "",
    file: { ...meta, online: true },
    at: Date.now(),
  });
  send(res, 200, JSON.stringify({ fileId: meta.id }), { "Content-Type": "application/json" });
};

const serveFile = (req, res, id, ip) => {
  if (limited("pull:" + ip, SEND_LIMIT)) return send(res, 429, "slow down");
  const offer = offers.get(id);
  const owner = offer && clientsById.get(offer.owner);
  if (!owner) return send(res, 410, "The sender is offline, so this file is no longer available.");
  const transferId = newId();
  const timer = setTimeout(() => {
    pending.delete(transferId);
    send(res, 504, "The sender did not respond.");
  }, PULL_TIMEOUT_MS);
  const inline =
    (offer.meta.inline || offer.meta.video) &&
    new URL(req.url, "http://x").searchParams.has("inline");
  pending.set(transferId, { res, offer, timer, inline });
  res.on("close", () => {
    clearTimeout(timer);
    pending.delete(transferId);
  });
  sendEvent(owner.res, "pull", { fileId: id, transferId });
};

const handlePush = (req, res, transferId) => {
  const p = pending.get(transferId);
  const owner = p && clientsById.get(p.offer.owner);
  if (!p || !owner || owner.session !== sessionOf(req)) {
    req.resume();
    return send(res, 410, "transfer not found");
  }
  if (Number(req.headers["content-length"]) !== p.offer.meta.size) {
    req.resume();
    return send(res, 400, "size mismatch");
  }
  pending.delete(transferId);
  clearTimeout(p.timer);
  p.res.writeHead(200, fileHeaders(p.offer.meta, p.inline));
  req.pipe(p.res);
  req.on("aborted", () => p.res.destroy());
  req.on("error", () => p.res.destroy());
  p.res.on("close", () => {
    if (!p.res.writableFinished) req.destroy();
  });
  req.on("end", () => send(res, 204));
};

// Calls: the server only relays WebRTC setup messages; audio and video go device to device.
const callState = () => ({
  members: [...callMembers].map(([id, { name }]) => ({ id, name })),
});
const announceCall = () => sendAll("call", callState());

const callerOf = (req, clientId) => {
  const client = clientsById.get(clientId);
  return client && client.session === sessionOf(req) ? client : null;
};

const handleCallJoin = async (req, res) => {
  const { clientId, name, video } = await readJson(req);
  if (!callerOf(req, clientId)) return send(res, 403, "unknown client");
  if (!callMembers.has(clientId) && callMembers.size >= MAX_CALL)
    return send(res, 409, "call is full");
  const peers = callState().members.filter((m) => m.id !== clientId);
  const member = String(name || "anon").slice(0, 40);
  callMembers.set(clientId, { name: member });
  logCallJoin(req, member, Boolean(video));
  announceCall();
  send(res, 200, JSON.stringify({ peers }), { "Content-Type": "application/json" });
};

const leaveCall = (clientId) => {
  if (!callMembers.delete(clientId)) return;
  if (!callMembers.size) endCallLog();
  announceCall();
};

// Each call is one entry in the chat: who started it, everyone who joined, how long it ran
let activeCall = null; // { id, call }
const updateCallLog = (call) => {
  const i = messages.findIndex((m) => m.id === activeCall.id);
  activeCall = { ...activeCall, call };
  if (i < 0) return;
  messages[i] = { ...messages[i], call };
  sendAll("call-log", { id: activeCall.id, call });
};

const logCallJoin = (req, member, video) => {
  if (!activeCall) {
    const msg = {
      owner: sessionOf(req),
      id: nextId++,
      name: member,
      text: "",
      call: { video, startedBy: member, people: [member], startedAt: Date.now(), endedAt: 0 },
      at: Date.now(),
    };
    activeCall = { id: msg.id, call: msg.call };
    return broadcast(msg);
  }
  const { call } = activeCall;
  if (!call.people.includes(member)) updateCallLog({ ...call, people: [...call.people, member] });
};

const endCallLog = () => {
  if (!activeCall) return;
  updateCallLog({ ...activeCall.call, endedAt: Date.now() });
  activeCall = null;
};

const handleCallLeave = async (req, res) => {
  const { clientId } = await readJson(req);
  if (!callerOf(req, clientId)) return send(res, 403, "unknown client");
  leaveCall(clientId);
  send(res, 204);
};

const handleSignal = async (req, res, ip) => {
  if (limited("signal:" + ip, SIGNAL_LIMIT)) return send(res, 429, "slow down");
  const { clientId, to, data } = await readJson(req);
  if (!callerOf(req, clientId)) return send(res, 403, "unknown client");
  const target = clientsById.get(to);
  if (!callMembers.has(clientId) || !callMembers.has(to) || !target)
    return send(res, 409, "not in the call");
  if (!data || typeof data !== "object" || JSON.stringify(data).length > MAX_SIGNAL)
    return send(res, 400, "bad signal");
  sendEvent(target.res, "signal", { from: clientId, name: callMembers.get(clientId).name, data });
  send(res, 204);
};

const withOnline = (m) =>
  m.file ? { ...m, file: { ...m.file, online: offers.has(m.file.id) } } : m;

const handleEvents = (req, res) => {
  if (clientsById.size >= MAX_CLIENTS) return send(res, 503, "too many clients");
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": "text/event-stream",
    Connection: "keep-alive",
  });
  const clientId = newId();
  clientsById.set(clientId, { res, session: sessionOf(req) });
  sendEvent(res, "hello", { clientId, instance: INSTANCE });
  sendEvent(res, "call", callState());
  const session = sessionOf(req);
  messages.forEach((m) => res.write("data: " + JSON.stringify(view(m, session)) + "\n\n"));
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  req.on("close", () => {
    clearInterval(ping);
    clientsById.delete(clientId);
    leaveCall(clientId);
    const gone = [...offers].filter(([, o]) => o.owner === clientId).map(([id]) => id);
    gone.forEach((id) => offers.delete(id));
    if (gone.length) sendAll("gone", { ids: gone });
  });
};

const serveAsset = (res, { body, type }) => send(res, 200, body, { "Content-Type": type });

const route = async (req, res) => {
  const ip = req.socket.remoteAddress;
  const url = new URL(req.url, "http://x");
  if (!allowedHost(req.headers.host)) return send(res, 421, "misdirected request");
  if (req.method === "POST" && !sameOrigin(req))
    return send(res, 403, "cross-origin request blocked");

  if (req.method === "POST" && url.pathname === "/login") return handleLogin(req, res, ip);
  if (req.method === "GET" && url.pathname === "/" && url.searchParams.has("k")) {
    if (limited("login:" + ip, LOGIN_LIMIT)) return send(res, 429, "too many attempts");
    return safeEqual(url.searchParams.get("k").toUpperCase(), ACCESS_CODE)
      ? startSession(res)
      : send(res, 303, "", { Location: "/" });
  }
  const isGet = req.method === "GET";
  if (isGet && PUBLIC_ASSETS[url.pathname]) return serveAsset(res, PUBLIC_ASSETS[url.pathname]);
  if (!isAuthed(req)) {
    return url.pathname === "/" && req.method === "GET"
      ? send(res, 200, loginPage(), { "Content-Type": "text/html; charset=utf-8" })
      : send(res, 401, "unauthorised");
  }
  if (isGet && PRIVATE_ASSETS[url.pathname]) return serveAsset(res, PRIVATE_ASSETS[url.pathname]);
  if (req.method === "GET" && url.pathname === "/events") return handleEvents(req, res);
  if (req.method === "POST" && url.pathname === "/send") return handleSend(req, res, ip);
  if (req.method === "POST" && url.pathname === "/offer") return handleOffer(req, res, ip);
  if (req.method === "POST" && url.pathname === "/edit") return handleEdit(req, res, ip);
  if (req.method === "POST" && url.pathname === "/delete") return handleDelete(req, res, ip);
  if (req.method === "POST" && url.pathname === "/call/join") return handleCallJoin(req, res);
  if (req.method === "POST" && url.pathname === "/call/leave") return handleCallLeave(req, res);
  if (req.method === "POST" && url.pathname === "/typing") return handleTyping(req, res, ip);
  if (req.method === "POST" && url.pathname === "/signal") return handleSignal(req, res, ip);
  const pushMatch = url.pathname.match(/^\/push\/([a-f0-9]{32})$/);
  if (req.method === "POST" && pushMatch) return handlePush(req, res, pushMatch[1]);
  const previewMatch = url.pathname.match(/^\/preview\/([a-f0-9]{32})$/);
  if (req.method === "GET" && previewMatch) return servePreviewImage(res, previewMatch[1]);
  const fileMatch = url.pathname.match(/^\/files\/([a-f0-9]{32})$/);
  if (req.method === "GET" && fileMatch) return serveFile(req, res, fileMatch[1], ip);
  send(res, 404);
};

const lanIps = () =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => i.address);

// Before certs were kept per network, one cert lived directly in CERT_DIR. Adopt it if it
// matches this network, so devices that already accepted it are not warned again.
const adoptLegacyCert = (dir, san) => {
  const legacy = (f) => path.join(CERT_DIR, f);
  const matches =
    fs.existsSync(legacy("san.txt")) && fs.readFileSync(legacy("san.txt"), "utf8") === san;
  if (!matches || fs.existsSync(dir)) return;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  ["cert.pem", "key.pem"].forEach((f) => fs.renameSync(legacy(f), path.join(dir, f)));
  fs.rmSync(legacy("san.txt"));
};

// One self-signed cert per set of LAN addresses (one per network), kept across runs, so a
// device only has to accept it once per network, including after switching away and back.
const selfSignedCert = () => {
  const san = ["DNS:localhost", "IP:127.0.0.1", ...lanIps().map((ip) => "IP:" + ip)].join(",");
  const network = crypto.createHash("sha256").update(san).digest("hex").slice(0, 16);
  const dir = path.join(CERT_DIR, "certs", network);
  const certPath = path.join(dir, "cert.pem");
  const keyPath = path.join(dir, "key.pem");
  adoptLegacyCert(dir, san);
  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { cert, key } = createSelfSignedCert({
      commonName: "Tether (local)",
      dns: ["localhost"],
      ips: ["127.0.0.1", ...lanIps()],
      days: CERT_DAYS,
    });
    fs.writeFileSync(certPath, cert);
    fs.writeFileSync(keyPath, key, { mode: 0o600 });
    fs.chmodSync(keyPath, 0o600);
  }
  return { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) };
};

const tlsOptions = () => {
  if (process.env.TETHER_CERT && process.env.TETHER_KEY)
    return {
      cert: fs.readFileSync(process.env.TETHER_CERT),
      key: fs.readFileSync(process.env.TETHER_KEY),
    };
  try {
    return selfSignedCert();
  } catch {
    banner.printWarning(
      "Could not create a certificate in " +
        CERT_DIR +
        ", so Tether is running over plain HTTP.\n" +
        "Chat and files work; calls and voice notes need HTTPS. Set TETHER_CERT and TETHER_KEY to use your own.\n"
    );
    return null;
  }
};

const handler = (req, res) => {
  route(req, res).catch(() => {
    if (!res.headersSent) send(res, 400, "bad request");
  });
};

const tls = WANT_HTTPS ? tlsOptions() : null;
const USE_HTTPS = Boolean(tls);
const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
server.headersTimeout = 10_000;
server.requestTimeout = 0; // a streamed file can legitimately take minutes

// With HTTPS on, the same port also answers plain HTTP with a redirect, so an address typed
// without https:// still reaches the chat. The first byte tells them apart: TLS starts with 0x16.
const TLS_HANDSHAKE = 0x16;
const FIRST_BYTE_TIMEOUT_MS = 10_000;
const redirector = http.createServer((req, res) => {
  const host = req.headers.host || "";
  if (!allowedHost(host)) return send(res, 421, "misdirected request");
  send(res, 307, "", { Location: "https://" + host + req.url });
});
redirector.headersTimeout = 10_000;

const acceptBoth = (socket) => {
  socket.setTimeout(FIRST_BYTE_TIMEOUT_MS, () => socket.destroy());
  socket.on("error", () => socket.destroy());
  socket.once("data", (chunk) => {
    socket.setTimeout(0);
    socket.pause();
    socket.unshift(chunk);
    (chunk[0] === TLS_HANDSHAKE ? server : redirector).emit("connection", socket);
    process.nextTick(() => socket.resume());
  });
};
const listener = tls ? net.createServer(acceptBoth) : server;

setInterval(() => {
  const now = Date.now();
  hits.forEach((v, k) => {
    if (!v.some((t) => now - t < 60_000)) hits.delete(k);
  });
  sessions.forEach((expires, id) => expires <= now && sessions.delete(id));
}, 60_000).unref();

const onListening = (port) => {
  COOKIE = "tether_" + port;
  const scheme = tls ? "https" : "http";
  const ips = lanIps();
  const urls = ips.map((ip) => scheme + "://" + ip + ":" + port);
  const direct = scheme + "://" + (ips[0] || "localhost") + ":" + port + "/?k=" + ACCESS_CODE;
  const scannable = ips.length ? qr.encode(direct) : null;
  banner.printBanner({ urls, code: ACCESS_CODE, direct, secure: Boolean(tls), qr: scannable });
  if (tls) {
    const cert = new crypto.X509Certificate(tls.cert);
    banner.printCertHelp(cert.fingerprint256, cert.issuer === cert.subject);
  }
};

// Another Tether (or anything else) on this port: take the next free one, so two hosts on one
// machine simply become two separate rooms.
const listen = (port, triesLeft) => {
  const onUp = () => {
    listener.off("error", onError);
    onListening(port);
  };
  const onError = (err) => {
    listener.off("listening", onUp);
    if (err.code !== "EADDRINUSE" || !triesLeft) {
      console.error(
        err.code === "EADDRINUSE" ? "Ports " + PORT + "-" + port + " are busy." : err.message
      );
      process.exit(1);
    }
    listen(port + 1, triesLeft - 1);
  };
  listener.once("error", onError);
  listener.once("listening", onUp);
  listener.listen(port, "0.0.0.0");
};
listen(PORT, MAX_PORT_TRIES);
// Exit cleanly on SIGTERM so coverage data (and anything else on exit) is written
process.on("SIGTERM", () => process.exit(0));
