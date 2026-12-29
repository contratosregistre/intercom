// ============================================================
// Intercom Offline - WebRTC P2P via rede local
// Signaling: WebSocket local rodando no celular host?
// Alternativa 100% offline sem servidor: signaling por QR/manual
// Aqui usamos uma estratégia mista: SDP trocado via cópia/QR
// OU um micro-servidor WebSocket embutido (Node) no celular host.
// ============================================================

const $ = id => document.getElementById(id);
const log = (m) => {
  const el = $('log');
  if (el) { el.textContent += `[${new Date().toLocaleTimeString()}] ${m}\n`; el.scrollTop = el.scrollHeight; }
  console.log(m);
};

// ---------- Estado ----------
let pc = null;
let localStream = null;
let ws = null;
let roomCode = null;
let isHost = false;
let isTalking = false;

// ============================================================
// CONFIG: endpoint de signaling
// Em produção offline, rode o "signal-server.js" (Node) no
// celular host (Termux) ou use um Raspberry Pi na rede local.
// Aqui deixamos configurável.
// ============================================================
const SIGNALING_URL = () => {
  // Se host: aponta para si mesmo (servidor local na porta 8080)
  // Se client: aponta para o IP do hotspot do host
  const saved = localStorage.getItem('sigUrl');
  if (saved) return saved;
  return null;
};

function askSignaling() {
  let url = SIGNALING_URL();
  if (!url) {
    url = prompt(
      'URL do servidor de sinalização na rede local\n' +
      '(ex: ws://192.168.43.1:8080).\n' +
      'No celular host, rode: node signal-server.js'
    );
    if (url) localStorage.setItem('sigUrl', url);
  }
  return url;
}

// ---------- Service Worker ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then(() => log('SW registrado')).catch(() => {});
  });
}

// ---------- Geração de código de sala ----------
function genCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

// ---------- Áudio: captura e mudo (PTT) ----------
async function initAudio() {
  if (localStream) return localStream;
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        // PTT: começamos com track desabilitada (muted)
      },
      video: false
    });
    // Começa mutado (PTT)
    localStream.getAudioTracks().forEach(t => { t.enabled = false; });
    log('Áudio capturado (mutado, PTT)');
    return localStream;
  } catch (err) {
    log('Erro ao capturar áudio: ' + err.message);
    throw err;
  }
}

// ---------- WebRTC ----------
function createPeerConnection() {
  pc = new RTCPeerConnection({
    iceServers: [] // sem STUN/TURN — rede local pura
  });

  pc.onicecandidate = (e) => {
    if (e.candidate) sendSignal({ type: 'candidate', candidate: e.candidate });
  };

  pc.ontrack = (e) => {
    log('Faixa remota recebida');
    $('remoteAudio').srcObject = e.streams[0];
    $('peerStatus').textContent = 'conectado ✅';
    $('btnPTT').disabled = false;
    setStatus('conectado', 'ok');
  };

  pc.onconnectionstatechange = () => {
    log('Estado PC: ' + pc.connectionState);
    if (pc.connectionState === 'connected') {
      $('peerStatus').textContent = 'conectado ✅';
      setStatus('conectado', 'ok');
    }
    if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) {
      setStatus('desconectado', 'err');
    }
  };

  return pc;
}

// ---------- Signaling via WebSocket ----------
function connectSignaling(url, room) {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(url);

    ws.onopen = () => {
      log('WS conectado');
      ws.send(JSON.stringify({ type: 'join', room }));
      resolve();
    };

    ws.onerror = (e) => {
      log('WS erro');
      reject(new Error('WS error'));
    };

    ws.onmessage = async (e) => {
      const msg = JSON.parse(e.data);
      log('← ' + msg.type);

      if (msg.type === 'peer-joined') {
        // Host inicia oferta
        if (isHost) {
          await startOffer();
        }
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
        try { await pc.addIceCandidate(msg.candidate); } catch (err) { log('ICE err: ' + err.message); }
      }

      if (msg.type === 'peer-left') {
        setStatus('par saiu', 'warn');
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
  log('Oferta enviada');
}

// ---------- UI ----------
function setStatus(text, cls = '') {
  const el = $('status');
  el.textContent = text;
  el.className = 'badge ' + cls;
}

function showCall() {
  $('setup').classList.add('hidden');
  $('call').classList.remove('hidden');
  $('roomCode').textContent = roomCode;
}

// ---------- Host ----------
$('btnHost').onclick = async () => {
  const url = askSignaling();
  if (!url) return;

  isHost = true;
  roomCode = genCode();
  showCall();

  try {
    await initAudio();
    createPeerConnection();
    await connectSignaling(url, roomCode);
    $('peerStatus').textContent = `aguardando par na sala ${roomCode}…`;
    setStatus('aguardando', 'warn');
    log(`Sala criada: ${roomCode}`);
  } catch (err) {
    log('Erro: ' + err.message);
    setStatus('erro', 'err');
  }
};

// ---------- Join ----------
$('btnJoin').onclick = async () => {
  const code = $('roomInput').value.trim();
  if (!/^\d{3,6}$/.test(code)) {
    alert('Digite um código válido (3-6 dígitos)');
    return;
  }
  const url = askSignaling();
  if (!url) return;

  isHost = false;
  roomCode = code;
  showCall();

  try {
    await initAudio();
    createPeerConnection();
    await connectSignaling(url, roomCode);
    $('peerStatus').textContent = 'aguardando host…';
    setStatus('aguardando', 'warn');
    log(`Entrou na sala: ${roomCode}`);
  } catch (err) {
    log('Erro: ' + err.message);
    setStatus('erro', 'err');
  }
};

// ---------- PTT (Push-to-Talk) ----------
function startTalking() {
  if (!localStream) return;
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

// ---------- Controles ----------
$('btnMute').onclick = () => {
  if (!localStream) return;
  const t = localStream.getAudioTracks()[0];
  t.enabled = !t.enabled;
  $('btnMute').textContent = t.enabled ? '🔊 Som ligado' : '🔇 Mutado';
};

$('btnHangup').onclick = () => {
  stopTalking();
  if (pc) pc.close();
  if (ws) { ws.send(JSON.stringify({ type: 'leave', room: roomCode })); ws.close(); }
  if (localStream) localStream.getTracks().forEach(t => t.stop());
  location.reload();
};

// ---------- Bloqueia zoom / seleção (mobile UX) ----------
document.addEventListener('gesturestart', e => e.preventDefault());
