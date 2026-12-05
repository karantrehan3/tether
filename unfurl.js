// Link previews. The host fetches the page itself, so it must never be steered at the LAN it
// sits on: every DNS answer (including after redirects) has to be a public address.
const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns");
const net = require("node:net");

const TIMEOUT_MS = 4000;
const MAX_HTML = 512 * 1024;
const MAX_IMAGE = 1024 * 1024;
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

const fetchLimited = (href, limit, redirects = MAX_REDIRECTS) =>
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
    const req = lib.get(
      url,
      { lookup: safeLookup, headers: { "User-Agent": USER_AGENT } },
      (res) => {
        const location = res.headers.location;
        if (res.statusCode >= 300 && res.statusCode < 400 && location) {
          res.resume();
          if (!redirects) return reject(new Error("too many redirects"));
          return resolve(fetchLimited(new URL(location, url).href, limit, redirects - 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error("status " + res.statusCode));
        }
        const chunks = [];
        let size = 0;
        const done = () =>
          resolve({
            type: String(res.headers["content-type"] || "")
              .split(";")[0]
              .trim()
              .toLowerCase(),
            body: Buffer.concat(chunks),
            url: url.href,
            complete: size <= limit,
          });
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size <= limit) return chunks.push(chunk);
          req.destroy();
          done(); // enough of the page to read its <head>
        });
        res.on("end", done);
        res.on("error", reject);
      }
    );
    const timer = setTimeout(() => req.destroy(new Error("timeout")), TIMEOUT_MS);
    req.on("close", () => clearTimeout(timer));
    req.on("error", reject);
  });

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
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
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const attr = (tag, name) => {
  const m = tag.match(new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "i"));
  return m ? (m[1] ?? m[2]) : "";
};

const readMeta = (html) => {
  const meta = {};
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const key = (attr(tag, "property") || attr(tag, "name")).toLowerCase();
    const content = attr(tag, "content");
    if (key && content && !(key in meta)) meta[key] = content;
  }
  return meta;
};

const fetchImage = async (href) => {
  try {
    const img = await fetchLimited(href, MAX_IMAGE);
    if (!img.complete || !IMAGE_TYPES.has(img.type)) return "";
    return "data:" + img.type + ";base64," + img.body.toString("base64");
  } catch {
    return "";
  }
};

// Video sites bury their meta tags under megabytes of script, but answer oEmbed with a small JSON
const MAX_OEMBED = 64 * 1024;
const OEMBED_PROVIDERS = [
  {
    hosts: /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i,
    endpoint: "https://www.youtube.com/oembed?format=json&url=",
    site: "YouTube",
  },
  {
    hosts: /(^|\.)vimeo\.com$/i,
    endpoint: "https://vimeo.com/api/oembed.json?url=",
    site: "Vimeo",
  },
];

const fromOembed = async (href, provider) => {
  const res = await fetchLimited(provider.endpoint + encodeURIComponent(href), MAX_OEMBED);
  if (!res.complete || res.type !== "application/json") return null;
  const data = JSON.parse(res.body.toString("utf8"));
  const title = clean(data.title, 200);
  if (!title) return null;
  return {
    url: href,
    site: provider.site,
    title,
    description: data.author_name ? clean("by " + data.author_name, 300) : "",
    image: data.thumbnail_url ? await fetchImage(String(data.thumbnail_url)) : "",
    video: true,
  };
};

const build = async (href) => {
  const provider = OEMBED_PROVIDERS.find((p) => p.hosts.test(new URL(href).hostname));
  if (provider) {
    const preview = await fromOembed(href, provider).catch(() => null);
    if (preview) return preview;
  }
  const page = await fetchLimited(href, MAX_HTML);
  if (page.type !== "text/html") return null;
  const html = page.body.toString("utf8");
  const meta = readMeta(html);
  const title = clean(
    meta["og:title"] ||
      meta["twitter:title"] ||
      (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1],
    200
  );
  if (!title) return null;
  const imageUrl = meta["og:image"] || meta["twitter:image"];
  return {
    url: href,
    site: clean(meta["og:site_name"], 80) || new URL(page.url).hostname,
    title,
    description: clean(
      meta["og:description"] || meta["twitter:description"] || meta.description,
      300
    ),
    image: imageUrl ? await fetchImage(new URL(decode(imageUrl), page.url).href) : "",
  };
};

const cache = new Map(); // url -> Promise<preview | null>
const unfurl = (href) => {
  if (!cache.has(href)) {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(
      href,
      build(href).catch(() => null)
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
