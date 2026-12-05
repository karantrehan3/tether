#!/usr/bin/env node
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT) || 8787;
const MAX_MESSAGES = 500;
const MAX_TEXT = 20000;
const MAX_BODY = 64 * 1024;
const MAX_CLIENTS = 64;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const LOGIN_LIMIT = { max: 5, windowMs: 60_000 };
const SEND_LIMIT = { max: 30, windowMs: 10_000 };
const COOKIE = "lanchat_session";
const MB = 1024 * 1024;
const MAX_FILE = (Number(process.env.MAX_FILE_MB) || 1024) * MB;
const MAX_STORAGE = (Number(process.env.MAX_STORAGE_MB) || 4096) * MB;
const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lan-chat-"));

const randomCode = (n) =>
  Array.from(crypto.randomBytes(n), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
const ACCESS_CODE = (process.env.LAN_CHAT_CODE || randomCode(8)).toUpperCase();
const appPage = fs.readFileSync(path.join(__dirname, "app.html"), "utf8");

const messages = [];
const clients = new Set();
const sessions = new Set();
const hits = new Map();
const files = new Map();
let storageUsed = 0;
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

const securityHeaders = (nonce) => ({
  "Content-Security-Policy": [
    "default-src 'none'",
    "script-src 'nonce-" + nonce + "'",
    "style-src 'unsafe-inline'",
    "img-src 'self' data:",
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
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cache-Control": "no-store",
});

const send = (res, status, body = "", headers = {}) => {
  res.writeHead(status, {
    ...securityHeaders(crypto.randomBytes(16).toString("base64")),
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
const isAuthed = (req) => sessions.has(getCookie(req, COOKIE));

const startSession = (res) => {
  const id = crypto.randomBytes(32).toString("hex");
  sessions.add(id);
  send(res, 303, "", {
    Location: "/",
    "Set-Cookie": COOKIE + "=" + id + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800",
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

const loginPage = (error) =>
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>LAN Chat</title>' +
  '<style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#f4f1ea;color:#1d1b18;font:15px/1.5 ui-sans-serif,-apple-system,"Segoe UI",sans-serif}' +
  "form{display:grid;gap:.8rem;padding:1.6rem;border:2px solid #1d1b18;border-radius:.8rem;background:#fffdf8;box-shadow:5px 5px 0 #1d1b18;width:min(22rem,90vw)}" +
  "h1{margin:0;font:700 1.1rem ui-monospace,Menlo,monospace;letter-spacing:.05em}p{margin:0;color:#6b655c;font-size:.9rem}" +
  "input{padding:.6rem .7rem;border:1.5px solid #1d1b18;border-radius:.5rem;font:600 1.2rem ui-monospace,Menlo,monospace;letter-spacing:.2em;text-transform:uppercase}" +
  "button{padding:.6rem;border:1.5px solid #1d1b18;border-radius:.5rem;background:#d9480f;color:#fff;font-weight:700;cursor:pointer;box-shadow:3px 3px 0 #1d1b18}" +
  '.err{color:#c92a2a;font-weight:600}</style></head><body><form method="post" action="/login">' +
  "<h1>LAN CHAT</h1><p>Enter the access code shown in the host's terminal.</p>" +
  (error ? '<p class="err">' + error + "</p>" : "") +
  '<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="32" required autofocus aria-label="Access code">' +
  '<button type="submit">Join</button></form></body></html>';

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
  broadcast({ id: nextId++, name: String(name || "anon").slice(0, 40), text, at: Date.now() });
  send(res, 204);
};

const broadcast = (msg) => {
  messages.push(msg);
  if (messages.length > MAX_MESSAGES) messages.shift();
  const data = "data: " + JSON.stringify(msg) + "\n\n";
  clients.forEach((c) => c.write(data));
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

const handleUpload = (req, res, ip) =>
  new Promise((resolve) => {
    if (!req.headers["x-filename"]) return resolve(send(res, 400, "missing filename"));
    if (limited("send:" + ip, SEND_LIMIT)) return resolve(send(res, 429, "slow down"));
    const declared = Number(req.headers["content-length"] || 0);
    if (declared > MAX_FILE) return resolve(send(res, 413, "file too large"));
    if (storageUsed + declared > MAX_STORAGE) return resolve(send(res, 507, "storage full"));

    const id = crypto.randomBytes(16).toString("hex");
    const dest = path.join(UPLOAD_DIR, id);
    const out = fs.createWriteStream(dest, { flags: "wx", mode: 0o600 });
    let size = 0;
    let failed = false;
    const fail = (status, text) => {
      if (failed) return;
      failed = true;
      req.unpipe(out);
      out.destroy();
      fs.rm(dest, { force: true }, () => {});
      req.resume();
      resolve(send(res, status, text));
    };
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_FILE || storageUsed + size > MAX_STORAGE) fail(413, "file too large");
    });
    req.on("aborted", () => fail(400, "upload aborted"));
    req.on("error", () => fail(400, "upload aborted"));
    out.on("error", () => fail(500, "could not save file"));
    out.on("finish", () => {
      if (failed) return;
      const type = String(req.headers["x-file-type"] || "").toLowerCase();
      const meta = {
        id,
        name: cleanName(req.headers["x-filename"]),
        size,
        type,
        inline: INLINE_TYPES.has(type),
      };
      files.set(id, { ...meta, path: dest });
      storageUsed += size;
      const name = (req.headers["x-sender"] ? cleanName(req.headers["x-sender"]) : "anon").slice(
        0,
        40
      );
      broadcast({ id: nextId++, name, text: "", file: meta, at: Date.now() });
      resolve(send(res, 204));
    });
    req.pipe(out);
  });

const serveFile = (req, res, id) => {
  const entry = files.get(id);
  if (!entry) return send(res, 404, "not found");
  const wantsInline = entry.inline && new URL(req.url, "http://x").searchParams.has("inline");
  res.writeHead(200, {
    ...securityHeaders("none"),
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Type": wantsInline ? entry.type : "application/octet-stream",
    "Content-Length": entry.size,
    "Content-Disposition":
      (wantsInline ? "inline" : "attachment") +
      "; filename*=UTF-8''" +
      encodeURIComponent(entry.name),
  });
  fs.createReadStream(entry.path)
    .on("error", () => res.destroy())
    .pipe(res);
};

const handleEvents = (req, res) => {
  if (clients.size >= MAX_CLIENTS) return send(res, 503, "too many clients");
  res.writeHead(200, {
    ...securityHeaders("none"),
    "Content-Type": "text/event-stream",
    Connection: "keep-alive",
  });
  messages.forEach((m) => res.write("data: " + JSON.stringify(m) + "\n\n"));
  clients.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  req.on("close", () => {
    clearInterval(ping);
    clients.delete(res);
  });
};

const serveApp = (res) => {
  const nonce = crypto.randomBytes(16).toString("base64");
  res.writeHead(200, { ...securityHeaders(nonce), "Content-Type": "text/html; charset=utf-8" });
  res.end(appPage.replace("<script>", '<script nonce="' + nonce + '">'));
};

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
  if (!isAuthed(req)) {
    return url.pathname === "/" && req.method === "GET"
      ? send(res, 200, loginPage(), { "Content-Type": "text/html; charset=utf-8" })
      : send(res, 401, "unauthorised");
  }
  if (req.method === "GET" && url.pathname === "/") return serveApp(res);
  if (req.method === "GET" && url.pathname === "/events") return handleEvents(req, res);
  if (req.method === "POST" && url.pathname === "/send") return handleSend(req, res, ip);
  if (req.method === "POST" && url.pathname === "/upload") return handleUpload(req, res, ip);
  const fileMatch = url.pathname.match(/^\/files\/([a-f0-9]{32})$/);
  if (req.method === "GET" && fileMatch) return serveFile(req, res, fileMatch[1]);
  send(res, 404);
};

const server = http.createServer((req, res) => {
  route(req, res).catch(() => {
    if (!res.headersSent) send(res, 400, "bad request");
  });
});
server.headersTimeout = 10_000;
server.requestTimeout = 0; // large uploads can legitimately take minutes

const cleanup = () => {
  fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);

setInterval(() => {
  const now = Date.now();
  hits.forEach((v, k) => {
    if (!v.some((t) => now - t < 60_000)) hits.delete(k);
  });
}, 60_000).unref();

server.listen(PORT, "0.0.0.0", () => {
  const ips = Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => i.address);
  console.log("LAN chat running. Open on any device on this network:");
  ips.forEach((ip) => console.log("  http://" + ip + ":" + PORT));
  console.log("\nAccess code: " + ACCESS_CODE);
  console.log("Files are kept in " + UPLOAD_DIR + " and deleted when the server stops.");
  console.log(
    "Or open directly: http://" + (ips[0] || "localhost") + ":" + PORT + "/?k=" + ACCESS_CODE
  );
});
