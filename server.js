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
let liveState = 'offline'; // offline | connecting | live
let lastError = '';

function broadcast(obj) {
  const msg = JSON.stringify(obj);
  for (const ws of [...clients]) {
    try { ws.send(msg); } catch (e) { clients.delete(ws); }
  }
}

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, username: USERNAME, live: liveState, followersSeen: seenFollowers.size, lastError }));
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
  socket.on('data', () => {}); // a parede só recebe
  socket.on('close', () => clients.delete(socket));
  socket.on('error', () => clients.delete(socket));
  console.log('Parede conectada. Clientes:', clients.size);
  // Avisa a parede do estado atual na hora
  try { socket.send(JSON.stringify({ type: 'status', live: liveState })); } catch (e) {}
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
    console.log('NOVO SEGUIDOR:', name);
    broadcast({ type: 'follow', username: name, nickname: (data.user && data.user.nickname) || name, at: new Date().toISOString() });
  });

  conn.on(WebcastEvent.GIFT, data => {
    const name = (data.user && (data.user.uniqueId || data.user.nickname)) || 'seguidor';
    const giftName = data.giftName || data.extendedGiftInfo?.name || ('presente #' + (data.giftId || ''));
    console.log('PRESENTE:', name, '->', giftName);
    broadcast({ type: 'gift', username: name, nickname: (data.user && data.user.nickname) || name, gift: giftName, at: new Date().toISOString() });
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

server.listen(PORT, () => {
  console.log(`Servidor da parede no ar na porta ${PORT}. Ouvindo a live de @${USERNAME}...`);
  connectLive();
});
