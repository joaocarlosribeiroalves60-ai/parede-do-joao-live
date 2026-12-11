// Servidor da live do João — TikTok Live -> Parede de Seguidores
// Versão 2.x (tiktok-live-connector 2.6.0). A versão 1.x quebrou: o serviço
// de assinatura dela devolve 404/403 (issue #327) e não acompanha mais as
// mudanças do TikTok. A 2.x usa o Euler Stream atual.
//
// COMO LIGAR (num servidor público, ex. Render plano grátis):
//   npm install
//   TIKTOK_USERNAME=joao.ia1 EULER_API_KEY=sua_chave node server.js
//
// A chave Euler é GRÁTIS em https://www.eulerstream.com (criar conta e copiar
// a chave). Sem ela, o acesso anônimo é bloqueado a partir de redes de
// servidor/datacenter (erro 401 "Anonymous access is not available from your
// network"). NUNCA coloque a chave no chat: ela vai como variável de ambiente
// no painel do servidor (Render > Environment).
//
// Depois de no ar, abra a parede no celular, toque em "Modo automático" e
// cole a URL pública do servidor (wss://seu-app.onrender.com/ws).
// Sem servidor, a parede continua funcionando no modo manual.
//
// Eventos: só SEGUIDOR ganha nome na parede (comentário é ignorado, como o
// João pediu). Presente também é enviado, com o nome do presente, para o
// efeito no centro da tela.

const http = require('http');
const crypto = require('crypto');
const { TikTokLiveConnection, WebcastEvent } = require('tiktok-live-connector');

const USERNAME = process.env.TIKTOK_USERNAME || 'joao.ia1';
const PORT = process.env.PORT || 3000;
const EULER_API_KEY = process.env.EULER_API_KEY || undefined;
const RETRY_MS = 60 * 1000; // tenta de novo a cada 1 min quando a live está offline

const clients = new Set();
const seenFollowers = new Set();
const recentGifts = []; // últimos presentes, reenviados se a parede reconectar
let giftsSeen = 0;
let lastEvent = '';
let liveState = 'offline'; // offline | connecting | live
let lastError = '';

// Envia um frame de texto WebSocket de verdade (socket TCP puro não tem
// .send() — sem o frame, o navegador descarta a mensagem).
function wsSend(socket, text) {
  const payload = Buffer.from(text, 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81; header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

function broadcast(obj) {
  const msg = JSON.stringify(obj);
  for (const ws of [...clients]) {
    try { wsSend(ws, msg); } catch (e) { clients.delete(ws); }
  }
}

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, username: USERNAME, live: liveState, followersSeen: seenFollowers.size, giftsSeen, wallsConnected: clients.size, lastEvent, lastError }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Parede do João — servidor da live. Conecte a parede via WebSocket em /ws\n');
});

server.on('upgrade', (req, socket) => {
  if (req.url !== '/ws') { socket.destroy(); return; }
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  clients.add(socket);
  socket.on('data', (buf) => {
    // Responde ping (0x89) com pong (0x8a) e fecha no close (0x88)
    if (!buf.length) return;
    const opcode = buf[0] & 0x0f;
    if (opcode === 0x9) { try { socket.write(Buffer.from([0x8a, 0])); } catch (e) {} }
    if (opcode === 0x8) { clients.delete(socket); try { socket.end(); } catch (e) {} }
  });
  socket.on('close', () => clients.delete(socket));
  socket.on('error', () => clients.delete(socket));
  console.log('Parede conectada. Clientes:', clients.size);
  // Avisa a parede do estado atual na hora
  try { wsSend(socket, JSON.stringify({ type: 'status', live: liveState })); } catch (e) {}
  // Reenvia quem já seguiu nesta sessão, pra parede não perder ninguém
  // se ela conectar/recarregar depois do follow.
  for (const name of seenFollowers) {
    try { wsSend(socket, JSON.stringify({ type: 'follow', username: name, nickname: name, replay: true })); } catch (e) {}
  }
  for (const g of recentGifts) {
    try { wsSend(socket, JSON.stringify({ ...g, replay: true })); } catch (e) {}
  }
});

