'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const {
  Game,
  START_LIVES,
  MIN_PLAYERS,
  MAX_PLAYERS,
} = require('./engine');

const PORT = Number(process.env.PORT) || 3000;
// Local: só 127.0.0.1. Em hospedagem (Render, Railway etc.): aceita conexões externas.
const ON_CLOUD = Boolean(
  process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.HOST || process.env.NODE_ENV === 'production'
);
const HOST = process.env.HOST || (ON_CLOUD ? '0.0.0.0' : '127.0.0.1');
const PUBLIC_DIR = path.join(__dirname, 'public');
const ROUND_END_DELAY_MS = 15000;
const ROOM_REAP_MS = 5 * 60 * 1000;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// ---------------------------------------------------------------- HTTP

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Pedido inválido');
    return;
  }
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, uptime: Math.round(process.uptime()) }));
    return;
  }
  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Proibido');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Não encontrado');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

// ---------------------------------------------------------------- Salas

/** @type {Map<string, Room>} */
const rooms = new Map();

/** @typedef {{
 *   id: string, token: string, name: string, ws: object|null, connected: boolean
 * }} RoomPlayer */

/** @typedef {{
 *   code: string, players: RoomPlayer[], hostId: string|null, game: Game|null,
 *   roundTimer: NodeJS.Timeout|null, cleanupTimer: NodeJS.Timeout|null
 * }} Room */

function newCode() {
  for (let attempt = 0; attempt < 200; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!rooms.has(code)) return code;
  }
  throw new Error('Não foi possível gerar um código de sala.');
}

function sanitizeName(raw) {
  const name = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().slice(0, 16);
  return name;
}

function sendRaw(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function sendError(client, message) {
  sendRaw(client.ws, { type: 'error', message });
}

function getRoomAndPlayer(client) {
  const room = rooms.get(client.roomCode);
  if (!room) return {};
  const player = room.players.find((p) => p.id === client.playerId);
  return { room, player };
}

function lobbyState(room, player) {
  return {
    phase: 'lobby',
    code: room.code,
    yourId: player.id,
    hostId: room.hostId,
    isHost: room.hostId === player.id,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      lives: START_LIVES,
      alive: true,
      connected: p.connected,
      isHost: room.hostId === p.id,
      declaration: null,
      tricksWon: null,
      cardsLeft: 0,
      revealedHand: null,
    })),
    log: [],
  };
}

function stateFor(room, player) {
  if (!room.game) return lobbyState(room, player);
  const connected = new Map(room.players.map((p) => [p.id, p.connected]));
  const state = room.game.getStateFor(player.id, {
    code: room.code,
    yourId: player.id,
    hostId: room.hostId,
    isHost: room.hostId === player.id,
  });
  state.players = state.players.map((p) => ({
    ...p,
    connected: connected.has(p.id) ? connected.get(p.id) : false,
    isHost: p.id === room.hostId,
  }));
  return state;
}

function broadcast(room) {
  for (const p of room.players) {
    if (p.ws && p.ws.readyState === 1) {
      sendRaw(p.ws, { type: 'state', state: stateFor(room, p) });
    }
  }
}

function clearRoundTimer(room) {
  if (room.roundTimer) {
    clearTimeout(room.roundTimer);
    room.roundTimer = null;
  }
}

function cancelCleanup(room) {
  if (room.cleanupTimer) {
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
  }
}

function deleteRoom(room) {
  clearRoundTimer(room);
  cancelCleanup(room);
  rooms.delete(room.code);
}

/**
 * Joga sozinho por jogadores desconectados para a partida não travar.
 */
function autoKick(room) {
  const g = room.game;
  if (!g) return;
  let guard = 0;
  let changed = true;
  while (changed && guard++ < 500) {
    changed = false;
    if (g.phase === 'declaring') {
      for (const p of room.players) {
        if (!p.connected && g.declarations.has(p.id) && g.declarations.get(p.id) === null) {
          g.autoActionFor(p.id);
          changed = true;
          if (g.phase !== 'declaring') break;
        }
      }
    }
    if (g.phase === 'playing') {
      const turnPlayer = room.players.find((p) => p.id === g.turn);
      if (turnPlayer && !turnPlayer.connected) {
        const did = g.autoActionFor(turnPlayer.id);
        if (did) changed = true;
      }
    }
  }
}

/**
 * Depois de qualquer mudança de estado: resolve desconectados, agenda o fim de
 * rodada e envia o estado novo para todos.
 */
function afterGameChange(room) {
  const g = room.game;
  if (!g) {
    broadcast(room);
    return;
  }
  autoKick(room);
  if (g.phase === 'roundEnd') {
    if (!room.roundTimer) {
      room.roundTimer = setTimeout(() => {
        room.roundTimer = null;
        if (room.game === g && g.phase === 'roundEnd') {
          g.nextRound();
          afterGameChange(room);
        }
      }, ROUND_END_DELAY_MS);
    }
  } else {
    clearRoundTimer(room);
  }
  broadcast(room);
}

