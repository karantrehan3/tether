// Group calls: a full mesh of WebRTC connections. The server only relays setup messages
// (SDP, ICE candidates and on/off state) over the event stream; media goes device to device.
const $id = (id) => document.getElementById(id);
const callPanel = $id("call");
const tiles = $id("tiles");
const banner = $id("callBanner");
const bannerText = $id("callBannerText");
const returnBtn = $id("returnToCall");
const callTimerEl = $id("callTimer");
const micToggle = $id("micToggle");
const camToggle = $id("camToggle");
const flipCam = $id("flipCam");
const torchToggle = $id("torchToggle");
const speakerToggle = $id("speakerToggle");
const screenToggle = $id("screenToggle");
const voiceCallBtn = $id("voiceCallBtn");
const videoCallBtn = $id("videoCallBtn");

const VIDEO_CONSTRAINTS = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30, max: 30 },
};
const SCREEN_CONSTRAINTS = { video: { frameRate: { ideal: 30, max: 30 } }, audio: false };
const CAMERA_BITRATE = 2_500_000; // a LAN has room; the default start rate is far lower
const SCREEN_BITRATE = 4_000_000;
const MAX_FPS = 30;
const VIRTUAL_CAMERA = /desk view|virtual|obs|manycam|camo|epoccam|droidcam|ivcam|webcamoid|mmhmm/i;

const peers = new Map(); // clientId -> { pc, tile, audio, chain }
let callMembersNow = [];
let inCall = false;
let micTrack = null;
let videoTrack = null; // camera or screen, whichever is live
let videoSource = null; // "camera" | "screen" | null
let torchOn = false;
let speakerOn = true;
let wakeLock = null;
let callStart = 0;
let callClock = null;
let localTile = null;
let joining = false; // our own join is announced to us before the request returns

const signal = (to, data) => postJson("/signal", { clientId, to, data });
const myState = () => ({
  video: Boolean(videoTrack),
  screen: videoSource === "screen",
  muted: Boolean(micTrack && !micTrack.enabled),
});
const broadcastState = () => peers.forEach((_, id) => signal(id, { state: myState() }));

// ---- tiles ----
const buildTile = (label, local) => {
  const tile = el("div", "tile no-video" + (local ? " local" : ""));
  tile.style.setProperty("--h", hue(label));
  const video = el("video");
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true; // sound plays through a separate audio element
  const face = el("div", "face");
  face.append(el("span", "face-circle", label.slice(0, 1).toUpperCase()));
  const tag = el("span", "tag", local ? "You" : label);
  const muted = el("span", "muted-badge");
  muted.append(icon("micOff"));
  tile.append(video, face, tag, muted);
  // Keep each video's own shape (a phone in portrait stays portrait)
  const fit = () => {
    if (!video.videoWidth) return;
    tile.style.setProperty("--ar", video.videoWidth + " / " + video.videoHeight);
    tile.classList.toggle("portrait", video.videoHeight > video.videoWidth);
  };
  video.addEventListener("loadedmetadata", fit);
  video.addEventListener("resize", fit);
  tiles.appendChild(tile);
  layoutTiles();
  return tile;
};

// ---- one-to-one layout: one big video and one small floating one you can drag; tap to swap ----
const DRAG_SLOP_PX = 6;
let swapped = false;
const POSITION_PROPS = ["left", "top", "right", "bottom"];

const layoutTiles = () => {
  const all = [...tiles.querySelectorAll(".tile")];
  tiles.dataset.count = all.length;
  const prev = tiles.querySelector(".tile.float");
  const kept = prev && prev.style.left ? { left: prev.style.left, top: prev.style.top } : null;
  all.forEach((t) => {
    t.classList.remove("float", "main");
    POSITION_PROPS.forEach((p) => t.style.removeProperty(p));
  });
  const local = tiles.querySelector(".tile.local");
  const remote = tiles.querySelector(".tile:not(.local)");
  if (all.length !== 2 || !local || !remote) {
    swapped = false;
    return;
  }
  const small = swapped ? remote : local;
  (swapped ? local : remote).classList.add("main");
  small.classList.add("float");
  if (kept) Object.assign(small.style, kept, { right: "auto", bottom: "auto" });
};

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

