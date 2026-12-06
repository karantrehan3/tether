const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");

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

module.exports = { startServer, ROOT };
