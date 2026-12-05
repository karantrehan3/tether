// WhatsApp-style photos and videos: a preview in the bubble, full screen on tap.
// The bytes come from the sender's tab on demand (or straight from this tab for your own).
const isImage = (f) => f.inline && f.type.startsWith("image/");
const isVideo = (f) => Boolean(f.video);

const mediaSrc = (f, mine) => {
  const local = mine && myFiles.get(f.id);
  return local ? URL.createObjectURL(local) : "/files/" + f.id + "?inline";
};

let viewerEl = null;
const closeViewer = () => {
  if (!viewerEl) return;
  viewerEl.querySelectorAll("video").forEach((v) => v.pause());
  viewerEl.remove();
  viewerEl = null;
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeViewer();
});

const openViewer = (f, mine) => {
  closeViewer();
  viewerEl = el("div", "viewer");
  viewerEl.setAttribute("role", "dialog");
  viewerEl.setAttribute("aria-label", f.name);
  const bar = el("div", "viewer-bar");
  const close = el("button", "icon-btn");
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  close.append(icon("x"));
  close.onclick = closeViewer;
  const download = el("a", "icon-btn");
  download.href = "/files/" + f.id;
  download.download = f.name;
  download.setAttribute("aria-label", "Download");
  download.append(icon("download"));
  bar.append(close, el("span", "viewer-title", f.name), download);
  const body = el("div", "viewer-body");
  const media = el(isVideo(f) ? "video" : "img");
  media.src = mediaSrc(f, mine);
  if (isVideo(f)) {
    media.controls = true;
    media.autoplay = true;
    media.playsInline = true;
  } else media.alt = f.name;
  body.append(media);
  body.onclick = (e) => e.target === body && closeViewer();
  viewerEl.append(bar, body);
  document.body.append(viewerEl);
  close.focus();
};

const buildImage = (f, mine) => {
  const btn = el("button", "media");
  btn.type = "button";
  btn.setAttribute("aria-label", "Open " + f.name);
  const img = el("img");
  img.src = mediaSrc(f, mine);
  img.alt = f.name;
  img.loading = "lazy";
  btn.append(img);
  btn.onclick = () => openViewer(f, mine);
  return btn;
};

const buildVideo = (f, mine) => {
  const btn = el("button", "media video-thumb");
  btn.type = "button";
  btn.setAttribute("aria-label", "Play " + f.name);
  const badge = el("span", "play-badge");
  badge.append(icon("play"));
  btn.append(badge, el("span", "video-size", formatSize(f.size)));
  btn.onclick = () => openViewer(f, mine);
  return btn;
};

const buildMedia = (f, mine) => (isVideo(f) ? buildVideo(f, mine) : buildImage(f, mine));
const hasMediaPreview = (f) => f.online !== false && (isImage(f) || isVideo(f));