tiles.addEventListener("pointerdown", (e) => {
  const tile = e.target.closest(".tile.float");
  if (!tile) return;
  e.preventDefault();
  const box = tiles.getBoundingClientRect();
  const rect = tile.getBoundingClientRect();
  const start = { x: e.clientX, y: e.clientY, left: rect.left - box.left, top: rect.top - box.top };
  let moved = false;
  tile.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const dx = ev.clientX - start.x;
    const dy = ev.clientY - start.y;
    if (!moved && Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
    moved = true;
    tile.classList.add("dragging");
    Object.assign(tile.style, {
      left: clamp(start.left + dx, 0, box.width - rect.width) + "px",
      top: clamp(start.top + dy, 0, box.height - rect.height) + "px",
      right: "auto",
      bottom: "auto",
    });
  };
  const up = () => {
    tile.removeEventListener("pointermove", move);
    tile.removeEventListener("pointerup", up);
    tile.removeEventListener("pointercancel", up);
    tile.classList.remove("dragging");
    if (moved) return;
    swapped = !swapped; // a tap swaps which video is big
    layoutTiles();
  };
  tile.addEventListener("pointermove", move);
  tile.addEventListener("pointerup", up);
  tile.addEventListener("pointercancel", up);
});

const applyState = (tile, state) => {
  tile.classList.toggle("no-video", !state.video);
  tile.classList.toggle("screen", Boolean(state.screen));
  tile.classList.toggle("muted", Boolean(state.muted));
};

const isFrontCamera = () =>
  videoSource === "camera" && videoTrack && videoTrack.getSettings().facingMode !== "environment";

const showLocalVideo = () => {
  if (!localTile) return;
  localTile.querySelector("video").srcObject = videoTrack ? new MediaStream([videoTrack]) : null;
  localTile.classList.toggle("mirror", isFrontCamera());
  applyState(localTile, myState());
};

// ---- senders: bitrate, frame rate and codec hints for smooth video ----
const videoTransceiver = (pc) =>
  pc.getTransceivers().find((t) => t.receiver.track.kind === "video");

const tuneSender = async (sender) => {
  if (!sender || !sender.track) return;
  const params = sender.getParameters();
  if (!params.encodings || !params.encodings.length) return; // not negotiated yet
  params.encodings[0].maxBitrate = videoSource === "screen" ? SCREEN_BITRATE : CAMERA_BITRATE;
  params.encodings[0].maxFramerate = MAX_FPS;
  params.degradationPreference = videoSource === "screen" ? "maintain-resolution" : "balanced";
  await sender.setParameters(params).catch(() => {});
};

// Hardware H.264 first (phones encode it far faster than VP8), others as fallback
const preferHardwareCodec = (transceiver) => {
  const caps = window.RTCRtpReceiver && RTCRtpReceiver.getCapabilities?.("video");
  if (!caps || !transceiver.setCodecPreferences) return;
  const rank = (c) => (c.mimeType === "video/H264" ? 0 : c.mimeType === "video/VP8" ? 1 : 2);
  transceiver.setCodecPreferences([...caps.codecs].sort((a, b) => rank(a) - rank(b)));
};

const sendVideoToAll = () =>
  peers.forEach(({ pc }) => {
    const sender = videoTransceiver(pc)?.sender;
    if (sender)
      sender.replaceTrack(videoTrack).then(
        () => tuneSender(sender),
        () => {}
      );
  });

// ---- peers ----
const removePeer = (id) => {
  const peer = peers.get(id);
  if (!peer) return;
  peer.pc.close();
  peer.tile.remove();
  peers.delete(id);
  layoutTiles();
};

const playAudio = (audio) =>
  audio.play().catch(() => {
    toast("Tap anywhere to hear the call");
    document.addEventListener("click", () => audio.play().catch(() => {}), { once: true });
  });

const attachTrack = (peer, track) => {
  if (track.kind === "audio") {
    peer.audio.srcObject = new MediaStream([track]);
    applySpeaker(peer.audio);
    return playAudio(peer.audio);
  }
  peer.tile.querySelector("video").srcObject = new MediaStream([track]);
};

const createPeer = (id, label) => {
  const pc = new RTCPeerConnection(); // LAN only: host candidates are enough, no STUN server
  const tile = buildTile(label, false);
  const audio = el("audio");
  audio.autoplay = true;
  tile.append(audio);
  const peer = { pc, tile, audio, chain: Promise.resolve() };
  peers.set(id, peer);
  pc.onicecandidate = (e) => e.candidate && signal(id, { candidate: e.candidate.toJSON() });
  pc.ontrack = (e) => attachTrack(peer, e.track);
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "connected") tuneSender(videoTransceiver(pc)?.sender);
    if (pc.connectionState === "failed") removePeer(id);
  };
  return peer;
};

