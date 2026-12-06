const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { startServer } = require("./helpers");

const CODE = "TESTCODE";
let srv;
let cookie = "";

before(async () => {
  srv = await startServer({ env: { TETHER_CODE: CODE } });
});
after(() => srv.stop());

const post = (path, body, headers = {}) =>
  fetch(srv.base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, ...headers },
    body: JSON.stringify(body),
    redirect: "manual",
  });

test("shows the login page to visitors without a session", async () => {
  const res = await fetch(srv.base + "/");
  assert.equal(res.status, 200);
  assert.match(await res.text(), /code/i);
});

test("refuses the API without a session", async () => {
  const res = await post("/send", { name: "x", text: "hi" });
  assert.equal(res.status, 401);
});

test("the direct link with the right code starts an HttpOnly, SameSite=Strict session", async () => {
  const res = await fetch(srv.base + "/?k=" + CODE.toLowerCase(), { redirect: "manual" });
  const set = res.headers.get("set-cookie") || "";
  assert.match(set, /HttpOnly/i);
  assert.match(set, /SameSite=Strict/i);
  cookie = set.split(";")[0];
  assert.ok(cookie.includes("="));
});

test("a wrong code is rejected", async () => {
  const res = await fetch(srv.base + "/login", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "code=WRONG123",
  });
  assert.equal(res.status, 401);
});

test("a signed-in client can send a message", async () => {
  const res = await post("/send", { name: "Karan", text: "hello" });
  assert.equal(res.status, 204);
});

test("empty messages are rejected", async () => {
  const res = await post("/send", { name: "Karan", text: "   " });
  assert.equal(res.status, 400);
});

test("cross-site POSTs are blocked even with a session", async () => {
  const res = await post("/send", { name: "x", text: "hi" }, { Origin: "https://evil.example" });
  assert.equal(res.status, 403);
});

test("requests for other host names are refused (DNS rebinding)", async () => {
  const status = await new Promise((resolve, reject) => {
    http
      .get(
        { host: "127.0.0.1", port: srv.port, path: "/", headers: { Host: "evil.example" } },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        }
      )
      .on("error", reject);
  });
  assert.equal(status, 421);
});

test("a file whose sender is not connected is reported as gone", async () => {
  const res = await fetch(srv.base + "/files/" + "a".repeat(32), { headers: { Cookie: cookie } });
  assert.equal(res.status, 410);
});

test("login attempts are rate limited", async () => {
  let last = 0;
  for (let i = 0; i < 8; i++) {
    const res = await fetch(srv.base + "/login", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "code=WRONG123",
    });
    last = res.status;
  }
  assert.equal(last, 429);
});
