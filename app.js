// ============================================================
// Intercom P2P — iPhone + Vercel + GitHub Pages
// Busca automática + fallback por código manual
// ============================================================

const $ = id => document.getElementById(id);
const log = (m) => {
  const el = $('log');
  if (el) { el.textContent += `[${new Date().toLocaleTimeString()}] ${m}\n`; el.scrollTop = el.scrollHeight; }
  console.log(m);
};

// Prefixo único do app
const PREFIX = 'icm-2026-';

// Brokers públicos gratuitos (CORS aberto, sem chave)
const BROKERS = [
  'https://ntfy.sh/intercom-ip-br-2026',
  'https://ntfy.sh/intercom-ip-br-2026b'
];

// Estado
let peer = null;
let conn = null;
let localStream = null;
let currentRoom = null;
let isHost = false;
let isTalking = false;
let publishTimer = null;
let searchTimer = null;
let searchAbort = null;

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

function unlockAudioIOS() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
  } catch {}
}

async function initAudio() {
  if (localStream) return localStream;
  if (!navigator.mediaDevices?.getUserMedia) {
    alert('Navegador sem suporte a microfone. Use Safari iOS ou Chrome Android.');
    throw new Error('sem getUserMedia');
  }
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false
    });
    localStream.getAudioTracks().forEach(t => { t.enabled = false; });
    log('🎤 Microfone ok');
    return localStream;
  } catch (err) {
    alert('Permita o microfone nas configurações do navegador.');
    throw err;
  }
}

function genCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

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

function onConnected() {
  setStatus('conectado', 'ok');
  $('peerStatus').textContent = 'conectado ✅';
  $('btnPTT').disabled = false;
  $('btnPTT').querySelector('.ptt-label').textContent = 'SEGURE PARA FALAR';
  const remote = $('remoteAudio');
  remote.setAttribute('playsinline', '');
  remote.play().catch(() => log('Toque na tela para liberar áudio'));
}

// ============================================================
// PUBLICAR SALA (host) — envia para TODOS os brokers
// ============================================================
async function publishRoom(roomCode) {
  const body = JSON.stringify({ room: roomCode, ts: Date.now(), host: PREFIX + roomCode });
  for (const url of BROKERS) {
    try {
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body
      });
    } catch (e) { /* ignora */ }
  }
  // Salva local também
  try { localStorage.setItem('icm_room', body); } catch {}
  log('📡 Sala anunciada: ' + roomCode);
}

// ============================================================
// BUSCAR SALA — polling REST (não usa stream que o iOS bloqueia)
// ============================================================
async function findRoomOnce() {
  // 1) Tenta localStorage primeiro (mesma origem)
  try {
    const raw = localStorage.getItem('icm_room');
    if (raw) {
      const data = JSON.parse(raw);
      if (data.room && (Date.now() - data.ts) < 120000) {
        return data.room;
      }
    }
  } catch {}

  // 2) Consulta brokers via polling REST (não stream!)
  for (const url of BROKERS) {
    try {
      const topic = url.replace('https://ntfy.sh/', '');
      const res = await fetch(`https://ntfy.sh/${topic}/json?poll=1&since=1m`, {
        cache: 'no-store'
      });
      if (!res.ok) continue;
      const text = await res.text();
      const lines = text.split('\n').filter(Boolean);
      // Pega a mensagem mais recente válida
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const evt = JSON.parse(lines[i]);
          if (evt.event === 'message' && evt.message) {
            const data = JSON.parse(evt.message);
            if (data.room && (Date.now() - data.ts) < 120000) {
              return data.room;
            }
          }
        } catch {}
      }
    } catch (e) { /* tenta próximo broker */ }
  }
  return null;
}

