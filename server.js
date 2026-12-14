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
// Eventos: só SEGUIDOR ganha nome na parede (como o João pediu).
// BATALHA DE TIMES (pontuação do João, 2026-12-14): comentário "A"/"B"
// (ou "time a"/"time b") registra o time; cada comentário de quem já tem
// time soma +1 pro time dele (o comentário de escolha também soma);
// presente soma +50 fixos pro time do remetente. Presente de quem não
// escolheu time NÃO pontua — a parede anuncia chamando pra comentar A/B.
// Valores editáveis na parede: ela manda {"type":"battle-config",
// "commentPoints":1,"giftPoints":50} e o servidor passa a usar esses
// valores (placar continua guardado aqui). Comentário não ganha nome na
// parede — só seguidor.

const http = require('http');
const crypto = require('crypto');
const { TikTokLiveConnection, WebcastEvent } = require('tiktok-live-connector');

const USERNAME = process.env.TIKTOK_USERNAME || 'joao.ia1';
const PORT = process.env.PORT || 3000;
const EULER_API_KEY = process.env.EULER_API_KEY || undefined;
const RETRY_MS = 60 * 1000; // tenta de novo a cada 1 min quando a live está offline

const clients = new Set();
const seenFollowers = new Set();
const userTeams = new Map(); // username -> 'A' | 'B' (batalha de times)
let teamPicks = 0;
// Placar guardado NO SERVIDOR: o João só tem um celular e trocar de app
// pode desconectar a parede — ao reconectar ela recebe o estado completo
// e o placar não zera.
const battle = { scoreA: 0, scoreB: 0, lastScorer: null, commentPoints: 1, followPoints: 20, giftPoints: 50 };
const pendingFollowCredit = new Set(); // seguiu antes de escolher time: +20 guardado
let battleBroadcastTimer = null;
// Agrupa atualizações de placar por comentário (flood): no máximo 2/s.
function broadcastBattle() {
  if (battleBroadcastTimer) return;
  battleBroadcastTimer = setTimeout(() => {
    battleBroadcastTimer = null;
    broadcast({ type: 'battle', scoreA: battle.scoreA, scoreB: battle.scoreB, lastScorer: battle.lastScorer, commentPoints: battle.commentPoints, followPoints: battle.followPoints, giftPoints: battle.giftPoints });
  }, 500);
}
function addPoints(team, points, scorer) {
  if (!team || !(points > 0)) return;
  if (team === 'A') battle.scoreA += points;
  if (team === 'B') battle.scoreB += points;
  if (scorer) battle.lastScorer = scorer;
}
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
    res.end(JSON.stringify({ ok: true, username: USERNAME, live: liveState, followersSeen: seenFollowers.size, giftsSeen, teamPicks, teamUsers: userTeams.size, scoreA: battle.scoreA, scoreB: battle.scoreB, commentPoints: battle.commentPoints, followPoints: battle.followPoints, giftPoints: battle.giftPoints, wallsConnected: clients.size, lastEvent, lastError }));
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
    if (opcode === 0x1) {
      // Frame de texto do cliente vem mascarado; desmascara e lê o comando
      try {
        let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { len = Number(buf.readBigUInt64BE(2)); off = 10; }
        const mask = buf.slice(off, off + 4); off += 4;
        const payload = Buffer.alloc(len);
        for (let i = 0; i < len; i++) payload[i] = buf[off + i] ^ mask[i % 4];
        const cmd = JSON.parse(payload.toString('utf8'));
        if (cmd.type === 'reset-battle') {
          battle.scoreA = 0; battle.scoreB = 0; battle.lastScorer = null;
          console.log('BATALHA ZERADA pela parede');
          broadcast({ type: 'battle', scoreA: 0, scoreB: 0, lastScorer: null, commentPoints: battle.commentPoints, followPoints: battle.followPoints, giftPoints: battle.giftPoints });
        }
        if (cmd.type === 'battle-config') {
          const cp = Math.max(0, Math.min(1000, Number(cmd.commentPoints) || 0));
          const fp = Math.max(0, Math.min(10000, Number(cmd.followPoints) || 0));
          const gp = Math.max(0, Math.min(100000, Number(cmd.giftPoints) || 0));
          battle.commentPoints = cp; battle.followPoints = fp; battle.giftPoints = gp;
          console.log('BATALHA config: comentario +' + cp + ', seguir +' + fp + ', presente +' + gp);
          broadcast({ type: 'battle', scoreA: battle.scoreA, scoreB: battle.scoreB, lastScorer: battle.lastScorer, commentPoints: cp, followPoints: fp, giftPoints: gp });
        }
      } catch (e) { /* comando inválido: ignora */ }
    }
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
  // Reenvia os times já escolhidos, pra parede remontar o registro
  for (const [name, team] of userTeams) {
    try { wsSend(socket, JSON.stringify({ type: 'team', username: name, nickname: name, team, replay: true })); } catch (e) {}
  }
  // Estado completo da batalha: reconectar não zera o placar
  try { wsSend(socket, JSON.stringify({ type: 'battle', scoreA: battle.scoreA, scoreB: battle.scoreB, lastScorer: battle.lastScorer, commentPoints: battle.commentPoints, followPoints: battle.followPoints, giftPoints: battle.giftPoints })); } catch (e) {}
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
    const name = (data.user && (data.user.uniqueId || data.user.displayId || data.user.nickname)) || 'seguidor';
    if (seenFollowers.has(name)) return;
    seenFollowers.add(name);
    lastEvent = 'follow:' + name;
    // Seguir = +20 pro time dele; sem time ainda, crédito guardado até
    // comentar A/B (a parede anuncia chamando pra escolher).
    const team = userTeams.get(name) || null;
    const points = team ? battle.followPoints : 0;
    if (!team) pendingFollowCredit.add(name);
    addPoints(team, points, points > 0 ? { username: name, nickname: (data.user && data.user.nickname) || name, team, points, kind: 'follow' } : null);
    console.log('NOVO SEGUIDOR:', name, '| time:', team || '-', '| pontos:', points);
    broadcast({ type: 'follow', username: name, nickname: (data.user && data.user.nickname) || name, team, points, pendingFollowCredit: !team, scoreA: battle.scoreA, scoreB: battle.scoreB, at: new Date().toISOString() });
  });

  conn.on(WebcastEvent.GIFT, data => {
    const name = (data.user && (data.user.uniqueId || data.user.displayId || data.user.nickname)) || 'seguidor';
    const giftName = data.giftName || data.extendedGiftInfo?.name || data.giftDetails?.giftName || ('presente #' + (data.giftId || ''));
    // Valor do presente em diamantes (vários caminhos possíveis na 2.6.0);
    // pontos da batalha = diamantes x repetições, mínimo 1.
    const diamonds = Number(
      data.diamondCount ?? data.giftDetails?.diamondCount ??
      data.extendedGiftInfo?.diamond_count ?? data.extendedGiftInfo?.diamondCount ?? 0
    ) || 0;
    const repeat = Math.max(1, Number(data.repeatCount ?? data.repeat_count ?? 1) || 1);
    // Presente em sequência (streak): o TikTok manda um evento por repetição
    // com repeatCount crescendo; só pontua no fim da sequência (repeatEnd),
    // senão o mesmo presente contaria várias vezes. Pontos FIXOS por
    // presente (padrão +50), independente do valor em diamantes.
    const streaking = Number(data.giftType ?? data.giftDetails?.giftType ?? 0) === 1 && !(data.repeatEnd ?? data.repeat_end);
    const team = userTeams.get(name) || null;
    const points = (!streaking && team) ? battle.giftPoints : 0;
    addPoints(team, points, points > 0 ? { username: name, nickname: (data.user && data.user.nickname) || name, team, points, gift: giftName, kind: 'gift' } : null);
    giftsSeen++;
    lastEvent = 'gift:' + name + ':' + giftName;
    console.log('PRESENTE:', name, '->', giftName, '| time:', team || '-', '| pontos:', points);
    const ev = { type: 'gift', username: name, nickname: (data.user && data.user.nickname) || name, gift: giftName, team, points, diamonds, repeatCount: repeat, scoreA: battle.scoreA, scoreB: battle.scoreB, at: new Date().toISOString() };
    recentGifts.push(ev);
    if (recentGifts.length > 20) recentGifts.shift();
    broadcast(ev);
  });

  conn.on(WebcastEvent.CHAT, data => {
    // Batalha: "A"/"B"/"time a"/"time b" registra o time; TODO comentário
    // de quem já tem time soma commentPoints (padrão +1) pro time dele,
    // inclusive o comentário de escolha. Comentário de quem não tem time
    // e não escolheu: ignorado (não ganha nome na parede).
    const name = (data.user && (data.user.uniqueId || data.user.displayId || data.user.nickname)) || null;
    if (!name) return;
    const text = String(data.comment ?? data.content ?? '').trim().toLowerCase();
    const m = text.match(/^[#\s!]*(?:time\s*)?([ab])[#\s!.]*$/);
    if (m) {
      const team = m[1].toUpperCase();
      if (userTeams.get(name) !== team) {
        userTeams.set(name, team);
        teamPicks++;
        lastEvent = 'team:' + name + ':' + team;
        // Crédito de seguir guardado: soma agora que escolheu o time.
        let followBonus = 0;
        if (pendingFollowCredit.has(name)) {
          pendingFollowCredit.delete(name);
          followBonus = battle.followPoints;
          addPoints(team, followBonus, followBonus > 0 ? { username: name, nickname: (data.user && data.user.nickname) || name, team, points: followBonus, kind: 'follow' } : null);
        }
        console.log('TIME:', name, '->', team, followBonus ? '| bonus seguir +' + followBonus : '');
        broadcast({ type: 'team', username: name, nickname: (data.user && data.user.nickname) || name, team, followBonus, scoreA: battle.scoreA, scoreB: battle.scoreB, at: new Date().toISOString() });
      }
    }
    const team = userTeams.get(name) || null;
    if (team && battle.commentPoints > 0) {
      addPoints(team, battle.commentPoints, null);
      broadcastBattle(); // agrupado: flood de comentários não vira flood de eventos
    }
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
