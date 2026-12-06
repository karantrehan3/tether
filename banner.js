"use strict";
// Startup screen: the TETHER wordmark in the brand's orange gradient, then the links and the
// code. Colour and the short reveal only happen on a real terminal; NO_COLOR turns colour off.

const LOGO = [
  "████████╗███████╗████████╗██╗  ██╗███████╗██████╗ ",
  "╚══██╔══╝██╔════╝╚══██╔══╝██║  ██║██╔════╝██╔══██╗",
  "   ██║   █████╗     ██║   ███████║█████╗  ██████╔╝",
  "   ██║   ██╔══╝     ██║   ██╔══██║██╔══╝  ██╔══██╗",
  "   ██║   ███████╗   ██║   ██║  ██║███████╗██║  ██║",
  "   ╚═╝   ╚══════╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝",
];
const LOGO_MIN_COLUMNS = 56;
const REVEAL_MS = 35;
const GRADIENT = [
  [255, 169, 77],
  [255, 107, 53],
  [232, 89, 12],
];
const SHADOW = [138, 58, 18];
const ACCENT = [255, 107, 53];
const OK = [64, 192, 87];
const WARN = [250, 176, 5];
const MUTED = [138, 131, 120];
const INK_ON_ACCENT = [29, 27, 24];
const QR_DARK = [0, 0, 0];
const QR_LIGHT = [255, 255, 255];
const QR_QUIET_ZONE = 2;

const out = process.stdout;
const isTTY = Boolean(out.isTTY);
const colorOn =
  !("NO_COLOR" in process.env) &&
  (process.env.FORCE_COLOR ? process.env.FORCE_COLOR !== "0" : isTTY);
const trueColor =
  /truecolor|24bit/i.test(process.env.COLORTERM || "") ||
  process.platform === "win32" ||
  Boolean(process.env.WT_SESSION);

const to256 = ([r, g, b]) =>
  16 + 36 * Math.round((r / 255) * 5) + 6 * Math.round((g / 255) * 5) + Math.round((b / 255) * 5);
const fg = (rgb) => (trueColor ? "38;2;" + rgb.join(";") : "38;5;" + to256(rgb));
const bg = (rgb) => (trueColor ? "48;2;" + rgb.join(";") : "48;5;" + to256(rgb));

/** @param {string} text @param {string[]} codes */
const paint = (text, ...codes) =>
  colorOn && codes.length ? "\x1b[" + codes.join(";") + "m" + text + "\x1b[0m" : text;
const bold = (t) => paint(t, "1");
const dim = (t) => paint(t, fg(MUTED));
const accent = (t) => paint(t, "1", fg(ACCENT));

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const gradientAt = (t) =>
  t < 0.5 ? mix(GRADIENT[0], GRADIENT[1], t * 2) : mix(GRADIENT[1], GRADIENT[2], (t - 0.5) * 2);

const paintLogoRow = (row) =>
  [...row]
    .map((ch, i, all) => {
      if (ch === " ") return ch;
      const rgb = ch === "█" ? gradientAt(i / (all.length - 1)) : SHADOW;
      return paint(ch, fg(rgb));
    })
    .join("");

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const line = (text = "") => out.write(text + "\n");

const printLogo = () => {
  line();
  if (!isTTY || (out.columns || 80) < LOGO_MIN_COLUMNS) {
    line("  " + paint(" T ", "1", fg(INK_ON_ACCENT), bg(ACCENT)) + " " + bold("TETHER"));
    return;
  }
  LOGO.forEach((row) => {
    line("  " + paintLogoRow(row));
    if (colorOn) pause(REVEAL_MS);
  });
};

