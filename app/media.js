// WhatsApp-style photos and videos. The sender's tab makes a small JPEG thumbnail and sends
// it with the offer, so every bubble has the right shape and a picture at once, even after the
// sender leaves. The full image streams from the sender's tab and is kept here once seen.
const isImage = (f) => f.inline && f.type.startsWith("image/");
const isVideo = (f) => Boolean(f.video);

const THUMB_PX = 320;
const THUMB_QUALITY = 0.6;
const MIN_RATIO = 0.6; // taller photos are cropped in the bubble, like WhatsApp
const MAX_RATIO = 1.9;

const seen = new Map(); // file id -> object URL of the full image, kept once loaded
const remember = (id, blob) => {
  if (!seen.has(id)) seen.set(id, URL.createObjectURL(blob));
  return seen.get(id);
};

const drawThumb = (source, w, h) => {
  const scale = Math.min(1, THUMB_PX / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", THUMB_QUALITY);
};

const videoFrame = (file) =>
  new Promise((resolve, reject) => {
    const v = document.createElement("video");
    const url = URL.createObjectURL(file);
    const done = (fn, value) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      fn(value);
    };
    const timer = setTimeout(() => done(reject, new Error("timeout")), 4000);
    v.muted = true;
    v.preload = "auto";
    v.onloadeddata = () => (v.currentTime = Math.min(0.5, (v.duration || 1) / 2));
    v.onseeked = () =>
      done(resolve, {
        w: v.videoWidth,
        h: v.videoHeight,
        thumb: drawThumb(v, v.videoWidth, v.videoHeight),
        duration: v.duration,
      });
    v.onerror = () => done(reject, new Error("unreadable"));
    v.src = url;
  });

// Size and thumbnail for an offer; anything the browser cannot decode simply gets none.
const mediaInfo = async (file) => {
  try {
    if (file.type.startsWith("image/")) {
      const bmp = await createImageBitmap(file);
      const info = { w: bmp.width, h: bmp.height, thumb: drawThumb(bmp, bmp.width, bmp.height) };
      bmp.close();
      return info;
    }
    if (file.type.startsWith("video/")) return await videoFrame(file);
  } catch {}
  return {};
};

const fetchFull = async (f) => {
  const r = await fetch("/files/" + f.id + "?inline");
  if (!r.ok) throw new Error(String(r.status));
  return remember(f.id, await r.blob());
};

// Your own files come from this tab; others' load when the bubble scrolls into view.
const fullSrc = (f, mine) => {
  if (seen.has(f.id)) return Promise.resolve(seen.get(f.id));
  const local = mine && myFiles.get(f.id);
  return local ? Promise.resolve(remember(f.id, local)) : fetchFull(f);
};

const lazy = new IntersectionObserver(
  (entries) =>
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      lazy.unobserve(e.target);
      e.target.loadFull?.();
    }),
  { rootMargin: "300px" }
);

const ratioOf = (f) => (f.w && f.h ? Math.min(MAX_RATIO, Math.max(MIN_RATIO, f.w / f.h)) : 4 / 3);

// ---- full-screen viewer, with previous/next across every photo and video in the chat ----
let viewerEl = null;
let viewerItems = [];
let viewerAt = 0;

const closeViewer = () => {
  if (!viewerEl) return;
  viewerEl.remove();
  viewerEl = null;
};

const showInViewer = (i) => {
  viewerAt = (i + viewerItems.length) % viewerItems.length;
  const { f, mine, label } = viewerItems[viewerAt].mediaInfo;
  viewerEl.querySelector(".viewer-title").textContent = label;
  const dl = viewerEl.querySelector(".viewer-dl");
  dl.href = seen.get(f.id) || "/files/" + f.id;
  dl.download = f.name;
  const body = viewerEl.querySelector(".viewer-body");
  const media = el(isVideo(f) ? "video" : "img");
  if (isVideo(f)) {
    Object.assign(media, { controls: true, autoplay: true, playsInline: true });
    if (f.thumb) media.poster = f.thumb;
  } else {
    media.alt = f.name;
    if (f.w && f.h) {
      media.classList.add("sized");
      media.style.setProperty("--ar", f.w / f.h);
    }
    media.onclick = () => media.classList.toggle("zoomed");
  }
  const offline = f.online === false && !seen.has(f.id);
  if (isVideo(f))
    media.src = offline
      ? ""
      : mine && myFiles.get(f.id)
        ? remember(f.id, myFiles.get(f.id))
        : "/files/" + f.id + "?inline";
  else {
    media.src = seen.get(f.id) || f.thumb || "";
    if (!seen.has(f.id) && !offline && isImage(f))
      fullSrc(f, mine).then(
        (src) => media.isConnected && (media.src = src),
        () => {}
      );
  }
  body.replaceChildren(media);
  viewerEl.classList.toggle("single", viewerItems.length < 2);
};

