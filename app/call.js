// Group calls: a full mesh of WebRTC connections. The server only relays setup messages
// (SDP and ICE candidates) over the event stream; media goes straight between devices.
const callBtn = document.getElementById("callBtn");
const callPanel = document.getElementById("call");
const tiles = document.getElementById("tiles");
const micToggle = document.getElementById("micToggle");
const camToggle = document.getElementById("camToggle");
const screenToggle = document.getElementById("screenToggle");
const leaveBtn = document.getElementById("leaveCall");

const peers = new Map(); // clientId -> { pc, tile, stream, chain }
let callMembersNow = [];
let inCall = false;
let micTrack = null;
let videoTrack = null; // camera or screen, whichever is live
let videoSource = null; // "camera" | "screen" | null

const signal = (to, data) => postJson("/signal", { clientId, to, data });

const buildTile = (label, local) => {
  const tile = document.createElement("div");
  tile.className = "tile no-video";
  tile.style.setProperty("--h", hue(label));
  const video = document.createElement("video");
  video.autoplay = true;
  video.playsInline = true;
  video.muted = local; // never play our own mic back to ourselves
  const face = document.createElement("div");
  face.className = "face";
  face.textContent = label.slice(0, 1).toUpperCase();
  const tag = document.createElement("span");
  tag.className = "tag";
  tag.textContent = local ? label + " (you)" : label;
  tile.append(video, face, tag);
  tiles.appendChild(tile);
  return tile;
};

const localTile = { el: null };
const showLocalVideo = () => {
  const video = localTile.el.querySelector("video");
  video.srcObject = videoTrack ? new MediaStream([videoTrack]) : null;
  localTile.el.classList.toggle("no-video", !videoTrack);
  localTile.el.classList.toggle("screen", videoSource === "screen");
};

const videoSender = (pc) =>
  pc.getTransceivers().find((t) => t.receiver.track.kind === "video")?.sender;

const sendVideoToAll = () =>
  peers.forEach(({ pc }) =>
    videoSender(pc)
      ?.replaceTrack(videoTrack)
      .catch(() => {})
  );

const removePeer = (id) => {
  const peer = peers.get(id);
  if (!peer) return;
  peer.pc.close();
  peer.tile.remove();
  peers.delete(id);
};

const watchTrack = (peer, track) => {
  peer.stream.addTrack(track);
  peer.tile.querySelector("video").srcObject = peer.stream;
  if (track.kind !== "video") return;
  const update = () => peer.tile.classList.toggle("no-video", track.muted);
  track.onmute = update;
  track.onunmute = update;
  update();
};

const createPeer = (id, label) => {
  const pc = new RTCPeerConnection(); // LAN only: host candidates are enough, no STUN server
  const peer = {
    pc,
    tile: buildTile(label, false),
    stream: new MediaStream(),
    chain: Promise.resolve(),
  };
  peers.set(id, peer);
  pc.onicecandidate = (e) => e.candidate && signal(id, { candidate: e.candidate.toJSON() });
  pc.ontrack = (e) => watchTrack(peer, e.track);
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed") removePeer(id);
  };
  return peer;
};

// Every offer carries one audio and one video slot, so turning the camera or screen on
// later is a replaceTrack, with no renegotiation.
const callPeer = async ({ id, name: label }) => {
  const { pc } = createPeer(id, label);
  pc.addTransceiver(micTrack, { direction: "sendrecv" });
  pc.addTransceiver(videoTrack || "video", { direction: "sendrecv" });
  await pc.setLocalDescription(await pc.createOffer());
  signal(id, { sdp: pc.localDescription.toJSON() });
};

const answerPeer = async (pc, sdp) => {
  await pc.setRemoteDescription(sdp);
  for (const t of pc.getTransceivers()) {
    t.direction = "sendrecv";
    const kind = t.receiver.track.kind;
    await t.sender.replaceTrack(kind === "audio" ? micTrack : videoTrack);
  }
  await pc.setLocalDescription(await pc.createAnswer());
  return pc.localDescription.toJSON();
};

const handleSignal = async ({ from, name: label, data }) => {
  if (!inCall) return;
  const peer = peers.get(from) || createPeer(from, label);
  const { pc } = peer;
  if (data.sdp && data.sdp.type === "offer") signal(from, { sdp: await answerPeer(pc, data.sdp) });
  else if (data.sdp) await pc.setRemoteDescription(data.sdp);
  else if (data.candidate) await pc.addIceCandidate(data.candidate).catch(() => {});
};

