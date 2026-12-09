const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const https = require("node:https");
const { spawn } = require("node:child_process");
const { startServer, ROOT } = require("./helpers");
const { createSelfSignedCert } = require("../cert");

const CODE = "FORMCODE";

test("the login form starts a session; malformed or oversized bodies are refused", async () => {
  const srv = await startServer({ env: { TETHER_CODE: CODE } });
  try {
    const res = await fetch(srv.base + "/login", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: srv.base },
      body: "code=" + CODE.toLowerCase(),
      redirect: "manual",
    });
    const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
    assert.ok(cookie.includes("="));
    const post = (body, headers = {}) =>
      fetch(srv.base + "/send", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie, ...headers },
        body,
      });
    assert.equal((await post("{not json")).status, 400);
    // Over the 64 KB limit the server drops the connection rather than read on
    await assert.rejects(post(JSON.stringify({ text: "x".repeat(70 * 1024) })));
    assert.equal((await post("{}", { Origin: "not a url" })).status, 403);
    assert.equal(
      (await post(JSON.stringify({ text: "hi" }), { "Sec-Fetch-Site": "same-origin" })).status,
      204
    );
    assert.equal(
      (await post(JSON.stringify({ text: "hi" }), { "Sec-Fetch-Site": "cross-site" })).status,
      403
    );
    assert.equal(
      (await post(JSON.stringify({ text: "hi" }), { "Content-Type": "text/plain" })).status,
      415
    );
  } finally {
    await srv.stop();
  }
});

test("uses your own certificate when TETHER_CERT and TETHER_KEY are set", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tether-cert-"));
  const { cert, key } = createSelfSignedCert({
    commonName: "mine",
    dns: ["localhost"],
    ips: ["127.0.0.1"],
    days: 1,
  });
  fs.writeFileSync(path.join(dir, "cert.pem"), cert);
  fs.writeFileSync(path.join(dir, "key.pem"), key);
  const srv = await startServer({
    args: [],
    env: { TETHER_CERT: path.join(dir, "cert.pem"), TETHER_KEY: path.join(dir, "key.pem") },
  });
  try {
    const served = await new Promise((resolve, reject) =>
      https
        .get({ host: "127.0.0.1", port: srv.port, path: "/", rejectUnauthorized: false }, (res) => {
          res.resume();
          resolve(res.socket.getPeerCertificate().subject.CN);
        })
        .on("error", reject)
    );
    assert.equal(served, "mine");
  } finally {
    await srv.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("falls back to plain HTTP, with a warning, when no certificate can be made", async () => {
  const notADir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tether-home-")), "file");
  fs.writeFileSync(notADir, "");
  const srv = await startServer({ args: [], env: { HOME: notADir, USERPROFILE: notADir } });
  try {
    assert.match(srv.output(), /Could not create a certificate/);
    assert.match(srv.output(), /Running over plain HTTP/);
    assert.equal((await fetch(srv.base + "/")).status, 200);
  } finally {
    await srv.stop();
    fs.rmSync(path.dirname(notADir), { recursive: true, force: true });
  }
});

const listenOn = (port) =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(port, "0.0.0.0", () => resolve(s));
  });

const runUntil = (env, pattern) =>
  new Promise((resolve, reject) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "tether-test-"));
    const child = spawn(process.execPath, [path.join(ROOT, "server.js"), "--http"], {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        TETHER_UNFURL: "0",
        NO_COLOR: "1",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const timer = setTimeout(() => child.kill(), 10_000);
    const onData = (d) => {
      output += d;
      // Without a pattern, wait for Tether to exit by itself
      if (pattern && pattern.test(output)) child.kill();
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      fs.rmSync(home, { recursive: true, force: true });
      resolve({ output, code });
    });
    child.once("error", reject);
  });

test("a busy port moves Tether to the next one", async () => {
  const blocker = await listenOn(0);
  const busy = blocker.address().port;
  try {
    const { output } = await runUntil({ PORT: String(busy) }, /Open\s+\S+:\d+/);
    // Usually busy + 1, but on shared CI machines the next few ports can be taken too
    const port = Number(output.match(/Open\s+\S+:(\d+)/)[1]);
    assert.ok(port > busy && port <= busy + 10, "moved to " + port);
  } finally {
    blocker.close();
  }
});

test("gives up with a clear message when every port it tries is busy", async () => {
  const blocker = await listenOn(0);
  const busy = blocker.address().port;
  const more = [];
  try {
    for (let p = busy + 1; p <= busy + 10; p++) more.push(await listenOn(p).catch(() => null));
    const { output, code } = await runUntil({ PORT: String(busy) }, null);
    assert.match(output, new RegExp("Ports " + busy + "-" + (busy + 10) + " are busy"));
    assert.equal(code, 1);
  } finally {
    blocker.close();
    more.forEach((s) => s && s.close());
  }
});