const viewerButton = (iconName, label, onClick, cls = "icon-btn") => {
  const b = el("button", cls);
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.append(icon(iconName));
  b.onclick = onClick;
  return b;
};

const openViewer = (btn) => {
  closeViewer();
  viewerItems = [...document.querySelectorAll("#log .media")].filter((b) => b.mediaInfo);
  viewerEl = el("div", "viewer");
  viewerEl.setAttribute("role", "dialog");
  viewerEl.setAttribute("aria-modal", "true");
  const bar = el("div", "viewer-bar");
  const close = viewerButton("x", "Close", closeViewer);
  const dl = el("a", "icon-btn viewer-dl");
  dl.setAttribute("aria-label", "Download");
  dl.append(icon("download"));
  bar.append(close, el("span", "viewer-title"), dl);
  const body = el("div", "viewer-body");
  body.onclick = (e) => e.target === body && closeViewer();
  let startX = null;
  body.onpointerdown = (e) => (startX = e.clientX);
  body.onpointerup = (e) => {
    const dx = startX === null ? 0 : e.clientX - startX;
    startX = null;
    if (Math.abs(dx) > 60 && !body.querySelector(".zoomed"))
      showInViewer(viewerAt + (dx < 0 ? 1 : -1));
  };
  viewerEl.append(
    bar,
    body,
    viewerButton(
      "chevron",
      "Previous",
      () => showInViewer(viewerAt - 1),
      "icon-btn viewer-nav prev"
    ),
    viewerButton("chevron", "Next", () => showInViewer(viewerAt + 1), "icon-btn viewer-nav next")
  );
  document.body.append(viewerEl);
  showInViewer(Math.max(0, viewerItems.indexOf(btn)));
  close.focus();
};

document.addEventListener("keydown", (e) => {
  if (!viewerEl) return;
  if (e.key === "Escape") closeViewer();
  if (e.key === "ArrowLeft") showInViewer(viewerAt - 1);
  if (e.key === "ArrowRight") showInViewer(viewerAt + 1);
});

// ---- the bubble ----
const buildMedia = (f, mine, label) => {
  const btn = el("button", "media" + (isVideo(f) ? " is-video" : ""));
  btn.type = "button";
  btn.setAttribute("aria-label", (isVideo(f) ? "Play " : "Open ") + f.name);
  btn.style.setProperty("--ar", ratioOf(f));
  btn.mediaInfo = { f, mine, label };
  const img = el("img");
  img.alt = "";
  if (f.thumb) img.src = f.thumb;
  btn.append(img);
  if (isVideo(f)) {
    const badge = el("span", "play-badge");
    badge.append(icon("play"));
    btn.append(
      badge,
      el("span", "media-meta", f.duration ? clock(f.duration) : formatSize(f.size))
    );
  } else if (isImage(f) && (seen.has(f.id) || f.online !== false)) {
    btn.classList.add("loading");
    let started = false;
    btn.loadFull = () => {
      if (started) return;
      started = true;
      lazy.unobserve(btn);
      fullSrc(f, mine).then(
        (src) => {
          img.onload = () => btn.classList.remove("loading");
          img.src = src;
        },
        () => btn.classList.remove("loading")
      );
    };
    // Your own photo loads from this tab once its share finishes (see offerFile)
    if (seen.has(f.id) || (mine && myFiles.has(f.id))) btn.loadFull();
    else if (!mine) lazy.observe(btn);
  }
  if (f.online === false && !seen.has(f.id)) btn.append(el("span", "media-meta", "sender offline"));
  btn.onclick = () => openViewer(btn);
  return btn;
};

const hasMediaPreview = (f) =>
  (isImage(f) || isVideo(f) || (f.thumb && f.type.startsWith("image/"))) &&
  (f.online !== false || Boolean(f.thumb) || seen.has(f.id));
