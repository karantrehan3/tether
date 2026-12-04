#!/usr/bin/env node
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const PORT = Number(process.env.PORT) || 8787;
const MAX_MESSAGES = 500;
const MAX_TEXT = 100000;
const page = fs.readFileSync(path.join(__dirname, 'index.html'));

const messages = [];
const clients = new Set();
let nextId = 1;

const broadcast = (msg) => {
  const data = 'data: ' + JSON.stringify(msg) + '\n\n';
  clients.forEach((res) => res.write(data));
};

const readBody = (req) => new Promise((resolve, reject) => {
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > MAX_TEXT * 2) { reject(new Error('too large')); req.destroy(); }
  });
  req.on('end', () => resolve(body));
  req.on('error', reject);
});

const handleSend = async (req, res) => {
  try {
    const { name, text } = JSON.parse(await readBody(req));
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) {
      res.writeHead(400).end('bad message');
      return;
    }
    const msg = { id: nextId++, name: String(name || 'anon').slice(0, 40), text, at: Date.now() };
    messages.push(msg);
    if (messages.length > MAX_MESSAGES) messages.shift();
    broadcast(msg);
    res.writeHead(204).end();
  } catch {
    res.writeHead(400).end('bad request');
  }
};

const handleEvents = (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  messages.forEach((m) => res.write('data: ' + JSON.stringify(m) + '\n\n'));
  clients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); clients.delete(res); });
};

http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
  } else if (req.method === 'GET' && req.url === '/events') {
    handleEvents(req, res);
  } else if (req.method === 'POST' && req.url === '/send') {
    handleSend(req, res);
  } else {
    res.writeHead(404).end();
  }
}).listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log('LAN chat running. Open on any device on this Wi-Fi:');
  ips.forEach((ip) => console.log('  http://' + ip + ':' + PORT));
});
