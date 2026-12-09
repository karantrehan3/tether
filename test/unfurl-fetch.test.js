// Link previews end to end, with the network replaced by canned responses. The real lookups
// would refuse 127.0.0.1, so http.get and https.get are swapped for fakes keyed by URL.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const https = require("node:https");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");

const routes = new Map();
const requested = [];

const fakeGet = (url, _opts, onResponse) => {
  const href = String(url);
  requested.push(href);
  const req = new EventEmitter();
  req.destroy = (err) => {
    req.destroyed = true;
    if (err) req.emit("error", err);
    req.emit("close");
  };
  const reply = routes.get(href);
  if (!reply) return req; // never answers: left to the timeout
  setTimeout(() => {
    if (req.destroyed) return;
    const res = new PassThrough();
    res.statusCode = reply.status || 200;
    res.headers = reply.headers || {};
    onResponse(res);
    res.end(reply.body || "");
  }, reply.delay || 0);
  return req;
};
http.get = fakeGet;
https.get = fakeGet;

const { unfurl } = require("../unfurl");

const html = (head) => "<html><head>" + head + "</head><body>ignored</body></html>";
const page = (head, extra = {}) => ({
  headers: { "content-type": "text/html; charset=utf-8" },
  body: html(head),
  ...extra,
});
const PNG = Buffer.from("89504e470d0a1a0a", "hex");

beforeEach(() => {
  routes.clear();
  requested.length = 0;
});

test("reads Open Graph tags and fetches the preview image", async () => {
  routes.set(
    "https://news.example/story",
    page(
      '<meta property="og:title" content="Big &amp; bold">' +
        '<meta property="og:description" content="What &#39;happened&#x21;">' +
        '<meta property="og:site_name" content="News">' +
        '<meta property="og:type" content="video.other">' +
        "<meta property='og:image' content='/img.png'>"
    )
  );
  routes.set("https://news.example/img.png", {
    headers: { "content-type": "image/png" },
    body: PNG,
  });
  const p = await unfurl("https://news.example/story");
  assert.equal(p.title, "Big & bold");
  assert.equal(p.description, "What 'happened!");
  assert.equal(p.site, "News");
  assert.equal(p.video, true);
  assert.equal(p.image.type, "image/png");
  assert.ok(p.image.body.equals(PNG));
});

test("falls back to the <title> and the host name", async () => {
  routes.set(
    "http://plain.example/a/",
    page("<title>  Plain\n page </title><meta name=description content=hello>")
  );
  const p = await unfurl("http://plain.example/a/");
  assert.deepEqual(
    [p.title, p.site, p.description, p.image],
    ["Plain page", "plain.example", "hello", null]
  );
});

test("a page with no title is named after its address", async () => {
  routes.set("https://bare.example/docs/", page(""));
  const p = await unfurl("https://bare.example/docs/");
  assert.equal(p.title, "bare.example/docs");
});

test("follows redirects, but not too many", async () => {
  routes.set("https://short.example/x", { status: 301, headers: { location: "/y" } });
  routes.set("https://short.example/y", page('<meta property="og:title" content="Landed">'));
  assert.equal((await unfurl("https://short.example/x")).title, "Landed");

  for (let i = 0; i < 5; i++)
    routes.set("https://loop.example/" + i, { status: 302, headers: { location: "/" + (i + 1) } });
  const looped = await unfurl("https://loop.example/0");
  assert.equal(looped.title, "loop.example/0"); // plain card, from the URL alone
  assert.equal(requested.filter((u) => u.startsWith("https://loop.example/")).length, 4);
});

test("never follows a redirect to a private address", async () => {
  routes.set("https://evil.example/", {
    status: 302,
    headers: { location: "http://192.168.1.1/admin" },
  });
  assert.equal(await unfurl("https://evil.example/"), null);
  assert.ok(!requested.includes("http://192.168.1.1/admin"));
});

