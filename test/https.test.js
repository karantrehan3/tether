const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const https = require("node:https");
const { startServer } = require("./helpers");

let srv;
before(async () => {
  srv = await startServer({ args: [] });
});
after(() => srv.stop());

const get = (mod, opts) =>
  new Promise((resolve, reject) => {
    mod
      .get(opts, (res) => {
        res.resume();
        resolve(res);
      })
      .on("error", reject);
  });

test("serves HTTPS with its own certificate by default", async () => {
  const res = await get(https, {
    host: "127.0.0.1",
    port: srv.port,
    path: "/",
    rejectUnauthorized: false,
  });
  assert.equal(res.statusCode, 200);
});

test("plain HTTP on the same port redirects to HTTPS, keeping the path", async () => {
  const res = await get(http, { host: "127.0.0.1", port: srv.port, path: "/?k=abc" });
  assert.equal(res.statusCode, 307);
  assert.equal(res.headers.location, "https://127.0.0.1:" + srv.port + "/?k=abc");
});