// Every offer carries one audio and one video slot, so camera and screen changes later are a
// replaceTrack, with no renegotiation.
const callPeer = async ({ id, name: label }) => {
  const { pc } = createPeer(id, label);
  pc.addTransceiver(micTrack, { direction: "sendrecv" });
  preferHardwareCodec(pc.addTransceiver(videoTrack || "video", { direction: "sendrecv" }));
  await pc.setLocalDescription(await pc.createOffer());
  signal(id, { sdp: pc.localDescription.toJSON() });
  signal(id, { state: myState() });
};

const answerPeer = async (pc, sdp) => {
  await pc.setRemoteDescription(sdp);
  for (const t of pc.getTransceivers()) {
    t.direction = "sendrecv";
    const kind = t.receiver.track.kind;
    if (kind === "video") preferHardwareCodec(t);
    await t.sender.replaceTrack(kind === "audio" ? micTrack : videoTrack);
  }
  await pc.setLocalDescription(await pc.createAnswer());
  return pc.localDescription.toJSON();
};

const handleSignal = async ({ from, name: label, data }) => {
  if (!inCall) return;
  const peer = peers.get(from) || createPeer(from, label);
  const { pc } = peer;
  if (data.state) return applyState(peer.tile, data.state);
  if (data.sdp && data.sdp.type === "offer") {
    signal(from, { sdp: await answerPeer(pc, data.sdp) });
    signal(from, { state: myState() });
  } else if (data.sdp) await pc.setRemoteDescription(data.sdp);
  else if (data.candidate) await pc.addIceCandidate(data.candidate).catch(() => {});
};

// Signals for one peer are applied strictly in order (candidates can arrive mid-negotiation)
const queueSignal = (msg) => {
  const peer = peers.get(msg.from);
  const run = () => handleSignal(msg).catch(() => removePeer(msg.from));
  if (peer) peer.chain = peer.chain.then(run);
  else run();
};

// ---- gentle call alert: one soft chime, a banner, and a notification if the tab is hidden ----
const CHIME_NOTES = [660, 880];
const CHIME_NOTE_S = 0.22;
const CHIME_GAIN = 0.05;
let alerting = false;
let baseTitle = document.title;

const chime = () => {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  const ctx = new Ctx();
  CHIME_NOTES.forEach((freq, i) => {
    const start = ctx.currentTime + i * CHIME_NOTE_S;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(CHIME_GAIN, start + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + CHIME_NOTE_S * 1.8);
    gain.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = freq;
    osc.connect(gain);
    osc.start(start);
    osc.stop(start + CHIME_NOTE_S * 2);
  });
  setTimeout(() => ctx.close(), 1500);
};

const notify = (text) => {
  if (!document.hidden || !window.Notification || Notification.permission !== "granted") return;
  const n = new Notification("Tether", { body: text, tag: "tether-call", silent: true });
  n.onclick = () => {
    window.focus();
    n.close();
  };
};

const startAlert = (text) => {
  if (alerting) return;
  alerting = true;
  baseTitle = document.title;
  document.title = "\u{1F4DE} " + baseTitle;
  chime();
  notify(text);
};

const stopAlert = () => {
  if (!alerting) return;
  alerting = false;
  document.title = baseTitle;
};

const askNotifications = () => {
  if (window.Notification && Notification.permission === "default")
    Notification.requestPermission();
};

// ---- call state from the server ----
let bannerDismissed = false;
let knowsCallState = false;

const peopleText = (members) => {
  const names = members.map((m) => m.name);
  return names.length > 2
    ? names.slice(0, 2).join(", ") + " +" + (names.length - 2)
    : names.join(" & ");
};

const updateCallUi = () => {
  const live = callMembersNow.length > 0;
  [voiceCallBtn, videoCallBtn].forEach((b) => b.classList.toggle("live", live && !inCall));
  banner.hidden = inCall || !live || bannerDismissed;
  bannerText.textContent = peopleText(callMembersNow) + " \u{00B7} on a call";
};

const onCallState = ({ members }) => {
  const wasEmpty = callMembersNow.length === 0;
  callMembersNow = members;
  if (!members.length) {
    bannerDismissed = false;
    stopAlert();
  }
  if (knowsCallState && wasEmpty && members.length && !inCall && !joining)
    startAlert(peopleText(members) + " started a call");
  knowsCallState = true;
  const ids = new Set(members.map((m) => m.id));
  [...peers.keys()].filter((id) => !ids.has(id)).forEach(removePeer);
  updateCallUi();
};