test("sites that refuse bots still get a plain card", async () => {
  routes.set("https://shy.example/p%20q/", { status: 403 });
  const p = await unfurl("https://shy.example/p%20q/");
  assert.deepEqual(p, {
    url: "https://shy.example/p%20q/",
    site: "shy.example",
    title: "shy.example/p q",
    description: "",
    image: null,
  });
});

test("direct image links become the preview image", async () => {
  routes.set("https://cdn.example/cat.png", {
    headers: { "content-type": "image/png", "content-length": "8" },
    body: PNG,
  });
  const p = await unfurl("https://cdn.example/cat.png");
  assert.equal(p.title, "cat.png");
  assert.equal(p.description, "image/png \u{B7} 1 KB");
  assert.ok(p.image.body.equals(PNG));
});

test("other files are described from their headers without downloading them", async () => {
  routes.set("https://files.example/dl?id=1", {
    headers: {
      "content-type": "application/pdf",
      "content-length": String(3 * 1024 * 1024),
      "content-disposition": 'attachment; filename="Annual report.pdf"',
    },
    body: Buffer.alloc(1024),
  });
  const p = await unfurl("https://files.example/dl?id=1");
  assert.equal(p.title, "Annual report.pdf");
  assert.equal(p.description, "application/pdf \u{B7} 3.0 MB");
  assert.equal(p.image, null);
});

test("images over the size limit are dropped", async () => {
  routes.set(
    "https://big.example/",
    page(
      '<meta property="og:title" content="Big"><meta property="og:image" content="https://big.example/huge.png">'
    )
  );
  routes.set("https://big.example/huge.png", {
    headers: { "content-type": "image/png" },
    body: Buffer.alloc(600 * 1024),
  });
  const p = await unfurl("https://big.example/");
  assert.equal(p.image, null);
});

test("known video sites are read through their oEmbed endpoint", async () => {
  const href = "https://www.youtube.com/watch?v=abc";
  routes.set("https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent(href), {
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "A video",
      author_name: "Someone",
      thumbnail_url: "https://i.example/t.png",
    }),
  });
  routes.set("https://i.example/t.png", { headers: { "content-type": "image/png" }, body: PNG });
  const p = await unfurl(href);
  assert.deepEqual(
    [p.site, p.title, p.description, p.video],
    ["YouTube", "A video", "by Someone", true]
  );
  assert.ok(p.image.body.equals(PNG));
});

test("pages without a title can point to their own oEmbed data", async () => {
  routes.set(
    "https://social.example/post/1",
    page('<link rel="alternate" type="application/json+oembed" href="/oembed?u=1&amp;f=json">')
  );
  routes.set("https://social.example/oembed?u=1&f=json", {
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      html: "<blockquote><p>Hello <b>world</b></p></blockquote>",
      provider_name: "Social",
    }),
  });
  const p = await unfurl("https://social.example/post/1");
  assert.deepEqual(
    [p.site, p.title, p.description, p.video],
    ["Social", "Hello world", "Hello world", false]
  );
});

test("only a few previews are fetched at once; the rest wait their turn", async () => {
  const urls = Array.from({ length: 6 }, (_, i) => "https://slow.example/" + i);
  urls.forEach((u) => routes.set(u, { ...page("<title>" + u + "</title>"), delay: 30 }));
  const all = urls.map((u) => unfurl(u));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(requested.length, 4);
  const done = await Promise.all(all);
  assert.deepEqual(
    done.map((p) => p.title),
    urls
  );
});

test("the same link is only fetched once", async () => {
  routes.set("https://once.example/", page("<title>Once</title>"));
  await unfurl("https://once.example/");
  await unfurl("https://once.example/");
  assert.equal(requested.length, 1);
});

test("a site that never answers gives up after the timeout", async () => {
  const p = await unfurl("https://hang.example/");
  assert.equal(p.title, "hang.example");
});
