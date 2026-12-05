// Voice notes are recorded here, then shared like any other file (they stay in this tab).
const AUDIO_PLAY_MAX = 25 * 1024 * 1024;
const MAX_RECORDING_MS = 5 * 60 * 1000;
const RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"];
const canUseMedia = () => Boolean(window.isSecureContext && navigator.mediaDevices);

const isPlayable = (f) =>
  f.type.startsWith("audio/") && f.size <= AUDIO_PLAY_MAX && f.online !== false;

const fetchAudio = async (f, mine) => {
  const local = mine && myFiles.get(f.id);
  if (local) return local;
  const r = await fetch("/files/" + f.id);
  if (!r.ok) throw new Error(await r.text());
  return new Blob([await r.arrayBuffer()], { type: f.type });
};

// Fetch on demand: each play pulls the bytes from the sender's tab once.
const buildAudioPlayer = (f, mine) => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "play";
  btn.textContent = "\u{25B6} Play";
  btn.onclick = async () => {
    btn.disabled = true;
    btn.textContent = "loading\u{2026}";
    try {
      const audio = document.createElement("audio");
      audio.className = "voice";
      audio.controls = true;
      audio.src = URL.createObjectURL(await fetchAudio(f, mine));
      btn.replaceWith(audio);
      audio.play().catch(() => {});
    } catch (err) {
      btn.disabled = false;
      btn.textContent = "\u{25B6} Play";
      alert("Could not play this voice note: " + err.message);
    }
  };
  return btn;
};

const micBtn = document.getElementById("mic");
let recorder = null;
let recordTimer = null;

const stamp = () => new Date().toTimeString().slice(0, 8).replaceAll(":", "");
const extFor = (type) => (type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm");

const showElapsed = (start) => {
  const s = Math.floor((Date.now() - start) / 1000);
  micBtn.textContent = "\u{25A0} " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
};

const stopRecording = () => {
  if (recorder && recorder.state === "recording") recorder.stop();
};

const startRecording = async () => {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    return alert("Microphone access was blocked.");
  }
  const mimeType = RECORDING_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) || "";
  recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
  const chunks = [];
  const start = Date.now();
  recorder.ondataavailable = (e) => chunks.push(e.data);
  recorder.onstop = () => {
    clearInterval(recordTimer);
    stream.getTracks().forEach((t) => t.stop());
    micBtn.classList.remove("recording");
    micBtn.textContent = "\u{1F3A4}";
    const type = (recorder.mimeType || "audio/webm").split(";")[0];
    recorder = null;
    if (Date.now() - start < 500) return; // a tap, not a recording
    shareOne(new File(chunks, "voice-note-" + stamp() + "." + extFor(type), { type }));
  };
  recorder.start();
  micBtn.classList.add("recording");
  showElapsed(start);
  recordTimer = setInterval(() => {
    showElapsed(start);
    if (Date.now() - start > MAX_RECORDING_MS) stopRecording();
  }, 250);
};

if (canUseMedia() && window.MediaRecorder) {
  micBtn.onclick = () => (recorder ? stopRecording() : startRecording());
} else {
  micBtn.disabled = true;
  micBtn.title = "Voice notes need HTTPS (run the server with --https)";
}