// ---- camera, flashlight, screen ----
const setPressed = (btn, on) => btn.setAttribute("aria-pressed", String(on));
let cameraCount = 0;

const listCameras = async () =>
  (await navigator.mediaDevices.enumerateDevices()).filter(
    (d) => d.kind === "videoinput" && !VIRTUAL_CAMERA.test(d.label)
  );

const torchSupported = () =>
  Boolean(videoTrack && videoTrack.getCapabilities && videoTrack.getCapabilities().torch);

const refreshCameraButtons = () => {
  const camera = videoSource === "camera";
  setPressed(camToggle, camera);
  setIcon(camToggle, camera ? "video" : "videoOff");
  setPressed(screenToggle, videoSource === "screen");
  flipCam.hidden = !camera || cameraCount < 2;
  torchToggle.hidden = !camera || !torchSupported();
  setPressed(torchToggle, torchOn);
};

const setTorch = async (on) => {
  if (!torchSupported()) return;
  try {
    await videoTrack.applyConstraints({ advanced: [{ torch: on }] });
    torchOn = on;
  } catch {
    toast("This camera's flashlight can't be controlled");
  }
  refreshCameraButtons();
};

const stopVideo = () => {
  if (videoTrack) videoTrack.stop();
  videoTrack = null;
  videoSource = null;
};

const useVideo = (track, source) => {
  if (videoTrack && videoTrack !== track) videoTrack.stop();
  videoTrack = track;
  videoSource = source;
  track.contentHint = source === "screen" ? "detail" : "motion";
  track.onended = () => {
    if (videoTrack !== track) return;
    stopVideo();
    videoChanged();
  };
  videoChanged();
};

const videoChanged = () => {
  showLocalVideo();
  sendVideoToAll();
  refreshCameraButtons();
  broadcastState();
};

const openCamera = (extra) =>
  navigator.mediaDevices
    .getUserMedia({ video: { ...VIDEO_CONSTRAINTS, ...extra } })
    .then((s) => s.getVideoTracks()[0]);

const startCamera = async () => {
  try {
    useVideo(await openCamera({ facingMode: "user" }), "camera");
  } catch (err) {
    return toast(mediaError(err, "Camera"));
  }
  cameraCount = (await listCameras()).length;
  if (torchOn) setTorch(true);
  refreshCameraButtons();
};

// Phones can usually open only one camera at a time, so stop the current one first.
const flipCamera = async () => {
  const settings = videoTrack.getSettings();
  const cameras = await listCameras();
  const nextDevice =
    cameras[(cameras.findIndex((c) => c.deviceId === settings.deviceId) + 1) % cameras.length];
  const target = settings.facingMode
    ? { facingMode: { exact: settings.facingMode === "user" ? "environment" : "user" } }
    : { deviceId: { exact: nextDevice.deviceId } };
  videoTrack.stop();
  try {
    useVideo(await openCamera(target), "camera");
  } catch {
    useVideo(await openCamera({ deviceId: { exact: nextDevice.deviceId } }), "camera");
  }
  if (torchOn) setTorch(true); // keep the light on if the new camera has one
};

const toggleCamera = () => {
  if (videoSource === "camera") {
    stopVideo();
    return videoChanged();
  }
  return startCamera();
};

const toggleScreen = async () => {
  if (videoSource === "screen") {
    stopVideo();
    return videoChanged();
  }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia(SCREEN_CONSTRAINTS);
    useVideo(stream.getVideoTracks()[0], "screen");
  } catch {
    toast("Screen sharing was cancelled");
  }
};

// ---- earpiece or speaker (only where the browser exposes both outputs, e.g. Android Chrome) ----
let outputs = { ear: null, speaker: null };
const findOutputs = async () => {
  if (!("setSinkId" in HTMLMediaElement.prototype)) return;
  const all = (await navigator.mediaDevices.enumerateDevices()).filter(
    (d) => d.kind === "audiooutput"
  );
  outputs = {
    ear: all.find((d) => /earpiece|receiver|handset/i.test(d.label)) || null,
    speaker: all.find((d) => /speaker/i.test(d.label)) || null,
  };
  speakerToggle.hidden = !(outputs.ear && outputs.speaker);
};
const applySpeaker = (audio) => {
  const target = speakerOn ? outputs.speaker : outputs.ear;
  if (target && audio.setSinkId) audio.setSinkId(target.deviceId).catch(() => {});
};
const setSpeaker = (on) => {
  speakerOn = on;
  setPressed(speakerToggle, on);
  setIcon(speakerToggle, on ? "speaker" : "ear");
  peers.forEach(({ audio }) => applySpeaker(audio));
};

