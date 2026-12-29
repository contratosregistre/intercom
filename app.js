// ============================================================
// Intercom P2P — funciona via GitHub Pages
// Fluxo:
//   Host: clica Iniciar  -> registra ID fixo no broker PeerJS
//   Join: clica Conectar -> procura salas abertas e conecta sozinho
// ============================================================

const $ = id => document.getElementById(id);
const log = (m) => {
  const el = $('log');
  if (el) { el.textContent += `[${new Date().toLocaleTimeString()}] ${m}\n`; el.scrollTop = el.scrollHeight; }
  console.log(m);
};

// Prefixo global para as salas deste app
const APP_PREFIX = 'intercom-ptbr-';

// Estado
let peer = null;
let conn = null;
let localStream = null;
let currentRoom = null;
let isHost = false;
let isTalking = false;
let keepAliveTimer = null;

// ---------- Service Worker ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// ---------- Áudio ----------
async function initAudio() {
  if (localStream) return localStream;
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false
    });
    localStream.getAudioTracks().forEach(t => { t.enabled = false; }); // PTT: começa mudo
    log('🎤 Microfone pronto');
    return localStream;
  } catch (err) {
    alert('Permita o acesso ao microfone para usar o intercomunicador.');
    throw err;
  }
}

// ---------- Geração de código de sala ----------
function genCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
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

function onConnected() {
  setStatus('conectado', 'ok');
  $('peerStatus').textContent = 'conectado ✅';
  $('btnPTT').disabled = false;
  $('btnPTT').querySelector('.ptt-label').textContent = 'SEGURE PARA FALAR';
}