function scheduleReapIfEmpty(room) {
  if (room.players.some((p) => p.connected)) {
    cancelCleanup(room);
    return;
  }
  if (!room.game) {
    // Ninguém conectado e a partida nem começou: apaga na hora.
    deleteRoom(room);
    return;
  }
  if (!room.cleanupTimer) {
    room.cleanupTimer = setTimeout(() => {
      if (!room.players.some((p) => p.connected)) deleteRoom(room);
    }, ROOM_REAP_MS);
    room.cleanupTimer.unref?.();
  }
}

function ensureHost(room) {
  if (room.players.some((p) => p.id === room.hostId && p.connected)) return;
  const next = room.players.find((p) => p.connected) || room.players[0] || null;
  room.hostId = next ? next.id : null;
}

// ---------------------------------------------------------------- Ações

function handleCreate(client, msg) {
  detachFromRoom(client, { removeFromLobby: true, silent: true });
  const name = sanitizeName(msg.name);
  if (!name) return sendError(client, 'Digite seu nome.');
  const code = newCode();
  /** @type {Room} */
  const room = { code, players: [], hostId: null, game: null, roundTimer: null, cleanupTimer: null };
  const player = {
    id: crypto.randomUUID(),
    token: crypto.randomBytes(16).toString('hex'),
    name,
    ws: client.ws,
    connected: true,
  };
  room.players.push(player);
  room.hostId = player.id;
  rooms.set(code, room);
  client.roomCode = code;
  client.playerId = player.id;
  // Marca o socket atual (importante após reconexões).
  client.ws._client = client;
  sendRaw(client.ws, {
    type: 'joined',
    code,
    playerId: player.id,
    token: player.token,
    state: stateFor(room, player),
  });
  broadcast(room);
}

function handleJoin(client, msg) {
  const code = String(msg.code || '').trim().toUpperCase();
  if (!/^[A-Z]{4}$/.test(code)) return sendError(client, 'O código da sala tem 4 letras.');
  const room = rooms.get(code);
  if (!room) return sendError(client, 'Sala não encontrada. Confira o código.');
  const token = msg.token ? String(msg.token) : null;

  // Reconexão a uma cadeira já existente.
  const existing = token ? room.players.find((p) => p.token === token) : null;
  if (existing) {
    detachFromRoom(client, { removeFromLobby: false, silent: true });
    if (existing.ws && existing.ws !== client.ws) {
      const old = existing.ws;
      existing.ws = null;
      try { old.close(); } catch { /* ignora */ }
    }
    existing.ws = client.ws;
    existing.connected = true;
    client.roomCode = code;
    client.playerId = existing.id;
    cancelCleanup(room);
    ensureHost(room);
    sendRaw(client.ws, {
      type: 'joined',
      code,
      playerId: existing.id,
      token: existing.token,
      state: stateFor(room, existing),
    });
    if (room.game) afterGameChange(room);
    else broadcast(room);
    return;
  }

  // Partida terminada: a sala volta para o lobby para aceitar novos jogadores.
  if (room.game && room.game.phase === 'gameover') {
    clearRoundTimer(room);
    room.game = null;
  }
  if (room.game) return sendError(client, 'A partida já está em andamento. Entre quando ela acabar.');

  const name = sanitizeName(msg.name);
  if (!name) return sendError(client, 'Digite seu nome.');
  if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    return sendError(client, 'Esse nome já está na sala. Escolha outro.');
  }
  if (room.players.filter((p) => p.connected).length >= MAX_PLAYERS) {
    return sendError(client, `A sala está cheia (máximo de ${MAX_PLAYERS} jogadores).`);
  }

  detachFromRoom(client, { removeFromLobby: true, silent: true });
  const player = {
    id: crypto.randomUUID(),
    token: crypto.randomBytes(16).toString('hex'),
    name,
    ws: client.ws,
    connected: true,
  };
  room.players.push(player);
  if (!room.hostId) room.hostId = player.id;
  cancelCleanup(room);
  client.roomCode = code;
  client.playerId = player.id;
  sendRaw(client.ws, {
    type: 'joined',
    code,
    playerId: player.id,
    token: player.token,
    state: stateFor(room, player),
  });
  broadcast(room);
}

function handleStart(client) {
  const { room, player } = getRoomAndPlayer(client);
  if (!room || !player) return sendError(client, 'Você não está em uma sala.');
  if (room.game) return sendError(client, 'A partida já começou.');
  if (room.hostId !== player.id) return sendError(client, 'Só o anfitrião pode iniciar a partida.');
  // Quem caiu no lobby sai antes de começar.
  room.players = room.players.filter((p) => p.connected);
  ensureHost(room);
  if (room.players.length < MIN_PLAYERS) {
    return sendError(client, `São necessários pelo menos ${MIN_PLAYERS} jogadores conectados.`);
  }
  room.game = new Game(room.players.map((p) => ({ id: p.id, name: p.name })));
  room.game.start();
  afterGameChange(room);
}