// ---- joining and leaving ----
const keepAwake = async () => {
  if (!navigator.wakeLock || !inCall) return;
  wakeLock = await navigator.wakeLock.request("screen").catch(() => null);
};
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) keepAwake();
});

const startClock = () => {
  callStart = Date.now();
  callClock = setInterval(
    () => (callTimerEl.textContent = clock((Date.now() - callStart) / 1000)),
    1000
  );
};

const showCall = (visible) => {
  callPanel.hidden = !visible;
  returnBtn.hidden = visible || !inCall;
};

const leave = (tellServer = true) => {
  if (!inCall) return;
  inCall = false;
  [...peers.keys()].forEach(removePeer);
  if (micTrack) micTrack.stop();
  micTrack = null;
  stopVideo();
  torchOn = false;
  localTile?.remove();
  swapped = false;
  layoutTiles();
  localTile = null;
  clearInterval(callClock);
  callTimerEl.textContent = "0:00";
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  showCall(false);
  if (tellServer) postJson("/call/leave", { clientId });
  updateCallUi();
};

const join = async (withVideo) => {
  if (!clientId) return toast("Not connected yet, try again in a second");
  stopAlert();
  askNotifications();
  try {
    micTrack = (await navigator.mediaDevices.getUserMedia({ audio: true })).getAudioTracks()[0];
  } catch (err) {
    return toast(mediaError(err, "Microphone"));
  }
  joining = true;
  const r = await postJson("/call/join", { clientId, name, video: withVideo }).finally(
    () => (joining = false)
  );
  stopAlert();
  if (!r || !r.ok) {
    micTrack.stop();
    micTrack = null;
    return toast(r && r.status === 409 ? "The call is full" : "Could not join the call");
  }
  inCall = true;
  bannerDismissed = false;
  localTile = buildTile(name, true);
  setPressed(micToggle, true);
  setIcon(micToggle, "mic");
  await findOutputs();
  setSpeaker(withVideo || !outputs.ear); // voice calls go to the earpiece where there is one
  if (withVideo) await startCamera();
  refreshCameraButtons();
  showCall(true);
  startClock();
  keepAwake();
  updateCallUi();
  const { peers: others } = await r.json();
  others.forEach((p) => callPeer(p).catch(() => removePeer(p.id)));
};

micToggle.onclick = () => {
  if (!micTrack) return;
  micTrack.enabled = !micTrack.enabled;
  setPressed(micToggle, micTrack.enabled);
  setIcon(micToggle, micTrack.enabled ? "mic" : "micOff");
  showLocalVideo();
  broadcastState();
};
camToggle.onclick = toggleCamera;
flipCam.onclick = () => flipCamera().catch((err) => toast(mediaError(err, "Camera")));
torchToggle.onclick = () => setTorch(!torchOn);
speakerToggle.onclick = () => setSpeaker(!speakerOn);
screenToggle.onclick = toggleScreen;
screenToggle.hidden = !navigator.mediaDevices?.getDisplayMedia;
$id("leaveCall").onclick = () => leave();
$id("minimizeCall").onclick = () => showCall(false);
returnBtn.onclick = () => showCall(true);
$id("joinVoice").onclick = () => join(false);
$id("joinVideo").onclick = () => join(true);
$id("declineCall").onclick = () => {
  bannerDismissed = true;
  stopAlert();
  updateCallUi();
};

if (canUseMedia() && window.RTCPeerConnection) {
  voiceCallBtn.onclick = () => join(false);
  videoCallBtn.onclick = () => join(true);
  onStream((stream) => {
    leave(false); // a new stream means a new client id; the server already dropped the old one
    knowsCallState = false;
    stream.addEventListener("call", (e) => onCallState(JSON.parse(e.data)));
    stream.addEventListener("signal", (e) => queueSignal(JSON.parse(e.data)));
  });
} else {
  [voiceCallBtn, videoCallBtn].forEach((b) => {
    b.disabled = true;
    b.title = "Calls need HTTPS (start the server without --http)";
  });
}
window.addEventListener("pagehide", () => leave());
