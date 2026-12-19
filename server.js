const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const PORT = process.env.PORT || 3000;
const MAX_PEERS_PER_ROOM = Number(process.env.MAX_PEERS_PER_ROOM || 4);
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const server = http.createServer(app);

// ---------- Security headers (no third-party scripts: all libraries are served from this origin) ----------
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: mediastream:",
  "connect-src 'self' ws: wss: https://storage.googleapis.com",
  "worker-src 'self' blob:",
  "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'"
].join('; ');
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(), payment=()',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains'
  });
  next();
});

// ---------- Simple in-memory rate limiter ----------
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const rec = hits.get(key) || { n: 0, t: now };
  if (now - rec.t > windowMs) { rec.n = 0; rec.t = now; }
  rec.n++; hits.set(key, rec);
  return rec.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (now - v.t > 120000) hits.delete(k); }, 60000).unref();

app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0, etag: false, lastModified: false, setHeaders: res => res.set('Cache-Control', 'no-store') }));
// Self-hosted browser libraries (no CDN dependency).
const nm = p => path.join(__dirname, 'node_modules', p);
app.use('/vendor/pdfjs', express.static(nm('pdfjs-dist/build')));
app.use('/vendor/mediapipe', express.static(nm('@mediapipe/tasks-vision')));
app.use('/vendor/jszip', express.static(nm('jszip/dist')));

app.get('/api/qr', async (req, res) => {
  if (limited('qr:' + req.ip, 30, 60000)) return res.status(429).send('Too many requests.');
  const text = String(req.query.text || '').trim();
  if (!text || text.length > 200) return res.status(400).send('A QR value between 1 and 200 characters is required.');
  try {
    const png = await QRCode.toBuffer(text, { type: 'png', width: 240, margin: 2, errorCorrectionLevel: 'M' });
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).send(png);
  } catch { res.status(500).send('QR generation failed.'); }
});
app.get('/health', (_req, res) => res.send('ok'));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// ---------- Signalling (never sees file contents, camera frames or voice) ----------
const io = new Server(server, {
  maxHttpBufferSize: 64 * 1024,
  // Same-origin only: refuse browser connections coming from other websites.
  allowRequest: (req, cb) => {
    const origin = req.headers.origin;
    if (!origin) return cb(null, true);
    try { cb(null, new URL(origin).host === req.headers.host); } catch { cb(null, false); }
  }
});
const rooms = new Map(); // room -> { owner, locked }
const cleanRoom = raw => String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20);

function leave(socket) {
  const room = socket.data.room; if (!room) return;
  socket.leave(room); socket.data.room = null;
  socket.to(room).emit('peer-left', { peerId: socket.id });
  const members = io.sockets.adapter.rooms.get(room);
  if (!members || !members.size) rooms.delete(room);
  else if (rooms.get(room)?.owner === socket.id) rooms.get(room).owner = [...members][0];
}

io.on('connection', socket => {
  const ip = socket.handshake.address;
  socket.on('join-room', rawCode => {
    if (limited('join:' + ip, 15, 60000)) return socket.emit('app-error', 'Too many attempts. Please wait a minute and try again.');
    const room = cleanRoom(rawCode);
    if (room.length < 4) return socket.emit('app-error', 'Room code must be at least 4 characters.');
    if (socket.data.room === room) return;
    const info = rooms.get(room);
    const members = [...(io.sockets.adapter.rooms.get(room) || [])];
    if (info?.locked) return socket.emit('app-error', 'This room is locked by its owner.');
    if (members.length >= MAX_PEERS_PER_ROOM) return socket.emit('app-error', 'This room is full.');
    leave(socket);
    socket.join(room); socket.data.room = room;
    if (!rooms.has(room)) rooms.set(room, { owner: socket.id, locked: false });
    socket.emit('room-joined', { room, peers: members, owner: rooms.get(room).owner === socket.id, locked: rooms.get(room).locked });
    socket.to(room).emit('peer-joined', { peerId: socket.id });
  });
  socket.on('lock-room', locked => {
    const info = rooms.get(socket.data.room);
    if (!info || info.owner !== socket.id) return;
    info.locked = !!locked;
    io.to(socket.data.room).emit('room-lock', { locked: info.locked });
  });
  for (const event of ['offer', 'answer', 'ice-candidate']) {
    socket.on(event, msg => {
      if (limited('sig:' + socket.id, 300, 60000)) return;
      if (!socket.data.room || !msg || typeof msg.to !== 'string' || !msg.payload) return;
      if (JSON.stringify(msg.payload).length > 20000) return;
      const target = io.sockets.sockets.get(msg.to);
      if (!target || target.data.room !== socket.data.room) return;
      target.emit(event, { from: socket.id, payload: msg.payload });
    });
  }
  socket.on('leave-room', () => leave(socket));
  socket.on('disconnect', () => leave(socket));
});

server.listen(PORT, () => console.log(`Gesture HCI listening on ${PORT}`));
