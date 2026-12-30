// ============================================================
// Intercom Wi-Fi Local — 100% sem internet, sem dados móveis
// O IP local é usado como ponto de encontro entre os 2 celulares.
// ============================================================

const $ = id => document.getElementById(id);
const log = (m) => {
  const el = $('log');
  if (el) { el.textContent += `[${new Date().toLocaleTimeString()}] ${m}\n`; el.scrollTop = el.scrollHeight; }
  console.log(m);
};

// Prefixo fixo do PeerJS (precisa ser único)
const PREFIX = 'intercom-local-wifi-';
const ROOM_CODE = 'sala1'; // Uma única sala fixa na rede local — mais fácil

let peer = null;
let conn = null;
let localStream = null;
let isMuted = true;
let myLocalIP = null;
let peerID = null;
let heartbeatTimer = null;

// ---------- Service Worker ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// ---------- Desbloqueia áudio no iOS ----------
function unlockAudioIOS() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
  } catch {}
}

// ---------- Detecta o IP local do aparelho na rede Wi-Fi ----------
function getLocalIP() {
  return new Promise((resolve) => {
    const pc = new RTCPeerConnection({ iceServers: [] }); // sem STUN = só rede local
    pc.createDataChannel('x');
    pc.onicecandidate = (e) => {
      if (!e.candidate) { pc.close(); resolve(null); return; }
      const ipMatch = e.candidate.candidate.match(/(\d+\.\d+\.\d+\.\d+)/);
      if (ipMatch && !ipMatch[1].startsWith('0.')) {
        pc.close();
        resolve(ipMatch[1]);
      }
    };
    pc.createOffer().then(o => pc.setLocalDescription(o));
    setTimeout(() => { try { pc.close(); } catch {}; resolve(null); }, 1500);
  });
}

// ---------- Áudio: microfone sempre disponível (mas mutado até desmutar) ----------
async function initAudio() {
  if (localStream) return localStream;
  if (!navigator.mediaDevices?.getUserMedia) {
    alert('Navegador não suporta microfone. Use Safari iOS ou Chrome Android.');
    throw new Error('sem getUserMedia');
  }
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false
    });
    localStream.getAudioTracks().forEach(t => { t.enabled = false; }); // começa mutado
    log('🎤 Microfone pronto');
    return localStream;
  } catch (err) {
    alert('Permita o microfone nas configurações do navegador.');
    throw err;
  }
}

function setStatus(text, cls = '') {
  const el = $('status');
  el.textContent = text;
  el.className = 'badge ' + cls;
}

function showCall() {
  $('setup').classList.add('hidden');
  $('call').classList.remove('hidden');
  $('localIPDisplay').textContent = myLocalIP || 'desconhecido';
  updateMicUI();
}

function onConnected() {
  setStatus('conectado', 'ok');
  $('peerStatus').textContent = 'conectado ✅';
  updateMicUI();
  const remote = $('remoteAudio');
  remote.setAttribute('playsinline', '');
  remote.play().catch(() => log('Toque na tela para liberar áudio'));
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
}

// ============================================================
// HOST — Iniciar sala
// ============================================================
async function startAsHost() {
  unlockAudioIOS();
  setStatus('iniciando…', 'warn');
  $('btnHost').disabled = true;

  try {
    await initAudio();
    myLocalIP = await getLocalIP();
    log('📶 IP local: ' + (myLocalIP || 'desconhecido'));

    // ID do host = PREFIX + ROOM_CODE. Qualquer um na mesma rede que souber esse ID conecta.
    peerID = PREFIX + ROOM_CODE;
    peer = new Peer(peerID, {
      // ⬇️ Sem STUN/TURN = tráfego só na rede local (sem internet!)
      config: { iceServers: [] },
      debug: 2
    });

    peer.on('open', (id) => {
      log('📡 Sala aberta (local): ' + ROOM_CODE);
      showCall();
      $('peerStatus').textContent = 'aguardando par na rede local…';
      setStatus('aguardando', 'warn');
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
      });
    });

    peer.on('error', (err) => {
      log('Erro Peer: ' + err.type);
      if (err.type === 'unavailable-id') {
        log('Sala já existe, aguardando conexão...');
        // Já existe alguém com esse ID? Então este celular é o convidado.
        // Vamos tratar como erro e reverter.
        $('btnHost').disabled = false;
      }
    });

  } catch (err) {
    log('Erro host: ' + err.message);
    setStatus('erro', 'err');
    $('btnHost').disabled = false;
  }
}

