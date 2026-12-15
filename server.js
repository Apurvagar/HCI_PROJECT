const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  maxHttpBufferSize: 2e6
});
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));

// Generate QR codes on the server so the browser does not depend on a third-party CDN.
app.get('/api/qr', async (req, res) => {
  const text = String(req.query.text || '').trim();
  if (!text || text.length > 200) {
    return res.status(400).send('A QR value between 1 and 200 characters is required.');
  }
  try {
    const png = await QRCode.toBuffer(text, {
      type: 'png', width: 240, margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0b1220', light: '#ffffff' }
    });
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'no-store');
    return res.status(200).send(png);
  } catch (error) {
    console.error('QR generation failed:', error);
    return res.status(500).send('QR generation failed.');
  }
});
app.get('/health', (_req, res) => res.status(200).send('ok'));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

function cleanRoom(raw) {
  return String(raw || '').trim().toUpperCase()
    .replace(/[^A-Z0-9-]/g, '').slice(0, 20);
}

io.on('connection', socket => {
  socket.on('join-room', rawCode => {
    const room = cleanRoom(rawCode);
    if (!room) return socket.emit('app-error', 'Please enter a room code.');
    if (socket.data.room === room) return;
    if (socket.data.room) {
      const oldRoom = socket.data.room;
      socket.leave(oldRoom);
      socket.to(oldRoom).emit('peer-left', { peerId: socket.id });
    }
    const existing = [...(io.sockets.adapter.rooms.get(room) || [])]
      .filter(id => id !== socket.id);
    socket.join(room);
    socket.data.room = room;
    socket.emit('room-joined', { room, peers: existing });
    socket.to(room).emit('peer-joined', { peerId: socket.id });
  });

  for (const event of ['offer', 'answer', 'ice-candidate']) {
    socket.on(event, message => {
      if (!socket.data.room || !message || !message.to || !message.payload) return;
      const target = io.sockets.sockets.get(message.to);
      if (!target || target.data.room !== socket.data.room) return;
      io.to(message.to).emit(event, { from: socket.id, payload: message.payload });
    });
  }

  socket.on('leave-room', () => {
    const room = socket.data.room;
    if (!room) return;
    socket.leave(room);
    socket.data.room = null;
    socket.to(room).emit('peer-left', { peerId: socket.id });
  });

  socket.on('disconnect', () => {
    if (socket.data.room) socket.to(socket.data.room).emit('peer-left', { peerId: socket.id });
  });
});

server.listen(PORT, () => console.log(`Gesture HCI server listening on ${PORT}`));
