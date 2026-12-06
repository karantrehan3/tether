"use strict";
// Minimal QR code encoder (ISO/IEC 18004) for the direct link in the startup banner:
// byte mode, error correction level M, versions 1-10 (up to 213 bytes). Node built-ins only.

const MAX_VERSION = 10;
const EC_LEVEL_M = 0;
const FORMAT_MASK = 0x5412;
const FORMAT_POLY = 0x537;
const VERSION_POLY = 0x1f25;

// Per version: error correction codewords per block, then [block count, data codewords] groups
const BLOCKS_M = [
  null,
  [10, [1, 16]],
  [16, [1, 28]],
  [26, [1, 44]],
  [18, [2, 32]],
  [24, [2, 43]],
  [16, [4, 27]],
  [18, [4, 31]],
  [22, [2, 38], [2, 39]],
  [22, [3, 36], [2, 37]],
  [26, [4, 43], [1, 44]],
];

const ALIGNMENT = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x = x & 0x80 ? (x << 1) ^ 0x11d : x << 1;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

const generator = (degree) => {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    poly.forEach((c, j) => {
      next[j] ^= c;
      next[j + 1] ^= mul(c, EXP[i]);
    });
    poly = next;
  }
  return poly;
};

const errorCorrection = (data, degree) => {
  const gen = generator(degree);
  const rem = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    for (let i = 0; i < degree; i++) rem[i] ^= mul(gen[i + 1], factor);
  }
  return rem;
};

const dataCodewords = (version) =>
  BLOCKS_M[version].slice(1).reduce((sum, [count, size]) => sum + count * size, 0);
const countBits = (version) => (version < 10 ? 8 : 16);

const pickVersion = (length) => {
  for (let v = 1; v <= MAX_VERSION; v++) {
    if (4 + countBits(v) + length * 8 <= dataCodewords(v) * 8) return v;
  }
  return 0;
};

const buildCodewords = (bytes, version) => {
  const capacityBits = dataCodewords(version) * 8;
  const bits = [];
  const push = (value, width) => {
    for (let i = width - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, countBits(version));
  bytes.forEach((b) => push(b, 8));
  push(0, Math.min(4, capacityBits - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xec; data.length < capacityBits / 8; pad ^= 0xec ^ 0x11) data.push(pad);

  const [ecPerBlock, ...groups] = BLOCKS_M[version];
  const blocks = [];
  let offset = 0;
  groups.forEach(([count, size]) => {
    for (let i = 0; i < count; i++) {
      const block = data.slice(offset, offset + size);
      blocks.push({ block, ec: errorCorrection(block, ecPerBlock) });
      offset += size;
    }
  });
  const interleave = (lists) => {
    const longest = Math.max(...lists.map((l) => l.length));
    const result = [];
    for (let i = 0; i < longest; i++) lists.forEach((l) => i < l.length && result.push(l[i]));
    return result;
  };
  return [...interleave(blocks.map((b) => b.block)), ...interleave(blocks.map((b) => b.ec))];
};

const bchBits = (value, poly, degree) => {
  let rem = value;
  for (let i = 0; i < degree; i++) rem = (rem << 1) ^ ((rem >>> (degree - 1)) * poly);
  return rem & ((1 << degree) - 1);
};

const createGrid = (version) => {
  const size = version * 4 + 17;
  const dark = Array.from({ length: size }, () => new Array(size).fill(false));
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, on) => {
    dark[y][x] = on;
    reserved[y][x] = true;
  };

  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ].forEach(([cx, cy]) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, ring !== 2 && ring !== 4);
      }
    }
  });
  const centres = ALIGNMENT[version];
  const last = centres.length - 1;
  centres.forEach((cy, i) =>
    centres.forEach((cx, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++)
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    })
  );
  if (version >= 7) {
    const bits = (version << 12) | bchBits(version, VERSION_POLY, 12);
    for (let i = 0; i < 18; i++) {
      const on = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, on);
      set(b, a, on);
    }
  }
  return { size, dark, reserved, set };
};

const drawFormat = (grid, mask) => {
  const { size, set } = grid;
  const data = (EC_LEVEL_M << 3) | mask;
  const bits = ((data << 10) | bchBits(data, FORMAT_POLY, 10)) ^ FORMAT_MASK;
  const bit = (i) => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
  set(8, size - 8, true);
};

const placeCodewords = (grid, codewords) => {
  const { size, dark, reserved } = grid;
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const y = upward ? size - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (reserved[y][x] || i >= codewords.length * 8) continue;
        dark[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
        i++;
      }
    }
  }
};

const penalty = (dark) => {
  const size = dark.length;
  let score = 0;
  const lines = [...dark, ...dark.map((_, x) => dark.map((row) => row[x]))];
  const finderLike = /10111010000|00001011101/g;
  lines.forEach((line) => {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    const text = line.map(Number).join("");
    score += (text.match(finderLike) || []).length * 40;
  });
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = dark[y][x];
      if (c === dark[y][x + 1] && c === dark[y + 1][x] && c === dark[y + 1][x + 1]) score += 3;
    }
  }
  const total = size * size;
  const darkCount = dark.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
  score += (Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1) * 10;
  return score;
};

/**
 * Encodes text as a QR code.
 * @param {string} text
 * @param {{ mask?: number }} [options] force a mask pattern (0-7) instead of the lowest penalty
 * @returns {boolean[][] | null} rows of modules, true = dark; null when the text is too long
 */
const encode = (text, options = {}) => {
  const bytes = [...Buffer.from(text, "utf8")];
  const version = pickVersion(bytes.length);
  if (!version) return null;
  const codewords = buildCodewords(bytes, version);
  const base = createGrid(version);
  drawFormat(base, 0);
  placeCodewords(base, codewords);

  const masked = (mask) => {
    const grid = { ...base, dark: base.dark.map((row) => [...row]) };
    grid.set = (x, y, on) => (grid.dark[y][x] = on);
    for (let y = 0; y < base.size; y++) {
      for (let x = 0; x < base.size; x++) {
        if (!base.reserved[y][x] && MASKS[mask](x, y)) grid.dark[y][x] = !grid.dark[y][x];
      }
    }
    drawFormat(grid, mask);
    return grid.dark;
  };

  if (options.mask !== undefined) return masked(options.mask);
  return MASKS.map((_, m) => masked(m)).reduce((best, next) =>
    penalty(next) < penalty(best) ? next : best
  );
};

module.exports = { encode };
