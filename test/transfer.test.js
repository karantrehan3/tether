const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer, login, openEvents } = require("./helpers");

const CODE = "XFERCODE";
let srv;
let alice;
let bob;
let aliceEvents;
let bobEvents;

before(async () => {
  srv = await startServer({ env: { TETHER_CODE: CODE } });
  alice = await login(srv.base, CODE);
  bob = await login(srv.base, CODE);
  aliceEvents = await openEvents(srv.base, alice);
  bobEvents = await openEvents(srv.base, bob);
});
after(async () => {
  aliceEvents.close();
  bobEvents.close();
  await srv.stop();
});

const post = (path, cookie, body, headers = {}) =>
  fetch(srv.base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, ...headers },
    body: typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });

const offer = async (file, events = aliceEvents, cookie = alice) => {
  const res = await post("/offer", cookie, { clientId: events.clientId, name: "Alice", file });
  assert.equal(res.status, 200);
  return (await res.json()).fileId;
};

// Receiver asks for the file, the sender's tab is told to push it, and the bytes are piped across
const transfer = async (fileId, bytes, query = "") => {
  const download = fetch(srv.base + "/files/" + fileId + query, { headers: { Cookie: bob } });
  const { transferId } = await aliceEvents.next("pull", (d) => d.fileId === fileId);
  const push = await post("/push/" + transferId, alice, bytes, {
    "Content-Type": "application/octet-stream",
  });
  const res = await download;
  return { res, body: Buffer.from(await res.arrayBuffer()), push };
};

test("a file streams from sender to receiver with its bytes intact", async () => {
  const bytes = Buffer.from(Array.from({ length: 200_000 }, (_, i) => i % 251));
  const fileId = await offer({ name: "notes.bin", size: bytes.length, type: "application/zip" });
  const announced = await bobEvents.next("message", (m) => m.file && m.file.id === fileId);
  assert.equal(announced.file.online, true);
  assert.equal(announced.mine, false);

  const { res, body, push } = await transfer(fileId, bytes);
  assert.equal(res.status, 200);
  assert.ok(body.equals(bytes));
  assert.equal(push.status, 204);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assert.match(
    res.headers.get("content-disposition"),
    /^attachment; filename\*=UTF-8''notes\.bin$/
  );
  assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});

test("small images are served inline only when asked for", async () => {
  const bytes = Buffer.from("fake png bytes");
  const fileId = await offer({ name: "a.png", size: bytes.length, type: "image/png", w: 10, h: 5 });
  const inline = await transfer(fileId, bytes, "?inline");
  assert.equal(inline.res.headers.get("content-type"), "image/png");
  assert.match(inline.res.headers.get("content-disposition"), /^inline;/);
  const saved = await transfer(fileId, bytes);
  assert.equal(saved.res.headers.get("content-type"), "application/octet-stream");
});

test("file names are cleaned of path and control characters", async () => {
  const fileId = await offer({ name: "../../etc/pa:ss\x00wd", size: 1, type: "" });
  const msg = await bobEvents.next("message", (m) => m.file && m.file.id === fileId);
  assert.equal(msg.file.name, "_.._etc_pa_ss_wd");
});

test("thumbnails and sizes are kept only when well formed", async () => {
  const good = "data:image/jpeg;base64,AAAA";
  const a = await offer({ name: "a.jpg", size: 1, type: "image/jpeg", w: 4, h: 3, thumb: good });
  const b = await offer({
    name: "b.jpg",
    size: 1,
    type: "image/jpeg",
    w: -1,
    h: 3,
    thumb: "javascript:x",
  });
  const ma = await bobEvents.next("message", (m) => m.file && m.file.id === a);
  const mb = await bobEvents.next("message", (m) => m.file && m.file.id === b);
  assert.deepEqual([ma.file.w, ma.file.h, ma.file.thumb], [4, 3, good]);
  assert.deepEqual([mb.file.w, mb.file.thumb], [undefined, undefined]);
});

test("a push with the wrong size is refused", async () => {
  const fileId = await offer({ name: "x.txt", size: 10, type: "text/plain" });
  const download = fetch(srv.base + "/files/" + fileId, { headers: { Cookie: bob } });
  const { transferId } = await aliceEvents.next("pull", (d) => d.fileId === fileId);
  const push = await post("/push/" + transferId, alice, Buffer.from("short"), {
    "Content-Type": "application/octet-stream",
  });
  assert.equal(push.status, 400);
  const ok = await post("/push/" + transferId, alice, Buffer.from("0123456789"), {
    "Content-Type": "application/octet-stream",
  });
  assert.equal(ok.status, 204);
  assert.equal(await (await download).text(), "0123456789");
});

test("only the sender's session can push, and unknown transfers are gone", async () => {
  const fileId = await offer({ name: "y.txt", size: 3, type: "text/plain" });
  const download = fetch(srv.base + "/files/" + fileId, { headers: { Cookie: bob } });
  const { transferId } = await aliceEvents.next("pull", (d) => d.fileId === fileId);
  const stolen = await post("/push/" + transferId, bob, "abc", { "Content-Type": "text/plain" });
  assert.equal(stolen.status, 410);
  const unknown = await post("/push/" + "b".repeat(32), alice, "abc", {
    "Content-Type": "text/plain",
  });
  assert.equal(unknown.status, 410);
  await post("/push/" + transferId, alice, "abc", { "Content-Type": "text/plain" });
  assert.equal(await (await download).text(), "abc");
});