// ============================================================
// HOST
// ============================================================
async function startAsHost() {
  unlockAudioIOS();
  setStatus('iniciando…', 'warn');
  $('btnHost').disabled = true;
  isHost = true;

  try {
    await initAudio();
    currentRoom = genCode();
    showCall(currentRoom);
    $('peerStatus').textContent = 'aguardando alguém conectar…';

    const peerId = PREFIX + currentRoom;
    peer = new Peer(peerId, {
      config: {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' }
        ]
      }
    });

    peer.on('open', () => {
      log('📡 Sala aberta: ' + currentRoom);
      setStatus('aguardando', 'warn');
      publishRoom(currentRoom);
      publishTimer = setInterval(() => publishRoom(currentRoom), 15000);
    });

    peer.on('call', async (incomingCall) => {
      log('🔔 Par conectando...');
      incomingCall.answer(localStream);
      conn = incomingCall;

      incomingCall.on('stream', (remoteStream) => {
        log('🔊 Áudio recebido');
        const remote = $('remoteAudio');
        remote.srcObject = remoteStream;
        remote.setAttribute('playsinline', '');
        remote.play().catch(() => {});
        onConnected();
      });

      incomingCall.on('close', () => {
        setStatus('par saiu', 'warn');
        $('peerStatus').textContent = 'par saiu';
        $('btnPTT').disabled = true;
      });
    });

    peer.on('error', (err) => {
      log('Erro Peer: ' + err.type);
      if (err.type === 'unavailable-id') {
        peer.destroy();
        $('btnHost').disabled = false;
        startAsHost();
      }
    });

  } catch (err) {
    log('Erro host: ' + err.message);
    setStatus('erro', 'err');
    $('btnHost').disabled = false;
  }
}

// ============================================================
// JOIN
// ============================================================
async function startAsJoin() {
  unlockAudioIOS();
  setStatus('buscando…', 'warn');
  $('btnJoin').disabled = true;
  isHost = false;

  try {
    await initAudio();
  } catch {
    $('btnJoin').disabled = false;
    return;
  }

  let attempts = 0;
  const MAX_ATTEMPTS = 20; // 40 segundos

  const tryOnce = async () => {
    attempts++;
    $('searchInfo').textContent = `Procurando... tentativa ${attempts}`;
    const room = await findRoomOnce();
    if (room) {
      clearInterval(searchTimer);
      log('✅ Sala encontrada: ' + room);
      connectToRoom(room);
      return true;
    }
    return false;
  };

  // Tenta imediatamente
  if (await tryOnce()) return;

  // Continua procurando a cada 2s
  searchTimer = setInterval(async () => {
    if (attempts >= MAX_ATTEMPTS) {
      clearInterval(searchTimer);
      $('searchInfo').textContent = 'Não encontrei. Digite o código manualmente abaixo.';
      setStatus('sem sala', 'warn');
      $('btnJoin').disabled = false;
      return;
    }
    await tryOnce();
  }, 2000);
}

function connectToRoom(room) {
  currentRoom = room;
  showCall(room);
  $('peerStatus').textContent = 'conectando…';

  const myId = PREFIX + 'c-' + Math.random().toString(36).slice(2, 8);
  peer = new Peer(myId, {
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    }
  });

  peer.on('open', () => {
    log('📞 Ligando para sala ' + room);
    const call = peer.call(PREFIX + room, localStream);
    conn = call;

    call.on('stream', (remoteStream) => {
      log('🔊 Áudio recebido');
      const remote = $('remoteAudio');
      remote.srcObject = remoteStream;
      remote.setAttribute('playsinline', '');
      remote.play().catch(() => {});
      onConnected();
    });

    call.on('close', () => {
      setStatus('par saiu', 'warn');
      $('peerStatus').textContent = 'par saiu';
    });
  });

  peer.on('error', (err) => {
    log('Erro Peer: ' + err.type);
    if (err.type === 'peer-unavailable') {
      alert('A sala ' + room + ' não respondeu. O outro celular ainda está com o app aberto?');
      setStatus('sem resposta', 'err');
    }
  });
}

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
// Botões
// ============================================================
$('btnHost').onclick = async () => {
  unlockAudioIOS();
  await startAsHost();
};

$('btnJoin').onclick = async () => {
  unlockAudioIOS();
  await startAsJoin();
};

$('btnManual').onclick = async () => {
  unlockAudioIOS();
  const code = $('manualCode').value.trim();
  if (!/^\d{3,6}$/.test(code)) {
    alert('Digite o código de 4 dígitos mostrado no outro celular.');
    return;
  }
  try {
    await initAudio();
    connectToRoom(code);
  } catch {}
};

$('btnMute').onclick = () => {
  if (!localStream) return;
  const t = localStream.getAudioTracks()[0];
  t.enabled = !t.enabled;
  $('btnMute').textContent = t.enabled ? '🔊 Som ligado' : '🔇 Mutado';
};

$('btnHangup').onclick = () => {
  stopTalking();
  if (publishTimer) clearInterval(publishTimer);
  if (searchTimer) clearInterval(searchTimer);
  if (conn) { try { conn.close(); } catch {} }
  if (peer) { try { peer.destroy(); } catch {} }
  if (localStream) localStream.getTracks().forEach(t => t.stop());
  location.reload();
};

document.addEventListener('gesturestart', e => e.preventDefault());