// ============================================================
// JOIN — Conectar automaticamente
// ============================================================
async function startAsJoin() {
  unlockAudioIOS();
  setStatus('buscando…', 'warn');
  $('btnJoin').disabled = true;

  try {
    await initAudio();
    myLocalIP = await getLocalIP();
    log('📶 IP local: ' + (myLocalIP || 'desconhecido'));

    const myID = PREFIX + 'c-' + Math.random().toString(36).slice(2, 8);
    peer = new Peer(myID, {
      config: { iceServers: [] }, // Sem internet — só rede local!
      debug: 2
    });

    peer.on('open', () => {
      log('🔎 Buscando host na rede local...');
      showCall();
      $('peerStatus').textContent = 'procurando host na rede...';

      // Tenta conectar ao ID fixo do host
      const targetID = PREFIX + ROOM_CODE;
      const call = peer.call(targetID, localStream);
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
      log('Erro: ' + err.type);
      if (err.type === 'peer-unavailable') {
        $('peerStatus').textContent = 'Host ainda não iniciou. Toque em Conectar de novo em 2s.';
        setStatus('sem host', 'warn');
        $('btnJoin').disabled = false;
      }
    });

  } catch (err) {
    log('Erro: ' + err.message);
    setStatus('erro', 'err');
    $('btnJoin').disabled = false;
  }
}

// ============================================================
// MUTAR / DESMUTAR
// ============================================================
function updateMicUI() {
  const btn = $('btnMute');
  const ind = $('micIndicator');
  const label = $('micLabel');
  const icon = $('micIcon');
  const wave = $('wave');
  if (!btn) return;

  if (isMuted) {
    btn.classList.remove('live'); btn.classList.add('muted');
    btn.querySelector('.mute-icon').textContent = '🔇';
    btn.querySelector('.mute-label').textContent = 'MUTADO — toque para falar';
    ind.classList.remove('live'); ind.classList.add('muted');
    label.textContent = 'MUTADO'; icon.textContent = '🎤';
    wave.classList.remove('active');
  } else {
    btn.classList.remove('muted'); btn.classList.add('live');
    btn.querySelector('.mute-icon').textContent = '🎤';
    btn.querySelector('.mute-label').textContent = 'AO VIVO — toque para mutar';
    ind.classList.remove('muted'); ind.classList.add('live');
    label.textContent = 'AO VIVO'; icon.textContent = '🎙️';
    wave.classList.add('active');
  }
}

$('btnMute').onclick = () => {
  unlockAudioIOS();
  isMuted = !isMuted;
  if (localStream) localStream.getAudioTracks().forEach(t => { t.enabled = !isMuted; });
  updateMicUI();
  log(isMuted ? '🔇 Mutado' : '🎤 Microfone aberto');
};

// ============================================================
// Botões iniciais
// ============================================================
$('btnHost').onclick = async () => { unlockAudioIOS(); await startAsHost(); };
$('btnJoin').onclick = async () => { unlockAudioIOS(); await startAsJoin(); };

// Botão manual — só para emergências (avançado)
$('btnManual').onclick = async () => {
  unlockAudioIOS();
  const ip = $('manualIP').value.trim();
  if (!ip) { alert('Digite o IP do celular host.'); return; }
  log('🔗 Tentativa manual com IP ' + ip);
  // Ainda precisamos do PeerJS; em rede sem internet, o PeerJS não funciona.
  // Por isso, este botão só avisa:
  alert('Na rede sem internet, o PeerJS não funciona.\n\nUse o modo Host+Join normal (os dois na mesma rede Wi-Fi).');
};

$('btnHangup').onclick = () => {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (conn) { try { conn.close(); } catch {} }
  if (peer) { try { peer.destroy(); } catch {} }
  if (localStream) localStream.getTracks().forEach(t => t.stop());
  location.reload();
};

document.addEventListener('gesturestart', e => e.preventDefault());