test("offers are refused for someone else's client, a bad size or the wrong content type", async () => {
  const foreign = await post("/offer", bob, { clientId: aliceEvents.clientId, file: { size: 1 } });
  assert.equal(foreign.status, 403);
  const badSize = await post("/offer", alice, {
    clientId: aliceEvents.clientId,
    file: { size: -5 },
  });
  assert.equal(badSize.status, 400);
  const notJson = await post("/offer", alice, "{}", { "Content-Type": "text/plain" });
  assert.equal(notJson.status, 415);
});

test("when the sender leaves, their files are reported gone", async () => {
  const carol = await login(srv.base, CODE);
  const carolEvents = await openEvents(srv.base, carol);
  const fileId = await offer({ name: "z.txt", size: 1, type: "" }, carolEvents, carol);
  carolEvents.close();
  const { ids } = await bobEvents.next("gone", (d) => d.ids.includes(fileId));
  assert.deepEqual(ids, [fileId]);
  const res = await fetch(srv.base + "/files/" + fileId, { headers: { Cookie: bob } });
  assert.equal(res.status, 410);
});

test("people can edit and delete only their own messages", async () => {
  assert.equal((await post("/send", alice, { name: "Alice", text: "frist" })).status, 204);
  const msg = await bobEvents.next("message", (m) => m.text === "frist");
  assert.equal((await post("/edit", bob, { id: msg.id, text: "hacked" })).status, 403);
  assert.equal((await post("/edit", alice, { id: msg.id, text: " " })).status, 400);
  assert.equal((await post("/edit", alice, { id: msg.id, text: "first" })).status, 204);
  const edit = await bobEvents.next("edit", (d) => d.id === msg.id);
  assert.equal(edit.text, "first");
  assert.equal((await post("/delete", bob, { id: msg.id })).status, 403);
  assert.equal((await post("/delete", alice, { id: msg.id })).status, 204);
  await bobEvents.next("delete", (d) => d.id === msg.id);
  assert.equal((await post("/delete", alice, { id: msg.id })).status, 403);
});

test("typing is relayed to everyone else", async () => {
  const res = await post("/typing", alice, { clientId: aliceEvents.clientId, name: "Alice" });
  assert.equal(res.status, 204);
  const typing = await bobEvents.next("typing", (d) => d.id === aliceEvents.clientId);
  assert.equal(typing.name, "Alice");
  const forged = await post("/typing", bob, { clientId: aliceEvents.clientId, name: "Alice" });
  assert.equal(forged.status, 403);
});

test("calls: join, relay signals between members, log the call, then leave", async () => {
  const outsider = await post("/signal", alice, {
    clientId: aliceEvents.clientId,
    to: bobEvents.clientId,
    data: { sdp: "x" },
  });
  assert.equal(outsider.status, 409);

  const a = await post("/call/join", alice, {
    clientId: aliceEvents.clientId,
    name: "Alice",
    video: true,
  });
  assert.deepEqual((await a.json()).peers, []);
  const b = await post("/call/join", bob, { clientId: bobEvents.clientId, name: "Bob" });
  assert.deepEqual((await b.json()).peers, [{ id: aliceEvents.clientId, name: "Alice" }]);
  await aliceEvents.next("call", (d) => d.members.length === 2);
  await aliceEvents.next("call-log", (d) => d.call.people.includes("Bob"));

  const sig = await post("/signal", alice, {
    clientId: aliceEvents.clientId,
    to: bobEvents.clientId,
    data: { sdp: "offer" },
  });
  assert.equal(sig.status, 204);
  const got = await bobEvents.next("signal", (d) => d.from === aliceEvents.clientId);
  assert.deepEqual(got, { from: aliceEvents.clientId, name: "Alice", data: { sdp: "offer" } });
  const bad = await post("/signal", alice, {
    clientId: aliceEvents.clientId,
    to: bobEvents.clientId,
    data: "x",
  });
  assert.equal(bad.status, 400);
  const forged = await post("/call/join", bob, { clientId: aliceEvents.clientId });
  assert.equal(forged.status, 403);

  assert.equal((await post("/call/leave", bob, { clientId: bobEvents.clientId })).status, 204);
  assert.equal((await post("/call/leave", alice, { clientId: aliceEvents.clientId })).status, 204);
  const ended = await bobEvents.next("call-log", (d) => d.call.endedAt > 0);
  assert.deepEqual(ended.call.people, ["Alice", "Bob"]);
  assert.equal((await post("/call/leave", bob, { clientId: aliceEvents.clientId })).status, 403);
});

test("the app's own files need a session, and unknown paths are 404", async () => {
  const anon = await fetch(srv.base + "/main.js");
  assert.equal(anon.status, 401);
  const js = await fetch(srv.base + "/main.js", { headers: { Cookie: bob } });
  assert.equal(js.status, 200);
  const css = await fetch(srv.base + "/login.css");
  assert.equal(css.status, 200);
  const missing = await fetch(srv.base + "/nope", { headers: { Cookie: bob } });
  assert.equal(missing.status, 404);
  const preview = await fetch(srv.base + "/preview/" + "c".repeat(32), {
    headers: { Cookie: bob },
  });
  assert.equal(preview.status, 404);
});

test("history is replayed to newcomers, marking their own messages", async () => {
  await post("/send", alice, { name: "Alice", text: "for later" });
  const again = await openEvents(srv.base, alice);
  const old = await again.next("message", (m) => m.text === "for later");
  assert.equal(old.mine, true);
  again.close();
});

test("a wrong direct-link code sends people back to the login page", async () => {
  const res = await fetch(srv.base + "/?k=NOPE", { redirect: "manual" });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/");
});
