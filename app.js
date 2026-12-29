// ============================================================
// Intercom Offline — descoberta automática
// Fluxo:
//   Host:  clica "Iniciar"  -> POST /api/room  -> cria sala
//   Join:  clica "Conectar" -> GET /api/discover -> acha sala -> conecta WS
// ============================================================

const $ = id => document.getElementById(id);
const log = (m) => {
  const el = $('log');
  if (el) { el.textContent += `[${new Date().toLocaleTimeString()}] ${m}\n`; el.scrollTop = el.scrollHeight; }
  console.log(m);
};

// Estado
let pc = null;
let localStream = null;
let ws = null;
let roomCode = null;
let isHost = false;
let isTalking = false;
let signalingBase = null;   // ex: http://192.168.43.1:8080

// ---------- Descobre o IP do servidor de sinalização ----------
// Estratégia:
//  1. Se servir o app pelo próprio servidor, signalingBase = location.origin
//  2. Se não, tenta o gateway da rede (hotspot Android costuma ser .1)
async function detectSignalingBase() {
  // 1) mesmo origin (quando o app é servido pelo server.js)
  try {
    const r = await fetch('/api/ping', { cache: 'no-store' });
    if (r.ok) {
      signalingBase = location.origin;
      log('Servidor de sinalização: ' + signalingBase);
      return signalingBase;
    }
  } catch {}

  // 2) gateway da rede local (hostspot: xxx.xxx.xxx.1)
  const candidates = [];
  // pega IP local via WebRTC trick
  const localIP = await getLocalIP();
  if (localIP) {
    const parts = localIP.split('.');
    candidates.push(`${parts[0]}.${parts[1]}.${parts[2]}.1`);
  }
  candidates.push('192.168.43.1', '192.168.1.1', '192.168.0.1', '10.0.0.1');

  for (const host of [...new Set(candidates)]) {
    const url = `http://${host}:8080`;
    try {
      const r = await fetch(url + '/api/ping', { cache: 'no-store', mode: 'cors' });
      if (r.ok) {
        signalingBase = url;
        log('Servidor de sinalização: ' + signalingBase);
        return signalingBase;
      }
    } catch {}
  }

  log('❌ Servidor de sinalização não encontrado na rede');
  return null;
}

// Obtém IP local do celular via WebRTC (não precisa de internet)
function getLocalIP() {
  return new Promise((resolve) => {
    const pc2 = new RTCPeerConnection({ iceServers: [] });
    pc2.createDataChannel('x');
    pc2.onicecandidate = (e) => {
      if (!e.candidate) { pc2.close(); return resolve(null); }
      const ip = e.candidate.candidate.match(/(\d+\.\d+\.\d+\.\d+)/);
      if (ip && !ip[1].startsWith('0.')) {
        pc2.close();
        resolve(ip[1]);
      }
    };
    pc2.createOffer().then(o => pc2.setLocalDescription(o));
    setTimeout(() => { try { pc2.close(); } catch {}; resolve(null); }, 1500);
  });
}

// ---------- Service Worker ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// ---------- Áudio ----------
async function initAudio() {
  if (localStream) return localStream;
  localStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false
  });
  localStream.getAudioTracks().forEach(t => { t.enabled = false; }); // começa mutado (PTT)
  log('🎤 Áudio pronto (mutado, PTT)');
  return localStream;
}

// ---------- WebRTC ----------
function createPeerConnection() {
  pc = new RTCPeerConnection({ iceServers: [] });

  pc.onicecandidate = (e) => {
    if (e.candidate) sendSignal({ type: 'candidate', candidate: e.candidate });
  };

  pc.ontrack = (e) => {
    log('🔊 Faixa remota recebida');
    $('remoteAudio').srcObject = e.streams[0];
    $('peerStatus').textContent = 'conectado ✅';
    $('btnPTT').disabled = false;
    $('btnPTT').querySelector('.ptt-label').textContent = 'SEGURE PARA FALAR';
    setStatus('conectado', 'ok');
  };

  pc.onconnectionstatechange = () => {
    log('PC: ' + pc.connectionState);
    if (pc.connectionState === 'connected') {
      setStatus('conectado', 'ok');
      $('peerStatus').textContent = 'conectado ✅';
    }
    if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) {
      setStatus('desconectado', 'err');
    }
  };

  return pc;
}

// ---------- Signaling WS ----------
function connectSignaling(room) {
  return new Promise((resolve, reject) => {
    const wsUrl = signalingBase.replace(/^http/, 'ws') + '/ws';
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'join', room }));
      log('WS conectado');
      resolve();
    };

    ws.onerror = () => reject(new Error('WS error'));

    ws.onmessage = async (e) => {
      const msg = JSON.parse(e.data);
      log('← ' + msg.type);

      if (msg.type === 'peer-joined' && isHost) {
        await startOffer();
      }
      if (msg.type === 'offer') {
        await pc.setRemoteDescription(msg.sdp);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendSignal({ type: 'answer', sdp: answer });
      }
      if (msg.type === 'answer') {
        await pc.setRemoteDescription(msg.sdp);
      }
      if (msg.type === 'candidate') {
        try { await pc.addIceCandidate(msg.candidate); } catch {}
      }
      if (msg.type === 'peer-left') {
        setStatus('par saiu', 'warn');
        $('peerStatus').textContent = 'par saiu';
        $('btnPTT').disabled = true;
        $('btnPTT').querySelector('.ptt-label').textContent = 'AGUARDANDO…';
      }
    };
  });
}

