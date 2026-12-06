const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// app/markdown.js is a browser script; run it in a sandbox and take its renderer
const sandbox = {};
vm.runInNewContext(
  fs.readFileSync(path.join(__dirname, "..", "app", "markdown.js"), "utf8") +
    ";this.renderMarkdown = renderMarkdown;",
  sandbox
);
const render = sandbox.renderMarkdown;

test("escapes HTML instead of rendering it", () => {
  const html = render('<script>alert(1)</script><img src=x onerror="alert(1)">');
  assert.doesNotMatch(html, /<script|<img/i);
  assert.match(html, /&lt;script&gt;/);
});

test("does not turn javascript: URLs into links", () => {
  const html = render("[click](javascript:alert(1))");
  assert.doesNotMatch(html, /href="javascript:/i);
});

test("links http(s) URLs", () => {
  assert.match(render("see https://example.com/page"), /href="https:\/\/example\.com\/page"/);
});

test("escapes code inside code blocks", () => {
  const html = render("```html\n<b>hi</b>\n```");
  assert.doesNotMatch(html, /<b>hi<\/b>/);
  assert.match(html, /&lt;b&gt;/);
});

test("renders bold, italics and inline code", () => {
  const html = render("**bold** *it* `code`");
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>it<\/em>/);
  assert.match(html, /<code>code<\/code>/);
});