// Signals for one peer are applied strictly in order (candidates can arrive mid-negotiation)
const queueSignal = (msg) => {
  const peer = peers.get(msg.from);
  const run = () => handleSignal(msg).catch(() => removePeer(msg.from));
  if (peer) peer.chain = peer.chain.then(run);
  else run();
};

const updateCallButton = () => {
  const n = callMembersNow.length;
  callBtn.hidden = inCall;
  callBtn.classList.toggle("live", n > 0);
  callBtn.textContent = n ? "\u{1F4DE} Join call (" + n + ")" : "\u{1F4DE} Call";
};

const onCallState = ({ members }) => {
  callMembersNow = members;
  updateCallButton();
  const ids = new Set(members.map((m) => m.id));
  [...peers.keys()].filter((id) => !ids.has(id)).forEach(removePeer);
};

const setPressed = (btn, on) => btn.setAttribute("aria-pressed", String(on));

const stopVideo = () => {
  if (videoTrack) videoTrack.stop();
  videoTrack = null;
  videoSource = null;
  setPressed(camToggle, false);
  setPressed(screenToggle, false);
};

const useVideo = (track, source) => {
  if (videoTrack) videoTrack.stop();
  videoTrack = track;
  videoSource = source;
  setPressed(camToggle, source === "camera");
  setPressed(screenToggle, source === "screen");
  track.onended = () => {
    if (videoTrack !== track) return;
    stopVideo();
    showLocalVideo();
    sendVideoToAll();
  };
  showLocalVideo();
  sendVideoToAll();
};

const toggleVideo = async (source) => {
  if (videoSource === source) {
    stopVideo();
    showLocalVideo();
    return sendVideoToAll();
  }
  try {
    const stream =
      source === "screen"
        ? await navigator.mediaDevices.getDisplayMedia({ video: true })
        : await navigator.mediaDevices.getUserMedia({ video: true });
    useVideo(stream.getVideoTracks()[0], source);
  } catch {
    alert(source === "screen" ? "Screen sharing was cancelled." : "Camera access was blocked.");
  }
};

const leave = (tellServer = true) => {
  if (!inCall) return;
  inCall = false;
  [...peers.keys()].forEach(removePeer);
  if (micTrack) micTrack.stop();
  micTrack = null;
  stopVideo();
  localTile.el?.remove();
  localTile.el = null;
  callPanel.hidden = true;
  if (tellServer) postJson("/call/leave", { clientId });
  updateCallButton();
};

const join = async () => {
  if (!clientId) return alert("Not connected yet, try again in a second.");
  try {
    micTrack = (await navigator.mediaDevices.getUserMedia({ audio: true })).getAudioTracks()[0];
  } catch {
    return alert("Microphone access was blocked, so you can't join the call.");
  }
  const r = await postJson("/call/join", { clientId, name });
  if (!r || !r.ok) {
    micTrack.stop();
    micTrack = null;
    return alert(r && r.status === 409 ? "The call is full." : "Could not join the call.");
  }
  inCall = true;
  callPanel.hidden = false;
  setPressed(micToggle, true);
  localTile.el = buildTile(name, true);
  updateCallButton();
  const { peers: others } = await r.json();
  others.forEach((p) => callPeer(p).catch(() => removePeer(p.id)));
};

micToggle.onclick = () => {
  if (!micTrack) return;
  micTrack.enabled = !micTrack.enabled;
  setPressed(micToggle, micTrack.enabled);
};
camToggle.onclick = () => toggleVideo("camera");
screenToggle.onclick = () => toggleVideo("screen");
leaveBtn.onclick = () => leave();
screenToggle.hidden = !navigator.mediaDevices?.getDisplayMedia;

if (canUseMedia() && window.RTCPeerConnection) {
  callBtn.onclick = join;
  onStream((stream) => {
    leave(false); // a new stream means a new client id; the server already dropped the old one
    stream.addEventListener("call", (e) => onCallState(JSON.parse(e.data)));
    stream.addEventListener("signal", (e) => queueSignal(JSON.parse(e.data)));
  });
} else {
  callBtn.disabled = true;
  callBtn.title = "Calls need HTTPS (run the server with --https)";
}
window.addEventListener("pagehide", () => leave());
