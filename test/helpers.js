const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");

const ROOT = path.join(__dirname, "..");

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

const waitFor = async (check, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
};

// Starts server.js with its own HOME, so certificates never touch the real ~/.tether
const startServer = async ({ args = ["--http"], env = {} } = {}) => {
  const port = await freePort();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tether-test-"));
  const child = spawn(process.execPath, [path.join(ROOT, "server.js"), ...args], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      PORT: String(port),
      TETHER_UNFURL: "0",
      NO_COLOR: "1",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  await waitFor(async () => output.includes(String(port)));
  const stop = () =>
    new Promise((resolve) => {
      child.once("exit", () => {
        fs.rmSync(home, { recursive: true, force: true });
        resolve();
      });
      child.kill();
    });
  return { port, base: "http://127.0.0.1:" + port, stop, output: () => output };
};

// Signs in with the access code and returns the session cookie
const login = async (base, code) => {
  const res = await fetch(base + "/?k=" + code, { redirect: "manual" });
  return (res.headers.get("set-cookie") || "").split(";")[0];
};

// A minimal EventSource: collects events and lets a test wait for one
const openEvents = (base, cookie) =>
  new Promise((resolve, reject) => {
    const events = [];
    const waiters = [];
    const req = http.get(base + "/events", { headers: { Cookie: cookie } }, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        buf += chunk;
        let end;
        while ((end = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, end);
          buf = buf.slice(end + 2);
          const name = (block.match(/^event: (.*)$/m) || [])[1] || "message";
          const data = (block.match(/^data: (.*)$/m) || [])[1];
          if (data === undefined) continue;
          const event = { name, data: JSON.parse(data) };
          events.push(event);
          waiters.slice().forEach((w) => w(event));
        }
      });
      const next = (name, match = () => true, ms = 5000) =>
        new Promise((done, fail) => {
          // Each event is handed out once, so a second wait gets the next matching event
          const found = events.find((e) => !e.used && e.name === name && match(e.data));
          if (found) {
            found.used = true;
            return done(found.data);
          }
          const timer = setTimeout(() => fail(new Error("no " + name + " event")), ms);
          const waiter = (e) => {
            if (e.used || e.name !== name || !match(e.data)) return;
            e.used = true;
            clearTimeout(timer);
            waiters.splice(waiters.indexOf(waiter), 1);
            done(e.data);
          };
          waiters.push(waiter);
        });
      next("hello").then(({ clientId }) =>
        resolve({ clientId, events, next, status: res.statusCode, close: () => req.destroy() })
      );
    });
    req.on("error", reject);
  });

module.exports = { startServer, login, openEvents, ROOT };
