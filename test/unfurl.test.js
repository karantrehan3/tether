const { test } = require("node:test");
const assert = require("node:assert/strict");
const { unfurl, firstUrl } = require("../unfurl");

test("firstUrl finds the first link and drops trailing punctuation", () => {
  assert.equal(firstUrl("look: https://example.com/a, then"), "https://example.com/a");
  assert.equal(firstUrl("no links here"), "");
});

for (const href of [
  "http://127.0.0.1/",
  "http://0x7f000001/",
  "http://169.254.169.254/latest/meta-data/",
  "http://192.168.1.1/",
  "http://[::1]/",
  "http://localhost/",
]) {
  test("refuses to fetch " + href, async () => {
    assert.equal(await unfurl(href), null);
  });
}

test("refuses ports other than 80 and 443", async () => {
  assert.equal(await unfurl("http://example.com:22/"), null);
});
