const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { encode } = require("../qr");

const DIRECT = "https://192.168.1.3:8787/?k=K7QM2XPA";
const fingerprint = (matrix) =>
  crypto
    .createHash("sha256")
    .update(matrix.map((row) => row.map(Number).join("")).join("\n"))
    .digest("hex");

// Read the 15 format bits next to the top-left finder and undo the fixed XOR mask
const readFormat = (m) => {
  const cells = [
    [8, 0],
    [8, 1],
    [8, 2],
    [8, 3],
    [8, 4],
    [8, 5],
    [8, 7],
    [8, 8],
    [7, 8],
    [5, 8],
    [4, 8],
    [3, 8],
    [2, 8],
    [1, 8],
    [0, 8],
  ];
  const bits = cells.reduce((acc, [x, y], i) => acc | (Number(m[y][x]) << i), 0) ^ 0x5412;
  return { level: bits >>> 13, mask: (bits >>> 10) & 7 };
};

test("picks the smallest version that fits", () => {
  assert.equal(encode("a").length, 21);
  assert.equal(encode(DIRECT).length, 29);
  assert.equal(encode("w".repeat(213)).length, 57);
});

test("returns null when the text does not fit in version 10", () => {
  assert.equal(encode("w".repeat(214)), null);
});

test("draws the three finder patterns", () => {
  const m = encode(DIRECT);
  const n = m.length;
  for (const [x0, y0] of [
    [0, 0],
    [n - 7, 0],
    [0, n - 7],
  ]) {
    for (let i = 0; i < 7; i++) {
      assert.equal(m[y0][x0 + i], true);
      assert.equal(m[y0 + 6][x0 + i], true);
      assert.equal(m[y0 + 2][x0 + 2 + (i % 3)], true);
    }
    assert.equal(m[y0 + 1][x0 + 1], false);
  }
});

test("writes level M and the chosen mask into the format bits", () => {
  for (let mask = 0; mask < 8; mask++) {
    assert.deepEqual(readFormat(encode(DIRECT, { mask })), { level: 0, mask });
  }
});

// Fingerprints of matrices checked module for module against the qrcode npm package
// and decoded with jsQR when this encoder was written
test("matches known-good matrices, including version information (v7+)", () => {
  assert.equal(
    fingerprint(encode(DIRECT, { mask: 2 })),
    "061ce0866fa9ecd6f7b767ea8679022d45805a8fab4225c083bc157c6ba505f1"
  );
  assert.equal(
    fingerprint(encode("w".repeat(213), { mask: 5 })),
    "5988c6696426e683bf49e7679088e30c7aadf469c94704fc202af1eeffe57554"
  );
});