// Two modules per character cell, stacked vertically. Cells whose halves match are drawn as
// background colour only; mixed cells use an upper half block with the top module as foreground
// and the bottom as background. Glyph gaps from line height or letter spacing then only fall on
// module edges, never through solid areas. Without colour, block glyphs mark the light modules.
/** @param {boolean[][]} matrix @returns {string[]} */
const qrRows = (matrix) => {
  const size = matrix.length + QR_QUIET_ZONE * 2;
  const isDark = (x, y) => Boolean(matrix[y - QR_QUIET_ZONE]?.[x - QR_QUIET_ZONE]);
  const colour = (dark) => (dark ? QR_DARK : QR_LIGHT);
  const rows = [];
  for (let y = 0; y < size; y += 2) {
    let row = "";
    for (let x = 0; x < size; x++) {
      const top = isDark(x, y);
      const bottom = y + 1 < size ? isDark(x, y + 1) : false;
      if (!colorOn) row += !top && !bottom ? "█" : !top ? "▀" : !bottom ? "▄" : " ";
      else if (top === bottom) row += paint(" ", bg(colour(top)));
      else row += paint("▀", fg(colour(top)), bg(colour(bottom)));
    }
    rows.push(row);
  }
  return rows;
};

const visibleWidth = (text) => [...text.replace(/\x1b\[[0-9;]*m/g, "")].length;
const COLUMN_GAP = 6;

/** Prints two columns side by side when the terminal is wide enough, else one under the other */
const printColumns = (left, right) => {
  const leftWidth = Math.max(...left.map(visibleWidth));
  const rightWidth = Math.max(0, ...right.map(visibleWidth));
  if (!right.length) return left.forEach((l) => line(l));
  if ((out.columns || 80) < leftWidth + COLUMN_GAP + rightWidth) {
    left.forEach((l) => line(l));
    line();
    return right.forEach((r) => line("  " + r));
  }
  const height = Math.max(left.length, right.length);
  for (let i = 0; i < height; i++) {
    const l = left[i] || "";
    const pad = " ".repeat(leftWidth - visibleWidth(l) + COLUMN_GAP);
    line((l + pad + (right[i] || "")).trimEnd());
  }
};

const label = (text) => "  " + accent("➜") + "  " + bold(text.padEnd(8));
const indent = " ".repeat(13);

/**
 * @param {{ urls: string[], code: string, direct: string, secure: boolean, qr?: boolean[][] | null }} info
 */
const printBanner = ({ urls, code, direct, secure, qr }) => {
  printLogo();
  line();
  line("  " + dim("The group chat that lives on your Wi-Fi."));
  line();
  const status = secure ? "Running over HTTPS" : "Running over plain HTTP";
  const [first = direct, ...rest] = urls;
  const left = [
    "  " + paint("●", fg(secure ? OK : WARN)) + " " + status,
    "",
    label("Open") + accent(first),
    ...rest.map((u) => indent + u),
    label("Code") + paint(" " + code + " ", "1", fg(INK_ON_ACCENT), bg(ACCENT)),
    label("Direct") + direct,
  ];
  const showQr = qr && isTTY && (out.columns || 80) >= qr.length + QR_QUIET_ZONE * 2 + 2;
  const right = showQr ? [dim("Scan to join from a phone"), ...qrRows(qr)] : [];
  printColumns(left, right);
  line();
  line("  " + dim("Files stream straight from the sender's browser; nothing is stored here."));
};

/** @param {string} fingerprint @param {boolean} selfSigned */
const printCertHelp = (fingerprint, selfSigned) => {
  line();
  line(
    "  " +
      bold("Certificate") +
      "  " +
      dim("SHA-256 starts with ") +
      accent(fingerprint.slice(0, 11))
  );
  const half = fingerprint.length / 2 + 1;
  line("  " + dim(fingerprint.slice(0, half)));
  line("  " + dim(fingerprint.slice(half)));
  if (!selfSigned) return;
  line();
  line("  " + dim("Each browser warns once per network because this certificate is self-signed."));
  line("  " + dim("Check the fingerprint above matches the browser's certificate viewer, then:"));
  line("    " + bold("Chrome / Edge") + "  Advanced, then Proceed");
  line("    " + bold("Safari       ") + "  Show Details, then visit this website");
  line("    " + bold("Firefox      ") + "  Advanced, then Accept the Risk and Continue");
  line();
};

/** @param {string} text */
const printWarning = (text) => {
  text
    .split("\n")
    .filter(Boolean)
    .forEach((l) => line("  " + paint("!", "1", fg(WARN)) + " " + l));
};

module.exports = { printBanner, printCertHelp, printWarning };
