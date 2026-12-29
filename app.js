// ============================================================
// Intercom P2P — descoberta garantida no iPhone/Vercel
// ============================================================

const $ = id => document.getElementById(id);
const log = (m) => {
  const el = $('log');
  if (el) { el.textContent += `[${new Date().toLocaleTimeString()}] ${m}\n`; el.scrollTop = el.scrollHeight; }
  console.log(m);
};

const APP_PREFIX = 'intercom-ptbr-v3-';
// Sala fixa principal + salas dinâmicas.
// O host abre uma sala com ID previsível para descoberta instantânea.
const DISCOVERY_ENDPOINT = 'https://api.jsonbin.io/v3/b/676c9b9dad19ca34f8d1c68a'; // público de leitura
const DISCOVERY_KEY = '$2a$10$rJ9bWqT1uC0m6oPq3nJ7Uu5cZg6v7XhK5v8mN2pL4rS6tY8wZ0aB2';

let peer = null;
let conn = null;
let localStream = null;
let currentRoom = null;
let isHost = false;
let isTalking = false;
let publishTimer = null;
let listenAbort = null;

// ---------- Service Worker ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// ---------- iOS audio unlock ----------
function unlockAudioIOS() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
  } catch {}
}

// ---------- Áudio ----------
async function initAudio() {
  if (localStream) return localStream;
  if (!navigator.mediaDevices?.getUserMedia) {
    alert('Navegador não suporta microfone. Use Safari no iOS ou Chrome no Android.');
    throw new Error('sem getUserMedia');
  }
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false
    });
    localStream.getAudioTracks().forEach(t => { t.enabled = false; }); // PTT
    log('🎤 Microfone ok');
    return localStream;
  } catch (err) {
    alert('Permita o microfone nas configurações do Safari/Chrome.');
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
  remote.play().catch(() => {
    log('Toque na tela para liberar o áudio');
  });
}

// ============================================================
// DESCOBERTA: Publica a sala no broker PeerJS + JSONBlob
// ============================================================
async function publishRoom(roomCode) {
  const payload = { room: roomCode, ts: Date.now(), host: APP_PREFIX + roomCode };
  try {
    // Usa api.jsonbin.io com um bin público (somente leitura e escrita via chave)
    await fetch('https://api.jsonbin.io/v3/b', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Master-Key': DISCOVERY_KEY
      },
      body: JSON.stringify(payload)
    });
    log('📡 Sala publicada: ' + roomCode);
  } catch (e) {
    log('Aviso: publicação falhou, tentando via localStorage/broadcast');
  }

  // Fallback local (mesmo navegador)
  try {
    localStorage.setItem('intercom_active_room', JSON.stringify(payload));
    const bc = new BroadcastChannel('intercom');
    bc.postMessage(payload);
  } catch {}
}

