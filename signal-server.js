// npm install ws  (uma única vez, com internet; depois roda offline)
const { WebSocketServer } = require('ws');
const wss = new WebSocketServer({ port: 8080 });

const rooms = new Map(); // room -> Set<ws>

wss.on('connection', (ws) => {
  let currentRoom = null;

  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }

    if (msg.type === 'join') {
      currentRoom = msg.room;
      if (!rooms.has(currentRoom)) rooms.set(currentRoom, new Set());
      const set = rooms.get(currentRoom);
      const alreadyThere = set.size > 0;
      set.add(ws);

      // Avisa quem já estava
      for (const peer of set) {
        if (peer !== ws && peer.readyState === 1) {
          peer.send(JSON.stringify({ type: 'peer-joined' }));
        }
      }
      if (alreadyThere) {
        ws.send(JSON.stringify({ type: 'peer-joined' }));
      }
      console.log(`[join] sala=${currentRoom} peers=${set.size}`);
      return;
    }

    // Encaminha offer / answer / candidate / leave para os outros da sala
    if (currentRoom && rooms.has(currentRoom)) {
      const set = rooms.get(currentRoom);
      for (const peer of set) {
        if (peer !== ws && peer.readyState === 1) {
          peer.send(data.toString());
        }
      }
    }

    if (msg.type === 'leave') {
      cleanup();
    }
  });

  function cleanup() {
    if (!currentRoom) return;
    const set = rooms.get(currentRoom);
    if (!set) return;
    set.delete(ws);
    for (const peer of set) {
      if (peer.readyState === 1) peer.send(JSON.stringify({ type: 'peer-left' }));
    }
    if (set.size === 0) rooms.delete(currentRoom);
    console.log(`[leave] sala=${currentRoom} peers=${set.size}`);
  }

  ws.on('close', cleanup);
});

console.log('🔊 Signal server rodando em ws://0.0.0.0:8080');
