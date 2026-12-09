// The startup screen. banner.js reads the terminal once, when it is loaded, so each case
// sets up stdout and the environment, then loads a fresh copy and captures what it prints.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const qr = require("../qr");

const ENV_KEYS = ["NO_COLOR", "FORCE_COLOR", "COLORTERM", "WT_SESSION"];
const ESC = String.fromCharCode(27);
const strip = (s) =>
  s
    .split(ESC)
    .map((part, i) => (i ? part.replace(/^\[[0-9;]*m/, "") : part))
    .join("");

const run = ({ tty = false, columns = 80, env = {} }, fn) => {
  const out = process.stdout;
  const saved = { write: out.write, isTTY: out.isTTY, columns: out.columns };
  const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  ENV_KEYS.forEach((k) => delete process.env[k]);
  Object.assign(process.env, env);
  let text = "";
  out.isTTY = tty;
  out.columns = columns;
  out.write = (chunk) => {
    text += chunk;
    return true;
  };
  try {
    delete require.cache[require.resolve("../banner")];
    fn(require("../banner"));
  } finally {
    Object.assign(out, saved);
    ENV_KEYS.forEach((k) =>
      savedEnv[k] === undefined ? delete process.env[k] : (process.env[k] = savedEnv[k])
    );
  }
  return text;
};

const info = {
  urls: ["https://192.168.1.3:8787", "https://10.0.0.5:8787"],
  code: "K7QM2XPA",
  direct: "https://192.168.1.3:8787/?k=K7QM2XPA",
  secure: true,
  qr: qr.encode("https://192.168.1.3:8787/?k=K7QM2XPA"),
};

test("without a terminal it prints plain text: no colour, no big logo, no QR code", () => {
  const text = run({}, (b) => b.printBanner(info));
  assert.ok(!text.includes(ESC));
  assert.match(text, /T  TETHER/);
  assert.match(text, /Running over HTTPS/);
  assert.match(text, /Open    https:\/\/192\.168\.1\.3:8787/);
  assert.match(text, /^ {13}https:\/\/10\.0\.0\.5:8787$/m);
  assert.match(text, /Code     K7QM2XPA/);
  assert.ok(!text.includes("Scan to join"));
});

test("plain HTTP is called out", () => {
  const text = run({}, (b) => b.printBanner({ ...info, urls: [], secure: false }));
  assert.match(text, /Running over plain HTTP/);
  assert.match(text, /Open    https:\/\/192\.168\.1\.3:8787\/\?k=/);
});

test("a wide colour terminal gets the logo and the QR code beside the links", () => {
  const text = run({ tty: true, columns: 160, env: { COLORTERM: "truecolor" } }, (b) =>
    b.printBanner(info)
  );
  assert.ok(text.includes(ESC + "[38;2;"));
  assert.ok(strip(text).includes("████████╗"));
  const lines = strip(text).split("\n");
  const caption = lines.find((l) => l.includes("Scan to join from a phone"));
  assert.match(caption, /Running over HTTPS/);
  const size = info.qr.length + 4;
  const qrLines = text.split("\n").filter((l) => l.includes(ESC + "[48;2;"));
  assert.equal(qrLines.length, size);
});

test("a terminal too narrow for two columns stacks the QR code under the links", () => {
  const size = info.qr.length + 4;
  const text = run({ tty: true, columns: size * 2 + 2, env: { FORCE_COLOR: "1" } }, (b) =>
    b.printBanner(info)
  );
  const lines = strip(text).split("\n");
  const caption = lines.findIndex((l) => l.trim() === "Scan to join from a phone");
  const direct = lines.findIndex((l) => l.includes("Direct"));
  assert.ok(caption > direct);
  // 256-colour fallback without COLORTERM; Windows terminals always get true colour
  const background = process.platform === "win32" ? "[48;2;" : "[48;5;";
  assert.ok(text.includes(ESC + background));
});

test("a terminal too narrow for the QR code leaves it out", () => {
  const text = run({ tty: true, columns: 60, env: { FORCE_COLOR: "1" } }, (b) =>
    b.printBanner(info)
  );
  assert.ok(!text.includes("Scan to join"));
});

test("NO_COLOR draws the QR code with full blocks for the light modules", () => {
  const text = run({ tty: true, columns: 160, env: { NO_COLOR: "" } }, (b) => b.printBanner(info));
  assert.ok(!text.includes(ESC));
  const size = info.qr.length + 4;
  const quiet = "█".repeat(size * 2);
  assert.ok(text.split("\n").some((l) => l.endsWith(quiet)));
});

test("the certificate help shows the fingerprint, and browser steps only when self-signed", () => {
  const fp = Array.from({ length: 32 }, (_, i) =>
    i.toString(16).padStart(2, "0").toUpperCase()
  ).join(":");
  const selfSigned = run({}, (b) => b.printCertHelp(fp, true));
  assert.match(selfSigned, /SHA-256 starts with 00:01:02:03/);
  assert.ok(selfSigned.includes(fp.slice(0, 48)));
  assert.match(selfSigned, /Chrome \/ Edge {2}Advanced, then Proceed/);
  const trusted = run({}, (b) => b.printCertHelp(fp, false));
  assert.ok(!trusted.includes("Chrome"));
});

test("warnings are printed one per line", () => {
  const text = run({}, (b) => b.printWarning("first\n\nsecond"));
  assert.equal(text, "  ! first\n  ! second\n");
});
