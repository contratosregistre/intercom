// ============================================================
// Intercom P2P — compatível com iPhone (iOS) e Vercel
// Descoberta automática via broker público ntfy.sh
// ============================================================

const $ = id => document.getElementById(id);
const log = (m) => {
  const el = $('log');
  if (el) { el.textContent += `[${new Date().toLocaleTimeString()}] ${m}\n`; el.scrollTop = el.scrollHeight; }
  console.log(m);
};

const APP_PREFIX = 'intercom-ip-';
const NTFY_TOPIC = 'intercom-ptbr-salas-2026'; // canal público para descoberta

let peer = null;
let conn = null;
let localStream = null;
let currentRoom = null;
let isHost = false;
let isTalking = false;
let audioCtxUnlocked = false;

// ---------- Service Worker ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// ---------- Desbloqueia áudio no iOS ----------
function unlockAudioIOS() {
  if (audioCtxUnlocked) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    ctx.resume();
    audioCtxUnlocked = true;
  } catch {}
  const remote = $('remoteAudio');
  if (remote) {
    remote.setAttribute('playsinline', '');
    remote.setAttribute('webkit-playsinline', '');
  }
}

// ---------- Microfone (com tratamento iOS) ----------
async function initAudio() {
  if (localStream) return localStream;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    alert('Este navegador não suporta microfone. Use Safari atualizado no iPhone ou Chrome no Android.');
    throw new Error('getUserMedia indisponível');
  }

  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    });

    localStream.getAudioTracks().forEach(t => { t.enabled = false; }); // PTT começa mudo
    log('🎤 Microfone liberado');
    return localStream;
  } catch (err) {
    alert(
      'Não foi possível acessar o microfone.\n\n' +
      'No iPhone: Ajustes → Safari → Microfone → Permitir.\n' +
      'E confirme a permissão quando o navegador perguntar.'
    );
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

  // Garante que o áudio toca no iOS
  const remote = $('remoteAudio');
  remote.play().catch(() => {
    log('⚠️ Toque na tela para ativar o áudio');
  });
}

// ============================================================
// Broker público ntfy.sh (não precisa de login, funciona iOS)
// ============================================================
async function publishRoom(roomCode) {
  try {
    await fetch(`https://ntfy.sh/${NTFY_TOPIC}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ room: roomCode, ts: Date.now(), from: 'host' })
    });
    log('📡 Sala anunciada: ' + roomCode);
  } catch (e) {
    log('Aviso: falha ao anunciar (segue mesmo assim)');
  }
}

async function findRoomFromBroker(timeoutMs = 8000) {
  return new Promise((resolve) => {
    let resolved = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        controller.abort();
        resolve(null);
      }
    }, timeoutMs);

    fetch(`https://ntfy.sh/${NTFY_TOPIC}/json?since=30s`, { signal: controller.signal })
      .then(res => res.body.getReader())
      .then(async (reader) => {
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const evt = JSON.parse(line);
              if (evt.event === 'message' && evt.message) {
                const data = JSON.parse(evt.message);
                if (data.room && (Date.now() - data.ts) < 60000) {
                  if (!resolved) {
                    resolved = true;
                    clearTimeout(timer);
                    controller.abort();
                    resolve(data.room);
                    return;
                  }
                }
              }
            } catch {}
          }
        }
      })
      .catch(() => {});
  });
}

// ============================================================
// HOST — Iniciar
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
          { urls: 'stun:global.stun.twilio.com:3478' },
          {
            urls: 'turn:openrelay.metered.ca:80',
            username: 'openrelayproject',
            credential: 'openrelayproject'
          }
        ]
      }
    });

    peer.on('open', () => {
      log('📡 Sala aberta: ' + currentRoom);
      setStatus('aguardando', 'warn');
      publishRoom(currentRoom);
      setInterval(() => publishRoom(currentRoom), 20000);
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
        log('Sala ocupada, tentando outra...');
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
// JOIN — Conectar (descoberta automática)
// ============================================================
async function startAsJoin() {
  unlockAudioIOS();
  setStatus('buscando sala…', 'warn');
  $('btnJoin').disabled = true;
  isHost = false;

  try {
    await initAudio();
    log('🔎 Procurando sala ativa...');

    const room = await findRoomFromBroker(8000);
    if (!room) {
      alert(
        'Nenhuma sala ativa encontrada.\n\n' +
        'Peça para o outro celular abrir o app e tocar em "Iniciar" primeiro. ' +
        'Depois toque em "Conectar" novamente.'
      );
      setStatus('sem sala', 'warn');
      $('btnJoin').disabled = false;
      return;
    }

    log('✅ Sala encontrada: ' + room);
    currentRoom = room;
    showCall(room);
    $('peerStatus').textContent = 'conectando…';

    const myId = APP_PREFIX + 'tmp-' + Math.random().toString(36).slice(2, 8);
    peer = new Peer(myId, {
      config: {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:global.stun.twilio.com:3478' },
          {
            urls: 'turn:openrelay.metered.ca:80',
            username: 'openrelayproject',
            credential: 'openrelayproject'
          }
        ]
      }
    });

    peer.on('open', () => {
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
      if (err.type === 'peer-unavailable') {
        alert('A sala não respondeu. Peça para o host tocar em "Iniciar" novamente.');
      }
      setStatus('erro', 'err');
      $('btnJoin').disabled = false;
    });

  } catch (err) {
    log('Erro: ' + err.message);
    setStatus('erro', 'err');
    $('btnJoin').disabled = false;
  }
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
  if (conn) { try { conn.close(); } catch {} }
  if (peer) { try { peer.destroy(); } catch {} }
  if (localStream) localStream.getTracks().forEach(t => t.stop());
  location.reload();
};

// Bloqueia zoom
document.addEventListener('gesturestart', e => e.preventDefault());
