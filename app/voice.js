// Voice notes: record, optionally listen back, then share like any other file (bytes stay in
// this tab until someone plays them).
const AUDIO_PLAY_MAX = 25 * 1024 * 1024;
const MAX_RECORDING_MS = 5 * 60 * 1000;
const MIN_RECORDING_MS = 500;
const RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"];
const canUseMedia = () => Boolean(window.isSecureContext && navigator.mediaDevices);
const canRecord = () => canUseMedia() && Boolean(window.MediaRecorder);

const isPlayable = (f) =>
  f.type.startsWith("audio/") && f.size <= AUDIO_PLAY_MAX && f.online !== false;
const isVoiceNote = (f) => f.type.startsWith("audio/") && f.name.startsWith("voice-note-");
const clock = (s) => {
  const t = Math.max(0, Math.round(s || 0));
  return Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0");
};

// Explain getUserMedia failures in words people can act on
const mediaError = (err, what) => {
  const reasons = {
    NotAllowedError:
      what +
      " permission is blocked. Allow it from the site settings icon next to the address bar" +
      " (on a Mac also check System Settings > Privacy & Security > " +
      what +
      ").",
    NotFoundError: "No " + what.toLowerCase() + " was found on this device.",
    NotReadableError:
      "The " + what.toLowerCase() + " is busy in another app, or blocked by the system.",
    SecurityError: what + " needs HTTPS. Start the server without --http.",
  };
  return reasons[err && err.name] || what + " error: " + ((err && err.message) || err);
};

// ---- playing voice notes in the chat ----
let playingAudio = null;

const fetchAudio = async (f, mine) => {
  const local = mine && myFiles.get(f.id);
  if (local) return local;
  const r = await fetch("/files/" + f.id);
  if (!r.ok) throw new Error(await r.text());
  return new Blob([await r.arrayBuffer()], { type: f.type });
};

// MediaRecorder files often report an Infinite duration, so prefer the length sent with the note
const knownDuration = (audio, fallback) =>
  Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : fallback;

const wirePlayer = (btn, bar, time, getAudio, fallbackDuration) => {
  let audio = null;
  const show = () => {
    const total = knownDuration(audio, fallbackDuration());
    bar.style.setProperty("--p", total ? Math.min(1, audio.currentTime / total) : 0);
    time.textContent = clock(audio.paused && !audio.currentTime ? total : audio.currentTime);
  };
  btn.onclick = async () => {
    if (!audio) {
      btn.disabled = true;
      try {
        audio = new Audio(URL.createObjectURL(await getAudio()));
      } catch (err) {
        btn.disabled = false;
        return toast("Could not load the voice note: " + err.message);
      }
      btn.disabled = false;
      audio.ontimeupdate = show;
      audio.onplay = () => setIcon(btn, "pause");
      audio.onpause = () => setIcon(btn, "play");
      audio.onended = () => {
        audio.currentTime = 0;
        show();
      };
    }
    if (!audio.paused) return audio.pause();
    if (playingAudio && playingAudio !== audio) playingAudio.pause();
    playingAudio = audio;
    audio.play().catch((err) => toast("Playback failed: " + err.message));
  };
};

const buildVoicePlayer = (f, mine) => {
  const wrap = el("div", "voice");
  const btn = el("button", "vplay");
  btn.type = "button";
  btn.setAttribute("aria-label", "Play voice note");
  btn.append(icon("play"));
  const bar = el("div", "vbar");
  bar.append(el("span", "vfill"));
  const time = el("span", "vtime", f.duration ? clock(f.duration) : "");
  const mic = el("span", "vmic");
  mic.append(icon("mic"));
  wrap.append(btn, bar, time, mic);
  if (f.online === false) btn.disabled = true;
  wirePlayer(
    btn,
    bar,
    time,
    () => fetchAudio(f, mine),
    () => f.duration || 0
  );
  return wrap;
};

// ---- recording ----
const form = document.getElementById("form");
const recCancel = document.getElementById("recCancel");
const recReview = document.getElementById("recReview");
const recPlay = document.getElementById("recPlay");
const recTime = document.getElementById("recTime");
const recHint = document.getElementById("recHint");
const recBar = document.getElementById("recBar");