// Agente de proxy: só existe quando a VM/servidor usa proxy (ex. este ambiente).
// Num host normal (Render etc.) não há proxy e a conexão é direta.
let proxyAgent;
try {
  const proxy = process.env.https_proxy || process.env.HTTPS_PROXY || '';
  if (proxy) {
    const { HttpsProxyAgent } = require('https-proxy-agent');
    proxyAgent = new HttpsProxyAgent(proxy);
  }
} catch (e) {
  console.log('Sem agente de proxy:', e.message);
}

async function connectLive() {
  liveState = 'connecting';
  lastError = '';
  const conn = new TikTokLiveConnection(USERNAME, {
    processInitialData: false,
    enableExtendedGiftInfo: true,
    ...(EULER_API_KEY ? { apiKey: EULER_API_KEY } : {}),
    ...(proxyAgent ? { webClientOptions: { agent: { https: proxyAgent, http: proxyAgent }, timeout: { request: 20000 } } } : {}),
  });

  conn.on(WebcastEvent.FOLLOW, data => {
    const name = (data.user && (data.user.uniqueId || data.user.nickname)) || 'seguidor';
    if (seenFollowers.has(name)) return;
    seenFollowers.add(name);
    lastEvent = 'follow:' + name;
    console.log('NOVO SEGUIDOR:', name);
    broadcast({ type: 'follow', username: name, nickname: (data.user && data.user.nickname) || name, at: new Date().toISOString() });
  });

  conn.on(WebcastEvent.GIFT, data => {
    const name = (data.user && (data.user.uniqueId || data.user.nickname)) || 'seguidor';
    const giftName = data.giftName || data.extendedGiftInfo?.name || ('presente #' + (data.giftId || ''));
    giftsSeen++;
    lastEvent = 'gift:' + name + ':' + giftName;
    console.log('PRESENTE:', name, '->', giftName);
    const ev = { type: 'gift', username: name, nickname: (data.user && data.user.nickname) || name, gift: giftName, at: new Date().toISOString() };
    recentGifts.push(ev);
    if (recentGifts.length > 20) recentGifts.shift();
    broadcast(ev);
  });

  conn.on(WebcastEvent.CHAT, data => {
    // Comentários são ignorados de propósito: só seguidor ganha nome na parede.
  });

  conn.on(WebcastEvent.DISCONNECTED, () => {
    console.log('Live desconectada. Tentando de novo em 60s...');
    liveState = 'offline';
    broadcast({ type: 'status', live: 'offline' });
    setTimeout(connectLive, RETRY_MS);
  });

  try {
    const state = await conn.connect();
    liveState = 'live';
    console.log(`Conectado à live de @${USERNAME}. Room ID: ${state.roomId}`);
    broadcast({ type: 'status', live: 'live' });
  } catch (err) {
    liveState = 'offline';
    lastError = (err && err.message ? err.message : String(err)).slice(0, 300);
    console.error('Não consegui conectar na live:', err && err.constructor ? err.constructor.name : '', '-', lastError);
    if (!EULER_API_KEY) {
      console.error('DICA: crie uma chave GRÁTIS em https://www.eulerstream.com e rode com EULER_API_KEY=sua_chave');
    }
    console.log(`Tentando de novo em 60s (a live pode ainda não ter começado)...`);
    setTimeout(connectLive, RETRY_MS);
  }
}

setInterval(() => {
  for (const ws of [...clients]) {
    try { ws.write(Buffer.from([0x89, 0])); } catch (e) { clients.delete(ws); try { ws.destroy(); } catch (_) {} }
  }
}, 25000);

server.listen(PORT, () => {
  console.log(`Servidor da parede no ar na porta ${PORT}. Ouvindo a live de @${USERNAME}...`);
  connectLive();
});
