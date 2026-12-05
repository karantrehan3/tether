// Link previews. The host fetches the page itself, so it must never be steered at the LAN it
// sits on: every DNS answer (including after redirects) has to be a public address.
const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns");
const net = require("node:net");

const TIMEOUT_MS = 4000;
const MAX_HTML = 2 * 1024 * 1024; // read stops at </head>, so this only matters for script-heavy heads
const MAX_IMAGE = 512 * 1024;
const MAX_IN_FLIGHT = 4; // previews fetched at once; the rest wait their turn
const MAX_REDIRECTS = 3;
const CACHE_MAX = 200;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const ALLOWED_PORTS = new Set(["", "80", "443"]);
const USER_AGENT = "Mozilla/5.0 (compatible; TetherLinkPreview/1.0)";

// IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) are matched against the IPv4 ranges by BlockList itself
const blocked = new net.BlockList();
[
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
].forEach(([address, prefix]) => blocked.addSubnet(address, prefix, "ipv4"));
[
  ["::", 127],
  ["64:ff9b::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
].forEach(([address, prefix]) => blocked.addSubnet(address, prefix, "ipv6"));

const isPublic = ({ address, family }) => !blocked.check(address, family === 6 ? "ipv6" : "ipv4");

// Checked at connect time, so a DNS answer can't change between the check and the request
const safeLookup = (hostname, options, callback) =>
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || !addresses.every(isPublic))
      return callback(new Error("refusing to fetch a private address"));
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });

// GET a URL, keeping at most limit bytes. "until" can end the read early (e.g. at </head>), and
// "wantBody" can skip the body entirely for types we only describe (PDFs, archives, video).
const fetchLimited = (href, limit, opts = {}, redirects = MAX_REDIRECTS) =>
  new Promise((resolve, reject) => {
    const url = new URL(href);
    if (!["http:", "https:"].includes(url.protocol) || !ALLOWED_PORTS.has(url.port))
      return reject(new Error("unsupported URL"));
    // Node skips the lookup hook for IP-literal hosts, so check those here
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    const family = net.isIP(literal);
    if (family && !isPublic({ address: literal, family }))
      return reject(new Error("refusing to fetch a private address"));
    const lib = url.protocol === "https:" ? https : http;
    const headers = { "User-Agent": USER_AGENT, "Accept-Language": "en;q=0.9, *;q=0.5" };
    const req = lib.get(url, { lookup: safeLookup, headers }, (res) => {
      const location = res.headers.location;
      if (res.statusCode >= 300 && res.statusCode < 400 && location) {
        res.resume();
        if (!redirects) return reject(new Error("too many redirects"));
        return resolve(fetchLimited(new URL(location, url).href, limit, opts, redirects - 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error("status " + res.statusCode));
      }
      const type = String(res.headers["content-type"] || "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      const result = (chunks, complete) => ({
        type,
        body: Buffer.concat(chunks),
        url: url.href,
        complete,
        length: Number(res.headers["content-length"]) || 0,
        disposition: String(res.headers["content-disposition"] || ""),
      });
      if (opts.wantBody && !opts.wantBody(type)) {
        req.destroy();
        return resolve(result([], false));
      }
      const chunks = [];
      let size = 0;
      let settled = false;
      const finish = (complete) => {
        if (settled) return;
        settled = true;
        resolve(result(chunks, complete));
      };
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > limit) {
          req.destroy();
          return finish(false);
        }
        chunks.push(chunk);
        if (opts.until && opts.until(chunk)) {
          req.destroy();
          finish(false);
        }
      });
      res.on("end", () => finish(true));
      res.on("error", reject);
    });
    const timer = setTimeout(() => req.destroy(new Error("timeout")), TIMEOUT_MS);
    req.on("close", () => clearTimeout(timer));
    req.on("error", reject);
  });

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, e) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? match;
  });
const clean = (s, max) =>
  decode(String(s || ""))
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const attr = (tag, name) => {
  const m = tag.match(
    new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i")
  );
  return m ? (m[1] ?? m[2] ?? m[3]) : "";
};

const readMeta = (html) => {
  const meta = {};
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const key = (attr(tag, "property") || attr(tag, "name") || attr(tag, "itemprop")).toLowerCase();
    const content = attr(tag, "content");
    if (key && content && !(key in meta)) meta[key] = content;
  }
  return meta;
};

const oembedLink = (html) => {
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    if (/json\+oembed/i.test(attr(tag, "type")) && attr(tag, "href"))
      return decode(attr(tag, "href"));
  }
  return "";
};

const fetchImage = async (href) => {
  try {
    const img = await fetchLimited(href, MAX_IMAGE, { wantBody: (t) => IMAGE_TYPES.has(t) });
    if (!img.complete || !IMAGE_TYPES.has(img.type)) return null;
    return { type: img.type, body: img.body };
  } catch {
    return null;
  }
};

// ---- oEmbed: known endpoints for sites that render with JavaScript, plus discovery ----
const MAX_OEMBED = 64 * 1024;
const OEMBED_PROVIDERS = [
  {
    hosts: /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i,
    endpoint: "https://www.youtube.com/oembed?format=json&url=",
    site: "YouTube",
    video: true,
  },
  {
    hosts: /(^|\.)vimeo\.com$/i,
    endpoint: "https://vimeo.com/api/oembed.json?url=",
    site: "Vimeo",
    video: true,
  },
  {
    hosts: /(^|\.)(twitter\.com|x\.com)$/i,
    endpoint: "https://publish.twitter.com/oembed?omit_script=1&url=",
    site: "X",
  },
  {
    hosts: /(^|\.)spotify\.com$/i,
    endpoint: "https://open.spotify.com/oembed?url=",
    site: "Spotify",
  },
  {
    hosts: /(^|\.)soundcloud\.com$/i,
    endpoint: "https://soundcloud.com/oembed?format=json&url=",
    site: "SoundCloud",
  },
  {
    hosts: /(^|\.)tiktok\.com$/i,
    endpoint: "https://www.tiktok.com/oembed?url=",
    site: "TikTok",
    video: true,
  },
  { hosts: /(^|\.)reddit\.com$/i, endpoint: "https://www.reddit.com/oembed?url=", site: "Reddit" },
];

