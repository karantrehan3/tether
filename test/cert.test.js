const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const tls = require("node:tls");
const { createSelfSignedCert } = require("../cert");

const made = createSelfSignedCert({
  commonName: "Tether test",
  dns: ["localhost"],
  ips: ["127.0.0.1", "192.168.1.3"],
  days: 825,
});

test("produces a certificate Node can parse, valid for the requested names", () => {
  const cert = new crypto.X509Certificate(made.cert);
  assert.match(cert.subjectAltName, /DNS:localhost/);
  assert.match(cert.subjectAltName, /IP Address:127\.0\.0\.1/);
  assert.match(cert.subjectAltName, /IP Address:192\.168\.1\.3/);
  assert.ok(cert.checkHost("localhost"));
  assert.ok(cert.checkIP("192.168.1.3"));
});

test("the key matches the certificate and works for TLS", () => {
  const cert = new crypto.X509Certificate(made.cert);
  assert.ok(cert.checkPrivateKey(crypto.createPrivateKey(made.key)));
  assert.doesNotThrow(() => tls.createSecureContext({ cert: made.cert, key: made.key }));
});

test("is valid for the requested number of days", () => {
  const cert = new crypto.X509Certificate(made.cert);
  const days = (new Date(cert.validTo) - new Date(cert.validFrom)) / 86_400_000;
  assert.ok(Math.abs(days - 825) <= 1, "validity was " + days + " days");
});