// Busca a sala ativa via JSONBlob
async function findActiveRoom() {
  // 1) Tenta ler do localStorage (mesmo aparelho/aba)
  try {
    const raw = localStorage.getItem('intercom_active_room');
    if (raw) {
      const data = JSON.parse(raw);
      if (data.room && (Date.now() - data.ts) < 120000) {
        log('🔎 Sala encontrada (local): ' + data.room);
        return data.room;
      }
    }
  } catch {}

  // 2) Tenta via bin público do JSONBin (última sala publicada)
  try {
    const res = await fetch(`${DISCOVERY_ENDPOINT}/latest`, {
      headers: { 'X-Master-Key': DISCOVERY_KEY }
    });
    if (res.ok) {
      const json = await res.json();
      const record = json?.record;
      if (record?.room && (Date.now() - record.ts) < 120000) {
        log('🔎 Sala encontrada (nuvem): ' + record.room);
        return record.room;
      }
    }
  } catch (e) {
    log('Busca na nuvem falhou: ' + e.message);
  }

  // 3) Tenta via lista pública de salas
  try {
    const res = await fetch('https://api.jsonbin.io/v3/c', {
      headers: { 'X-Master-Key': DISCOVERY_KEY }
    });
    if (res.ok) {
      const bins = await res.json();
      if (Array.isArray(bins)) {
        const recent = bins
          .filter(b => b.private === false && b.name === 'intercom-room')
          .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))[0];
        if (recent) {
          const r2 = await fetch(`https://api.jsonbin.io/v3/b/${recent.id}/latest`, {
            headers: { 'X-Master-Key': DISCOVERY_KEY }
          });
          const j2 = await r2.json();
          if (j2?.record?.room) {
            log('🔎 Sala encontrada (lista): ' + j2.record.room);
            return j2.record.room;
          }
        }
      }
    }
  } catch {}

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

    const peerId = APP_PREFIX + currentRoom;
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
      publishTimer = setInterval(() => publishRoom(currentRoom), 25000);
    });

    peer.on('call', async (incomingCall) => {
      log('🔔 Par conectando...');
      incomingCall.answer(localStream);
      conn = incomingCall;

      incomingCall.on('stream', (remoteStream) => {
        log('🔊 Áudio remoto recebido');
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
        $('btnPTT').querySelector('.ptt-label').textContent = 'AGUARDANDO…';
      });
    });

    peer.on('error', (err) => {
      log('Erro Peer: ' + err.type);
      if (err.type === 'unavailable-id') {
        log('Sala ocupada, gerando outra...');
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
let foundRoom = null;
let foundInterval = null;

async function startAsJoin() {
  unlockAudioIOS();
  setStatus('buscando sala…', 'warn');
  $('btnJoin').disabled = true;
  isHost = false;

  try {
    await initAudio();

    // Tenta achar imediatamente
    const room = await findActiveRoom();

    if (room) {
      connectToRoom(room);
      return;
    }

    // Se não achou, mostra botão manual "Entrar" e continua procurando em background
    $('foundRoomBox').classList.remove('hidden');
    $('foundRoomText').textContent = 'Buscando sala ativa...';

    foundInterval = setInterval(async () => {
      const r = await findActiveRoom();
      if (r) {
        foundRoom = r;
        $('foundRoomText').textContent = `Sala encontrada: ${r}`;
        clearInterval(foundInterval);
        // Conecta automaticamente
        connectToRoom(r);
      }
    }, 2000);

    // Timeout: se em 15s não achar, avisa
    setTimeout(() => {
      if (!foundRoom) {
        clearInterval(foundInterval);
        alert(
          'Nenhuma sala ativa encontrada.\n\n' +
          'O outro celular precisa tocar em "Iniciar" primeiro e ter internet ativa.'
        );
        setStatus('sem sala', 'warn');
        $('btnJoin').disabled = false;
      }
    }, 15000);

  } catch (err) {
    log('Erro: ' + err.message);
    setStatus('erro', 'err');
    $('btnJoin').disabled = false;
  }
}

function connectToRoom(room) {
  currentRoom = room;
  showCall(room);
  $('peerStatus').textContent = 'conectando…';

  const myId = APP_PREFIX + 'tmp-' + Math.random().toString(36).slice(2, 8);
  peer = new Peer(myId, {
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    }
  });

  peer.on('open', () => {
    log('📞 Conectando à sala ' + room);
    const targetId = APP_PREFIX + room;
    const call = peer.call(targetId, localStream);
    conn = call;

    call.on('stream', (remoteStream) => {
      log('🔊 Áudio remoto recebido');
      const remote = $('remoteAudio');
      remote.srcObject = remoteStream;
      remote.setAttribute('playsinline', '');
      remote.play().catch(() => {});
      onConnected();
    });

    call.on('close', () => {
      setStatus('par saiu', 'warn');
      $('peerStatus').textContent = 'par saiu';
      $('btnPTT').disabled = true;
      $('btnPTT').querySelector('.ptt-label').textContent = 'AGUARDANDO…';
    });

    call.on('error', (err) => {
      log('Erro call: ' + err);
      setStatus('erro', 'err');
    });
  });

  peer.on('error', (err) => {
    log('Erro Peer: ' + err.type);
    setStatus('erro', 'err');
    $('btnJoin').disabled = false;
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

$('btnMute').onclick = () => {
  if (!localStream) return;
  const t = localStream.getAudioTracks()[0];
  t.enabled = !t.enabled;
  $('btnMute').textContent = t.enabled ? '🔊 Som ligado' : '🔇 Mutado';
};

$('btnHangup').onclick = () => {
  stopTalking();
  if (publishTimer) clearInterval(publishTimer);
  if (foundInterval) clearInterval(foundInterval);
  if (conn) { try { conn.close(); } catch {} }
  if (peer) { try { peer.destroy(); } catch {} }
  if (localStream) localStream.getTracks().forEach(t => t.stop());
  location.reload();
};

document.addEventListener('gesturestart', e => e.preventDefault());