const fromOembed = async (href, endpointUrl, provider = {}) => {
  const res = await fetchLimited(endpointUrl, MAX_OEMBED);
  if (!res.complete || !/json/.test(res.type)) return null;
  const data = JSON.parse(res.body.toString("utf8"));
  // Posts (X, Reddit) have no title: their text is inside the embed HTML
  const text = clean(data.html, 300);
  const title = clean(data.title, 200) || (data.author_name ? clean(data.author_name, 200) : "");
  if (!title && !text) return null;
  return {
    url: href,
    site: provider.site || clean(data.provider_name, 80) || new URL(href).hostname,
    title: title || text.slice(0, 200),
    description: data.title ? (data.author_name ? clean("by " + data.author_name, 300) : "") : text,
    image: data.thumbnail_url
      ? await fetchImage(new URL(String(data.thumbnail_url), href).href)
      : "",
    video: Boolean(provider.video || data.type === "video"),
  };
};

const fileName = (res) => {
  const fromHeader = res.disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i);
  const raw = fromHeader
    ? fromHeader[1]
    : new URL(res.url).pathname.split("/").filter(Boolean).pop() || "";
  try {
    return clean(decodeURIComponent(raw), 120);
  } catch {
    return clean(raw, 120);
  }
};

const KB = 1024;
const sizeText = (b) =>
  !b ? "" : b < KB * KB ? Math.ceil(b / KB) + " KB" : (b / KB / KB).toFixed(1) + " MB";

// Direct links to images or files: describe them from the response headers
const fromFile = (href, res) => {
  const host = new URL(res.url).hostname;
  const image =
    IMAGE_TYPES.has(res.type) && res.complete && res.body.length <= MAX_IMAGE
      ? { type: res.type, body: res.body }
      : null;
  return {
    url: href,
    site: host,
    title: fileName(res) || host,
    description: [res.type || "file", sizeText(res.length)].filter(Boolean).join(" \u{B7} "),
    image,
  };
};

const fromHtml = async (href, page) => {
  const html = page.body.toString("utf8");
  const meta = readMeta(html);
  const discovered = oembedLink(html);
  const ogTitle = meta["og:title"] || meta["twitter:title"];
  if (!ogTitle && discovered) {
    const viaOembed = await fromOembed(href, new URL(discovered, page.url).href).catch(() => null);
    if (viaOembed) return viaOembed;
  }
  const where = new URL(page.url);
  const title = clean(ogTitle || (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1], 200);
  const imageUrl = meta["og:image"] || meta["og:image:url"] || meta["twitter:image"] || meta.image;
  return {
    url: href,
    site: clean(meta["og:site_name"], 80) || where.hostname,
    title: title || where.hostname + where.pathname.replace(/\/$/, ""),
    description: clean(
      meta["og:description"] || meta["twitter:description"] || meta.description,
      300
    ),
    image: imageUrl ? await fetchImage(new URL(decode(imageUrl), page.url).href) : null,
    video: String(meta["og:type"] || "").startsWith("video"),
  };
};

const isHtml = (type) => type === "text/html" || type === "application/xhtml+xml";

const build = async (href) => {
  const provider = OEMBED_PROVIDERS.find((p) => p.hosts.test(new URL(href).hostname));
  if (provider) {
    const endpoint = provider.endpoint + encodeURIComponent(href);
    const preview = await fromOembed(href, endpoint, provider).catch(() => null);
    if (preview) return preview;
  }
  const res = await fetchLimited(href, MAX_HTML, {
    wantBody: (type) => isHtml(type) || IMAGE_TYPES.has(type),
    until: (chunk) => chunk.includes("</head>"),
  });
  return isHtml(res.type) ? fromHtml(href, res) : fromFile(href, res);
};

// Sites that refuse bots (403, captchas, timeouts) still get a plain card; private hosts never do
const BLOCKED_ERRORS = /private address|unsupported URL/;
const decodeSafe = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const basicCard = (href) => {
  const url = new URL(href);
  const path = decodeSafe(url.pathname).replace(/\/$/, "");
  return {
    url: href,
    site: url.hostname,
    title: clean(url.hostname.replace(/^www\./, "") + path, 200),
    description: "",
    image: null,
  };
};

let inFlight = 0;
const waiting = [];
const limited = async (task) => {
  if (inFlight >= MAX_IN_FLIGHT) await new Promise((resolve) => waiting.push(resolve));
  inFlight++;
  try {
    return await task();
  } finally {
    inFlight--;
    waiting.shift()?.();
  }
};

const cache = new Map(); // url -> Promise<preview | null>
const unfurl = (href) => {
  if (!cache.has(href)) {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(
      href,
      limited(() => build(href)).catch((err) =>
        BLOCKED_ERRORS.test(err.message) ? null : basicCard(href)
      )
    );
  }
  return cache.get(href);
};

const URL_RE = /https?:\/\/[^\s<>()"']+/;
const firstUrl = (text) => {
  const m = String(text).match(URL_RE);
  return m ? m[0].replace(/[.,;:!?\]]+$/, "") : "";
};

module.exports = { unfurl, firstUrl };
