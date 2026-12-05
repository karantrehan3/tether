"use strict";
// Self-signed TLS certificate for the LAN, built with Node's crypto only (no openssl):
// an ECDSA P-256 key and an X.509 v3 certificate encoded by hand in DER.
const crypto = require("node:crypto");
const net = require("node:net");

const len = (n) => {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
const seq = (...parts) => tlv(0x30, ...parts);
const set = (...parts) => tlv(0x31, ...parts);
const explicit = (n, ...parts) => tlv(0xa0 + n, ...parts);
const octets = (buf) => tlv(0x04, buf);
const bits = (buf) => tlv(0x03, Buffer.from([0]), buf);
const bool = (v) => tlv(0x01, Buffer.from([v ? 0xff : 0]));
const utf8 = (s) => tlv(0x0c, Buffer.from(s, "utf8"));
const int = (buf) => tlv(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf);

const oid = (dotted) => {
  const [a, b, ...rest] = dotted.split(".").map(Number);
  const out = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
};

// UTCTime for years before 2050, GeneralizedTime after, as RFC 5280 requires.
const time = (d) => {
  const iso = d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z";
  return d.getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(iso.slice(2)))
    : tlv(0x18, Buffer.from(iso));
};

const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));

const extension = (id, critical, value) =>
  seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));

const altName = (name) =>
  net.isIP(name)
    ? tlv(0x87, Buffer.from(name.split(".").map(Number)))
    : tlv(0x82, Buffer.from(name, "ascii"));

/**
 * @param {{ commonName: string, dns: string[], ips: string[], days: number }} opts
 * @returns {{ cert: string, key: string }} PEM-encoded certificate and PKCS#8 private key
 */
const createSelfSignedCert = ({ commonName, dns, ips, days }) => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const name = seq(set(seq(oid("2.5.4.3"), utf8(commonName))));
  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x01;
  const now = Date.now();
  const notBefore = new Date(now - 24 * 60 * 60 * 1000);
  const notAfter = new Date(notBefore.getTime() + days * 24 * 60 * 60 * 1000);
  const keyId = crypto.createHash("sha1").update(spki.subarray(-65)).digest();
  const extensions = seq(
    extension("2.5.29.19", true, seq()),
    extension("2.5.29.15", true, tlv(0x03, Buffer.from([0x07, 0x80]))),
    extension("2.5.29.37", false, seq(oid("1.3.6.1.5.5.7.3.1"))),
    extension("2.5.29.14", false, octets(keyId)),
    extension("2.5.29.17", false, seq(...dns.map(altName), ...ips.map(altName)))
  );
  const tbs = seq(
    explicit(0, int(Buffer.from([2]))),
    int(serial),
    ECDSA_SHA256,
    name,
    seq(time(notBefore), time(notAfter)),
    name,
    spki,
    explicit(3, extensions)
  );
  const signature = crypto.sign("sha256", tbs, privateKey);
  const der = seq(tbs, ECDSA_SHA256, bits(signature));
  const b64 = der.toString("base64").replace(/.{1,64}/g, "$&\n");
  return {
    cert: "-----BEGIN CERTIFICATE-----\n" + b64 + "-----END CERTIFICATE-----\n",
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
};

module.exports = { createSelfSignedCert };
