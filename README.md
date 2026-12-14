# Live do João — Parede de Seguidores

## Estado real (testado 2026-12-10, ~22:40 Brasília)

- **A live de 2026-12-10 terminou.** Verificado 2 vezes na página do TikTok: `liveRoomStatus = 0`, `liveRoom = null` para @joao.ia1. O automático **não pode ser testado de ponta a ponta até a próxima live**.
- **A parede agora tem modo automático** (botão "🤖 Modo automático"): ela conecta por WebSocket no servidor e os nomes entram sozinhos na fila de escrita. Sem servidor conectado, ela continua no modo manual (digitar o nome), que funciona.
- **O conector 1.x estava quebrado e foi substituído.** O `tiktok-live-connector` 1.2.1/1.2.3 falha em duas frentes: (1) a busca do room_id dá timeout; (2) o serviço de assinatura devolve 404/403 — issue #327 do projeto, última versão 1.x de janeiro/2025. O servidor agora usa **tiktok-live-connector 2.6.0**.
- **A 2.x funciona, mas exige uma chave Euler GRÁTIS a partir de rede de servidor.** Testado: sem chave, o erro é limpo e rápido (~5s): `SignAPIError 401 "Anonymous access is not available from your network. Create a free API key at https://www.eulerstream.com and send it in the x-api-key header."` Sem a chave, nenhuma conexão abre — nem com a live no ar.
- **O servidor NÃO está no ar agora** (ele rodava só nesta VM, em localhost:3000, e o celular não alcança localhost). Para o automático funcionar na próxima live, ele precisa estar publicado (abaixo) **com a chave Euler**.

## O que falta para o automático funcionar na próxima live (checklist)

1. **Criar a chave Euler (grátis, 2 min, a Maria faz):** conta em https://www.eulerstream.com → copiar a API key. Não colar a chave no chat: ela vai como variável de ambiente no painel do servidor.
2. **Publicar o servidor (plano grátis, ex. Render):** novo Web Service a partir deste repositório/pasta, comando de início `npm install && npm start`, variáveis de ambiente:
   - `TIKTOK_USERNAME=joao.ia1`
   - `EULER_API_KEY=<a chave do passo 1>`
   - `PORT` (o Render define sozinho)
3. **Na parede, no celular:** tocar "🤖 Modo automático", colar a URL pública do servidor terminado em `/ws` (ex.: `wss://parede-do-joao.onrender.com/ws`) e tocar "Conectar". O indicador no topo mostra: 🟢 conectado à live / 🟡 aguardando a live / 🔴 desconectado (modo manual).
4. **Abrir a live no TikTok.** O servidor tenta conectar sozinho a cada 60s quando a live está offline, então pode ficar ligado antes da live começar. Quando alguém seguir, o nome entra sozinho na parede; presente também chega com o efeito.

## O que o servidor faz

- Escuta a live do TikTok @joao.ia1 e transmite por WebSocket (`/ws`):
  - `{"type":"follow","username":"...","nickname":"..."}` — novo seguidor
  - `{"type":"gift","username":"...","nickname":"...","gift":"Rosa"}` — presente
  - `{"type":"status","live":"live"|"offline"}` — estado da live
- Comentários são ignorados de propósito: só seguidor ganha nome na parede.
- `/health` devolve `{ ok, username, live, followersSeen, lastError }`.
- Se a live cair, tenta reconectar sozinho a cada 60s.

## Rodar local (só para teste, o celular não alcança localhost)

```
npm install
TIKTOK_USERNAME=joao.ia1 EULER_API_KEY=sua_chave node server.js
```

## Alternativa pesquisada: TikFinity

- O TikFinity lê eventos da live (follow/presente) só com o @, sem senha, plano grátis — mas os alertas visuais só funcionam transmitindo pelo PC (OBS/LIVE Studio). **Transmitindo só pelo celular, não há alerta visual** — só som pelo app TikFinity Mobile. E ele não injeta nomes na nossa parede. Ou seja: não resolve a parede no celular da Maria (ela não tem PC). O caminho continua sendo o servidor acima + modo automático da parede.

## Arquivos

- `server.js` — servidor TikTok Live -> WebSocket (2.x, com retry e chave Euler)
- `package.json` — dependências (`tiktok-live-connector ^2.6.0`, `https-proxy-agent`)

## Batalha de times (2026-12-14)

Inspirada no Reel do @koallatutoriais guardado pelo João (time A x time B,
presente soma ponto). Como ele não tem PC, a batalha vive na própria parede,
sem TikTok LIVE Studio/BetterTok.

- **Pontuação (definida pelo João): comentário = +1, seguir = +20, presente = +50.**
  Quem assiste comenta **A** ou **B** (vale "time a"/"time b", com # ou !)
  → servidor registra o time: `{"type":"team",...,"team":"A"}`. Cada
  comentário de quem já tem time soma +1 pro time dele (o de escolha
  também soma); atualizações de placar por comentário são agrupadas
  (máx. 2/s) pra flood não virar enxurrada de eventos/som.
- Presente soma **+50 fixos** pro time do remetente, independente do
  valor em diamantes (o evento gift leva `team`, `points`, `diamonds`,
  `repeatCount`, `scoreA`, `scoreB`). Presente de quem **não escolheu
  time não pontua**: a parede anuncia chamando a pessoa pra comentar
  A ou B antes do próximo presente.
- Seguir soma **+20** pro time do novo seguidor (evento follow leva
  `team`, `points`, `scoreA`, `scoreB`). Se seguir **antes** de escolher
  time, o crédito fica guardado no servidor e soma quando ele comentar
  A/B (evento team leva `followBonus`); a parede anuncia chamando pra
  escolher. Seguidor continua ganhando o nome escrito na parede.
- Valores editáveis na parede: ela manda
  `{"type":"battle-config","commentPoints":1,"followPoints":20,"giftPoints":50}`
  pelo WebSocket e o servidor passa a usar esses valores; o estado
  `battle` sempre carrega os três valores atuais.
- Comentário não ganha nome na parede: só seguidor.
- Ao reconectar, a parede recebe replay de seguidores, presentes e times.
- `/health` inclui `teamPicks` e `teamUsers`.

**Deploy:** o Render foi criado da URL pública do GitHub sem integração,
então commit novo NÃO entra sozinho — precisa **Manual Deploy** no painel
do Render depois de atualizar o repo.
- Placar guardado no servidor (`scoreA`/`scoreB`/`lastScorer`): ao conectar,
  a parede recebe `{"type":"battle",...}` com o estado completo, então
  reconectar (trocar de app no único celular) não zera os pontos. A parede
  zera mandando `{"type":"reset-battle"}` pelo WebSocket. Evento gift leva
  também `scoreA`/`scoreB` atualizados.
- Formato fechado pelo João (2026-12-14): **live de tela** (gravar tela),
  igual ao quadro onde o João.ai escreve os nomes. Ele não aparece na
  câmera nem fala: o público vê a parede/batalha na tela compartilhada e
  a voz do sistema (speechSynthesis pt-BR na parede) conduz tudo —
  regras, chamadas, pontos, virada, vencedor e revanche.
- Presente em sequência (streak) só pontua no fim da sequência
  (`repeatEnd`), para o mesmo presente não contar várias vezes.