let recorder = null;
let recordTimer = null;
let recording = null; // { blob, type, duration } once stopped for review
let reviewAudio = null;
let wantSend = false;

const stamp = () => new Date().toTimeString().slice(0, 8).replaceAll(":", "");
const extFor = (type) => (type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm");

const setMode = (mode) => {
  form.dataset.mode = mode; // "" | "recording" | "review"
  recBar.hidden = !mode;
  recReview.hidden = mode !== "recording";
  recPlay.hidden = mode !== "review";
  recHint.textContent =
    mode === "recording" ? "Recording\u{2026}" : mode === "review" ? "Listen, then send" : "";
  refreshSendIcon();
};

const refreshSendIcon = () => {
  const showMic = canRecord() && !form.dataset.mode && !input.value.trim();
  setIcon(sendBtn, showMic ? "mic" : "send");
  sendBtn.setAttribute("aria-label", showMic ? "Record a voice note" : "Send");
};
composerHooks.push(refreshSendIcon);

const resetRecording = () => {
  if (reviewAudio) reviewAudio.pause();
  reviewAudio = null;
  recording = null;
  setIcon(recPlay, "play");
  setMode("");
};

const shareRecording = ({ blob, type, duration }) =>
  shareOne(new File([blob], "voice-note-" + stamp() + "." + extFor(type), { type }), {
    duration: Math.round(duration),
  });

const startRecording = async () => {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    return toast(mediaError(err, "Microphone"));
  }
  const mimeType = RECORDING_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) || "";
  recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
  const chunks = [];
  const start = Date.now();
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = () => {
    clearInterval(recordTimer);
    stream.getTracks().forEach((t) => t.stop());
    const type = (recorder.mimeType || "audio/webm").split(";")[0];
    const duration = (Date.now() - start) / 1000;
    recorder = null;
    if (duration * 1000 < MIN_RECORDING_MS || !chunks.length) return resetRecording();
    const result = { blob: new Blob(chunks, { type }), type, duration };
    if (wantSend) {
      resetRecording();
      return shareRecording(result);
    }
    recording = result;
    recTime.textContent = clock(duration);
    setMode("review");
  };
  recorder.start(1000); // regular chunks, so a long note never sits in one buffer
  wantSend = false;
  setMode("recording");
  recTime.textContent = "0:00";
  recordTimer = setInterval(() => {
    recTime.textContent = clock((Date.now() - start) / 1000);
    if (Date.now() - start > MAX_RECORDING_MS) stopRecording(false);
  }, 250);
};

const stopRecording = (send) => {
  wantSend = send;
  if (recorder && recorder.state !== "inactive") recorder.stop();
};

// The send button records when the box is empty, sends the note while recording or reviewing
sendOverride = () => {
  if (form.dataset.mode === "recording") return (stopRecording(true), true);
  if (form.dataset.mode === "review") {
    const note = recording;
    resetRecording();
    if (note) shareRecording(note);
    return true;
  }
  if (canRecord() && !input.value.trim()) return (startRecording(), true);
  return false;
};

recReview.onclick = () => stopRecording(false);
recCancel.onclick = () => {
  if (recorder) {
    wantSend = false;
    recorder.onstop = null;
    recorder.stream.getTracks().forEach((t) => t.stop());
    recorder.stop();
    recorder = null;
    clearInterval(recordTimer);
  }
  resetRecording();
};
recPlay.onclick = () => {
  if (!recording) return;
  if (!reviewAudio) {
    const audio = new Audio(URL.createObjectURL(recording.blob));
    const total = recording.duration;
    audio.onplay = () => setIcon(recPlay, "pause");
    audio.onpause = () => setIcon(recPlay, "play");
    audio.ontimeupdate = () => (recTime.textContent = clock(audio.currentTime));
    audio.onended = () => (recTime.textContent = clock(total));
    reviewAudio = audio;
  }
  if (reviewAudio.paused) reviewAudio.play();
  else reviewAudio.pause();
};

setMode("");