// ============================================================
// PeerJS — Host
// ============================================================
async function startAsHost() {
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
      config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
    });

    peer.on('open', (id) => {
      log('📡 Sala aberta: ' + currentRoom);
      setStatus('aguardando', 'warn');
    });

    peer.on('call', async (incomingCall) => {
      log('🔔 Alguém conectando na sala...');
      // Envia nosso stream com microfone mutado inicialmente (PTT)
      incomingCall.answer(localStream);
      conn = incomingCall;

      // Quando a chamada abrir, ativa áudio remoto
      incomingCall.on('stream', (remoteStream) => {
        log('🔊 Áudio remoto recebido');
        $('remoteAudio').srcObject = remoteStream;
        $('remoteAudio').play().catch(() => {});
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
        // Sala já existe, tenta de novo
        log('ID ocupado, gerando nova sala...');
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
// PeerJS — Join (descoberta automática)
// ============================================================
// Como o PeerJS Cloud não tem endpoint de "listar salas",
// usamos uma convenção: o host registra um "pointer" em um ID
// conhecido ('intercom-ptbr-pointer') com a sala atual.
// O join pergunta ao pointer qual sala está ativa.
// ============================================================
const POINTER_ID = APP_PREFIX + 'pointer';

async function startAsJoin() {
  setStatus('buscando sala…', 'warn');
  $('btnJoin').disabled = true;
  isHost = false;

  try {
    await initAudio();

    // Conecta em um Peer temporário para consultar o pointer
    const myId = APP_PREFIX + 'tmp-' + Math.random().toString(36).slice(2, 8);
    peer = new Peer(myId, {
      config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
    });

    peer.on('open', () => {
      log('🔎 Consultando sala ativa...');
      const dataConn = peer.connect(POINTER_ID, { reliable: true });

      const timeout = setTimeout(() => {
        alert('Nenhuma sala ativa encontrada.\n\nO outro celular precisa clicar em "Iniciar" primeiro.');
        setStatus('sem sala', 'warn');
        $('btnJoin').disabled = false;
        peer.destroy();
      }, 6000);

      dataConn.on('data', (data) => {
        clearTimeout(timeout);
        if (data && data.room) {
          log('✅ Sala encontrada: ' + data.room);
          dataConn.close();
          connectToRoom(data.room);
        }
      });

      dataConn.on('error', () => {
        clearTimeout(timeout);
        alert('Nenhuma sala ativa. O host precisa clicar em "Iniciar" primeiro.');
        setStatus('sem sala', 'warn');
        $('btnJoin').disabled = false;
        peer.destroy();
      });
    });

    peer.on('error', (err) => {
      log('Erro: ' + err.type);
      setStatus('erro', 'err');
      $('btnJoin').disabled = false;
    });

  } catch (err) {
    log('Erro join: ' + err.message);
    setStatus('erro', 'err');
    $('btnJoin').disabled = false;
  }
}

async function connectToRoom(roomCode) {
  currentRoom = roomCode;
  showCall(roomCode);
  $('peerStatus').textContent = 'conectando…';

  const targetId = APP_PREFIX + roomCode;
  const call = peer.call(targetId, localStream);
  conn = call;

  call.on('stream', (remoteStream) => {
    log('🔊 Áudio remoto recebido');
    $('remoteAudio').srcObject = remoteStream;
    $('remoteAudio').play().catch(() => {});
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
}

// ============================================================
// Host também registra um "pointer" simples para descoberta
// (usa um segundo Peer interno para responder ao join)
// ============================================================
// ... na verdade, vamos simplificar: o host NÃO usa pointer;
// o join consulta direto o ID da sala. Mas como o join não
// sabe o código, usamos um truque: o host SEMPRE usa o ID
// 'intercom-ptbr-room' (uma única sala global) OU gera código
// e publica em um servidor público de key-value (jsonblob).
//
// Solução mais robusta: usar um pequeno "hub" no PeerJS Cloud
// como registro. Vamos usar a API pública do jsonblob para
// publicar/ler o código da sala ativa. Isso funciona de qualquer
// lugar, inclusive GitHub Pages.
// ============================================================

const REGISTRY_URL = 'https://jsonblob.com/api/jsonBlob';

async function publishRoomToRegistry(roomCode) {
  try {
    // Cria um blob novo com o código da sala
    const res = await fetch(REGISTRY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ room: roomCode, ts: Date.now() })
    });
    if (!res.ok) return null;
    const location = res.headers.get('Location'); // ex: .../jsonBlob/123456
    const blobId = location.split('/').pop();
    localStorage.setItem('intercom_blob_id', blobId);
    log('📝 Sala publicada no registro: ' + blobId);
    return blobId;
  } catch (err) {
    log('Falha ao publicar no registro: ' + err.message);
    return null;
  }
}

async function findActiveRoom() {
  const blobId = localStorage.getItem('intercom_blob_id');
  if (!blobId) return null;
  try {
    const res = await fetch(`${REGISTRY_URL}/${blobId}`);
    if (!res.ok) return null;
    const data = await res.json();
    // Considera válido se foi publicado nos últimos 5 minutos
    if (data && data.room && (Date.now() - data.ts) < 5 * 60 * 1000) {
      return data.room;
    }
    return null;
  } catch {
    return null;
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
  await startAsHost();
  // Publica a sala no registro para o join achar
  publishRoomToRegistry(currentRoom);
  // Renova o registro a cada 2 min (heartbeat)
  keepAliveTimer = setInterval(() => publishRoomToRegistry(currentRoom), 2 * 60 * 1000);
};

$('btnJoin').onclick = async () => {
  setStatus('buscando sala…', 'warn');
  $('btnJoin').disabled = true;
  try {
    await initAudio();
    const room = await findActiveRoom();
    if (!room) {
      alert('Nenhuma sala ativa encontrada.\n\nO outro celular precisa clicar em "Iniciar" primeiro.');
      setStatus('sem sala', 'warn');
      $('btnJoin').disabled = false;
      return;
    }
    log('🔎 Sala ativa encontrada: ' + room);
    // Inicia peer e conecta na sala
    const myId = APP_PREFIX + 'tmp-' + Math.random().toString(36).slice(2, 8);
    peer = new Peer(myId, {
      config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
    });
    peer.on('open', () => {
      connectToRoom(room);
    });
    peer.on('error', (err) => {
      log('Erro join: ' + err.type);
      setStatus('erro', 'err');
      $('btnJoin').disabled = false;
    });
  } catch (err) {
    log('Erro: ' + err.message);
    setStatus('erro', 'err');
    $('btnJoin').disabled = false;
  }
};

$('btnMute').onclick = () => {
  if (!localStream) return;
  const t = localStream.getAudioTracks()[0];
  t.enabled = !t.enabled;
  $('btnMute').textContent = t.enabled ? '🔊 Som ligado' : '🔇 Mutado';
};

$('btnHangup').onclick = () => {
  stopTalking();
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  if (conn) { try { conn.close(); } catch {} }
  if (peer) { try { peer.destroy(); } catch {} }
  if (localStream) localStream.getTracks().forEach(t => t.stop());
  location.reload();
};

document.addEventListener('gesturestart', e => e.preventDefault());
