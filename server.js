// npm install ws
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');

const PORT = 8080;

// ---------- Estado das salas ----------
// roomCode -> { code, createdAt, clients: Set<ws> }
const rooms = new Map();

// Gera código de 4 dígitos único
function genCode() {
  let code;
  do { code = String(Math.floor(1000 + Math.random() * 9000)); }
  while (rooms.has(code));
  return code;
}

// ---------- HTTP: serve estáticos + API ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png':  'image/png',
  '.svg':  'image/svg+xml',
};

const server = http.createServer((req, res) => {
  // CORS (para app servido de outra origem, ex: localhost:3000)
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const url = new URL(req.url, `http://${req.headers.host}`);

  // --- API ---
  if (url.pathname === '/api/ping') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ts: Date.now() }));
    return;
  }

  if (url.pathname === '/api/room' && req.method === 'POST') {
    const code = genCode();
    rooms.set(code, { code, createdAt: Date.now(), clients: new Set() });
    console.log(`[room] criada ${code}`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code }));
    return;
  }

  if (url.pathname.startsWith('/api/room/') && req.method === 'DELETE') {
    const code = url.pathname.split('/').pop();
    rooms.delete(code);
    console.log(`[room] removida ${code}`);
    res.writeHead(200); res.end('ok');
    return;
  }

  if (url.pathname === '/api/discover' && req.method === 'GET') {
    const list = [...rooms.values()].map(r => ({
      code: r.code,
      createdAt: r.createdAt,
      clients: r.clients.size
    }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ rooms: list }));
    return;
  }

  // --- Estáticos ---
  let filePath = url.pathname === '/' ? '/index.html' : url.pathname;
  filePath = path.join(__dirname, filePath);
  if (!filePath.startsWith(__dirname)) { res.writeHead(403); res.end(); return; }

  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

// ---------- WebSocket (signaling) ----------
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  let currentRoom = null;

  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }

    if (msg.type === 'join') {
      currentRoom = msg.room;
      if (!rooms.has(currentRoom)) {
        // aceita mesmo se cliente chegou antes de host? cria sala "vazia" para tolerância
        rooms.set(currentRoom, { code: currentRoom, createdAt: Date.now(), clients: new Set() });
      }
      const room = rooms.get(currentRoom);
      const hadOthers = room.clients.size > 0;
      room.clients.add(ws);

      // Avisa todos (menos quem entrou) que houve novo par
      for (const peer of room.clients) {
        if (peer !== ws && peer.readyState === 1) {
          peer.send(JSON.stringify({ type: 'peer-joined' }));
        }
      }
      if (hadOthers) ws.send(JSON.stringify({ type: 'peer-joined' }));
      console.log(`[ws] join sala=${currentRoom} peers=${room.clients.size}`);
      return;
    }

    // Relay offer/answer/candidate/leave
    if (currentRoom && rooms.has(currentRoom)) {
      const room = rooms.get(currentRoom);
      for (const peer of room.clients) {
        if (peer !== ws && peer.readyState === 1) {
          peer.send(data.toString());
        }
      }
    }

    if (msg.type === 'leave') cleanup();
  });

  function cleanup() {
    if (!currentRoom || !rooms.has(currentRoom)) return;
    const room = rooms.get(currentRoom);
    room.clients.delete(ws);
    for (const peer of room.clients) {
      if (peer.readyState === 1) peer.send(JSON.stringify({ type: 'peer-left' }));
    }
    // Remove sala vazia após 30s
    if (room.clients.size === 0) {
      setTimeout(() => {
        if (rooms.has(currentRoom) && rooms.get(currentRoom).clients.size === 0) {
          rooms.delete(currentRoom);
          console.log(`[room] expirada ${currentRoom}`);
        }
      }, 30000);
    }
    console.log(`[ws] leave sala=${currentRoom} peers=${room.clients.size}`);
  }

  ws.on('close', cleanup);
  ws.on('error', cleanup);
});

// ---------- Boot ----------
server.listen(PORT, '0.0.0.0', () => {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) ips.push(net.address);
    }
  }
  console.log('\n🎧 Intercom Offline');
  console.log(`   Local:   http://localhost:${PORT}`);
  ips.forEach(ip => console.log(`   Rede:    http://${ip}:${PORT}`));
  console.log('\n   No celular client, abra a URL "Rede" acima e clique em "Conectar".');
  console.log('   No celular host, abra a mesma URL e clique em "Iniciar".\n');
});