function handleDeclare(client, msg) {
  const { room, player } = getRoomAndPlayer(client);
  if (!room || !player || !room.game) return sendError(client, 'Você não está em uma partida.');
  if (player.ws !== client.ws) return; // socket antigo
  room.game.declare(player.id, msg.count);
  afterGameChange(room);
}

function handlePlay(client, msg) {
  const { room, player } = getRoomAndPlayer(client);
  if (!room || !player || !room.game) return sendError(client, 'Você não está em uma partida.');
  if (player.ws !== client.ws) return;
  room.game.playCard(player.id, String(msg.cardId || ''));
  afterGameChange(room);
}

function handleNextRound(client) {
  const { room, player } = getRoomAndPlayer(client);
  if (!room || !player || !room.game) return;
  if (room.game.phase !== 'roundEnd') return;
  clearRoundTimer(room);
  room.game.nextRound();
  afterGameChange(room);
}

function handleRematch(client) {
  const { room, player } = getRoomAndPlayer(client);
  if (!room || !player || !room.game) return;
  if (room.game.phase !== 'gameover') return sendError(client, 'A partida ainda está em andamento.');
  clearRoundTimer(room);
  room.game = null;
  for (const p of room.players) if (!p.connected) p.connected = false;
  ensureHost(room);
  broadcast(room);
}

function handleLeave(client) {
  detachFromRoom(client, { removeFromLobby: true, silent: true });
  sendRaw(client.ws, { type: 'left' });
}

/**
 * Tira o jogador da sala atual.
 * - No lobby: remove o jogador da lista (se pedido) e transfere o anfitrião.
 * - Em partida: mantém a cadeira para reconexão; o servidor joga por ele.
 * - Fora do lobby (partida em andamento), marcar como desconectado permite voltar com o token.
 */
function detachFromRoom(client, { removeFromLobby = true, silent = false } = {}) {
  const room = rooms.get(client.roomCode);
  if (!room) {
    client.roomCode = null;
    client.playerId = null;
    return;
  }
  const player = room.players.find((p) => p.id === client.playerId);
  client.roomCode = null;
  client.playerId = null;
  if (!player) return;
  if (player.ws !== client.ws) return; // já reconectou em outro socket
  player.ws = null;
  player.connected = false;

  if (!room.game) {
    if (removeFromLobby) {
      room.players = room.players.filter((p) => p.id !== player.id);
    }
    ensureHost(room);
    if (room.players.length === 0) {
      deleteRoom(room);
      return;
    }
    scheduleReapIfEmpty(room);
    if (!silent) broadcast(room);
    return;
  }

  ensureHost(room);
  afterGameChange(room);
  scheduleReapIfEmpty(room);
}

function handleClose(client) {
  const room = rooms.get(client.roomCode);
  if (!room) return;
  const player = room.players.find((p) => p.id === client.playerId);
  if (!player || player.ws !== client.ws) return;
  player.ws = null;
  player.connected = false;

  if (!room.game) {
    // No lobby, quem fecha a página sai da sala.
    room.players = room.players.filter((p) => p.id !== player.id);
    ensureHost(room);
    client.roomCode = null;
    client.playerId = null;
    if (room.players.length === 0) {
      deleteRoom(room);
      return;
    }
    scheduleReapIfEmpty(room);
    broadcast(room);
    return;
  }

  // Em partida, a cadeira fica guardada para reconexão. O servidor joga por ele.
  ensureHost(room);
  afterGameChange(room);
  scheduleReapIfEmpty(room);
}

// ---------------------------------------------------------------- WebSocket

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

function route(client, msg) {
  if (!msg || typeof msg.type !== 'string') return;
  switch (msg.type) {
    case 'create': return handleCreate(client, msg);
    case 'join': return handleJoin(client, msg);
    case 'start': return handleStart(client);
    case 'declare': return handleDeclare(client, msg);
    case 'play': return handlePlay(client, msg);
    case 'next': return handleNextRound(client);
    case 'rematch': return handleRematch(client);
    case 'leave': return handleLeave(client);
    default: return;
  }
}

wss.on('connection', (ws) => {
  const client = { ws, roomCode: null, playerId: null };
  ws._client = client;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    try {
      route(client, msg);
    } catch (err) {
      sendError(client, err && err.message ? err.message : 'Não foi possível fazer essa jogada.');
    }
  });
  ws.on('close', () => {
    try { handleClose(client); } catch (err) { console.error('Erro ao fechar conexão:', err); }
  });
  ws.on('error', () => {});
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      try { ws.terminate(); } catch { /* ignora */ }
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* ignora */ }
  }
}, 30000);
heartbeat.unref?.();

server.listen(PORT, HOST, () => {
  console.log(`Baralho rodando em http://${HOST}:${PORT}`);
});

module.exports = { server, wss, rooms, PORT, HOST };