function sendSignal(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ ...msg, room: roomCode }));
  }
}

async function startOffer() {
  const stream = await initAudio();
  stream.getTracks().forEach(t => pc.addTrack(t, stream));
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  sendSignal({ type: 'offer', sdp: offer });
  log('→ oferta enviada');
}

// ---------- UI ----------
function setStatus(text, cls = '') {
  const el = $('status');
  el.textContent = text;
  el.className = 'badge ' + cls;
}

function showCall(code) {
  $('setup').classList.add('hidden');
  $('call').classList.remove('hidden');
  $('roomCode').textContent = code;
}

// ============================================================
// HOST — clica em "Iniciar"
// ============================================================
$('btnHost').onclick = async () => {
  setStatus('iniciando…', 'warn');
  $('btnHost').disabled = true;

  const base = await detectSignalingBase();
  if (!base) {
    alert('Servidor de sinalização não encontrado.\n\nNo celular host, rode o server.js (veja instruções).');
    setStatus('erro', 'err');
    $('btnHost').disabled = false;
    return;
  }

  isHost = true;

  try {
    await initAudio();

    // Cria sala no servidor
    const res = await fetch(base + '/api/room', { method: 'POST' });
    const data = await res.json();
    roomCode = data.code;
    log('📡 Sala criada: ' + roomCode);

    showCall(roomCode);
    $('peerStatus').textContent = 'aguardando alguém conectar…';
    $('btnPTT').querySelector('.ptt-label').textContent = 'AGUARDANDO…';

    createPeerConnection();
    await connectSignaling(roomCode);
    setStatus('aguardando', 'warn');

  } catch (err) {
    log('Erro: ' + err.message);
    setStatus('erro', 'err');
    $('btnHost').disabled = false;
  }
};

// ============================================================
// JOIN — clica em "Conectar" (descobre sala sozinho)
// ============================================================
$('btnJoin').onclick = async () => {
  setStatus('buscando…', 'warn');
  $('btnJoin').disabled = true;

  const base = await detectSignalingBase();
  if (!base) {
    alert('Servidor de sinalização não encontrado.\n\nConecte-se ao Wi-Fi/hotspot do celular host.');
    setStatus('erro', 'err');
    $('btnJoin').disabled = false;
    return;
  }

  isHost = false;

  try {
    await initAudio();

    // Descobre sala ativa
    const disc = await fetch(base + '/api/discover', { cache: 'no-store' });
    const info = await disc.json();

    if (!info.rooms || info.rooms.length === 0) {
      alert('Nenhuma sala ativa encontrada na rede.\n\nO outro celular precisa clicar em "Iniciar" primeiro.');
      setStatus('sem sala', 'warn');
      $('btnJoin').disabled = false;
      return;
    }

    roomCode = info.rooms[0].code;
    log('🔎 Sala encontrada: ' + roomCode);

    showCall(roomCode);
    $('peerStatus').textContent = 'conectando…';
    $('btnPTT').querySelector('.ptt-label').textContent = 'AGUARDANDO…';

    createPeerConnection();
    await connectSignaling(roomCode);
    setStatus('conectando…', 'warn');

  } catch (err) {
    log('Erro: ' + err.message);
    setStatus('erro', 'err');
    $('btnJoin').disabled = false;
  }
};

// ============================================================
// PTT
// ============================================================
function startTalking() {
  if (!localStream || $('btnPTT').disabled) return;
  isTalking = true;
  localStream.getAudioTracks().forEach(t => { t.enabled = true; });
  $('btnPTT').classList.add('talking');
  $('btnPTT').querySelector('.ptt-label').textContent = 'FALANDO…';
}

function stopTalking() {
  if (!localStream) return;
  isTalking = false;
  localStream.getAudioTracks().forEach(t => { t.enabled = false; });
  $('btnPTT').classList.remove('talking');
  $('btnPTT').querySelector('.ptt-label').textContent = 'SEGURE PARA FALAR';
}

const ptt = $('btnPTT');
ptt.addEventListener('pointerdown', (e) => { e.preventDefault(); startTalking(); });
ptt.addEventListener('pointerup', (e) => { e.preventDefault(); stopTalking(); });
ptt.addEventListener('pointercancel', stopTalking);
ptt.addEventListener('pointerleave', stopTalking);

// ============================================================
// Controles
// ============================================================
$('btnMute').onclick = () => {
  if (!localStream) return;
  const t = localStream.getAudioTracks()[0];
  t.enabled = !t.enabled;
  $('btnMute').textContent = t.enabled ? '🔊 Som ligado' : '🔇 Mutado';
};

$('btnHangup').onclick = () => {
  stopTalking();
  if (pc) pc.close();
  if (ws) { try { ws.send(JSON.stringify({ type: 'leave', room: roomCode })); } catch {} ws.close(); }
  if (localStream) localStream.getTracks().forEach(t => t.stop());
  fetch(signalingBase + '/api/room/' + roomCode, { method: 'DELETE' }).catch(() => {});
  location.reload();
};

document.addEventListener('gesturestart', e => e.preventDefault());
