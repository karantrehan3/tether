#!/usr/bin/env node
"use strict";
// Builds a standalone Tether executable for every OS using Node's single executable
// applications: the app is stamped into each platform's official Node binary.
// Usage: node scripts/build-binaries.js [target ...]   (default: all targets)
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const CACHE = path.join(DIST, ".node-cache");
const WORK = path.join(DIST, ".work");
const VERSION = process.version;
const FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
const DIST_URL = "https://nodejs.org/dist/" + VERSION + "/";

const TARGETS = {
  "macos-arm64": { node: "darwin-arm64", archive: "tar.gz", mac: true },
  "macos-x64": { node: "darwin-x64", archive: "tar.gz", mac: true },
  "linux-x64": { node: "linux-x64", archive: "tar.xz" },
  "linux-arm64": { node: "linux-arm64", archive: "tar.xz" },
  "windows-x64": { node: "win-x64", archive: "zip", win: true },
  "windows-arm64": { node: "win-arm64", archive: "zip", win: true },
};

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });
const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

const download = async (url, dest) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Download failed (" + res.status + "): " + url);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
};

// SEA runs one CommonJS file and can only require built-ins, so each local
// require("./name") in server.js is replaced by that module's source wrapped in a function.
const bundle = () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/^#!.*\n/, "");
  const local = /require\("\.\/([\w-]+)"\)/g;
  const server = read("server.js");
  const hasLocal = (src) => /require\("\.\/[\w-]+"\)/.test(src);
  if (!hasLocal(server)) throw new Error("server.js has no local requires to inline");
  const inlined = server.replace(local, (_, name) => {
    const src = read(name + ".js");
    if (hasLocal(src)) throw new Error(name + ".js has local requires; extend the bundler");
    return (
      "(() => {\nconst module = { exports: {} };\nconst exports = module.exports;\n" +
      src +
      "\nreturn module.exports;\n})()"
    );
  });
  fs.writeFileSync(path.join(WORK, "bundle.js"), inlined);
};

const makeBlob = () => {
  const appDir = path.join(ROOT, "app");
  const assets = Object.fromEntries(fs.readdirSync(appDir).map((f) => [f, path.join(appDir, f)]));
  const config = {
    main: path.join(WORK, "bundle.js"),
    output: path.join(WORK, "sea.blob"),
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    assets,
  };
  fs.writeFileSync(path.join(WORK, "sea-config.json"), JSON.stringify(config, null, 2));
  run(process.execPath, ["--experimental-sea-config", path.join(WORK, "sea-config.json")]);
};

const fetchNode = async (target, sums) => {
  const name = "node-" + VERSION + "-" + target.node;
  const archive = name + "." + target.archive;
  const archivePath = path.join(CACHE, archive);
  if (!fs.existsSync(archivePath)) {
    console.log("Downloading " + archive);
    await download(DIST_URL + archive, archivePath);
  }
  const expected = sums.get(archive);
  if (!expected || expected !== sha256(archivePath)) {
    fs.unlinkSync(archivePath);
    throw new Error("Checksum mismatch for " + archive);
  }
  const inner = target.win ? name + "/node.exe" : name + "/bin/node";
  const extracted = path.join(CACHE, inner);
  if (!fs.existsSync(extracted)) {
    if (target.win) run("unzip", ["-q", "-o", archivePath, inner, "-d", CACHE]);
    else run("tar", ["-xf", archivePath, "-C", CACHE, inner]);
  }
  return extracted;
};

const pack = (id, target, exe) => {
  const folder = "tether-" + id;
  const stage = path.join(WORK, folder);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  fs.copyFileSync(exe, path.join(stage, path.basename(exe)));
  fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(stage, "LICENSE"));
  if (target.win) {
    const out = path.join(DIST, folder + ".zip");
    fs.rmSync(out, { force: true });
    run("zip", ["-q", "-r", out, folder], { cwd: WORK });
    return out;
  }
  const out = path.join(DIST, folder + ".tar.gz");
  run("tar", ["-czf", out, folder], { cwd: WORK });
  return out;
};

const build = async (id, sums) => {
  const target = TARGETS[id];
  const node = await fetchNode(target, sums);
  const exe = path.join(WORK, "out-" + id, target.win ? "tether.exe" : "tether");
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.copyFileSync(node, exe);
  fs.chmodSync(exe, 0o755);
  if (target.mac) run("codesign", ["--remove-signature", exe]);
  const args = [
    "--yes",
    "postject@1.0.0-alpha.6",
    exe,
    "NODE_SEA_BLOB",
    path.join(WORK, "sea.blob"),
  ];
  args.push("--sentinel-fuse", FUSE);
  if (target.mac) args.push("--macho-segment-name", "NODE_SEA");
  run(process.platform === "win32" ? "npx.cmd" : "npx", args);
  if (target.mac) run("codesign", ["--sign", "-", exe]);
  return pack(id, target, exe);
};

const main = async () => {
  const wanted = process.argv.slice(2);
  const ids = wanted.length ? wanted : Object.keys(TARGETS);
  const unknown = ids.filter((id) => !TARGETS[id]);
  if (unknown.length) throw new Error("Unknown target(s): " + unknown.join(", "));
  if (ids.some((id) => TARGETS[id].mac) && process.platform !== "darwin") {
    throw new Error("macOS targets must be built on macOS (they need codesign)");
  }
  fs.mkdirSync(CACHE, { recursive: true });
  fs.mkdirSync(WORK, { recursive: true });
  const sumsPath = path.join(CACHE, "SHASUMS256-" + VERSION + ".txt");
  if (!fs.existsSync(sumsPath)) await download(DIST_URL + "SHASUMS256.txt", sumsPath);
  const sums = new Map(
    fs
      .readFileSync(sumsPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => l.split(/\s+/).reverse())
  );
  bundle();
  makeBlob();
  const built = [];
  for (const id of ids) built.push(await build(id, sums));
  const lines = built.map((f) => sha256(f) + "  " + path.basename(f));
  fs.writeFileSync(path.join(DIST, "SHA256SUMS.txt"), lines.join("\n") + "\n");
  console.log("\nBuilt with Node " + VERSION + ":\n" + lines.join("\n"));
};

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
