import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMsg, Color, GameSummary, LiveGame, ServerMsg, TimeControl } from '../shared/protocol.ts';
import { Game } from './game.ts';
import * as store from './store.ts';
import { createRules, replayExtras, VARIANTS } from './rules/index.ts';

const DIST = path.join(import.meta.dirname, '..', 'dist');
const PORT = Number(process.env.PORT) || 3000;
const STALE_WAITING_MS = 24 * 3600 * 1000;

const games = new Map<string, Game>(); // live registry
const lobbySockets = new Set<WebSocket>();

// --- boot: rehydrate unfinished games, drop stale waiting ones ---------------

for (const record of store.loadAll()) {
  if (record.status === 'finished') continue;
  if (record.status !== 'active' && Date.now() - record.createdAt > STALE_WAITING_MS) {
    store.remove(record.id);
    continue;
  }
  const game = new Game(record);
  if (record.status === 'active') {
    record.turnStartedAt = Date.now(); // downtime forgiven
    game.armFlagTimer();
  }
  games.set(record.id, game);
}

setInterval(() => {
  for (const [id, game] of games) {
    const r = game.record;
    const stale = r.status === 'waiting' || r.status === 'setup';
    if (stale && Date.now() - r.createdAt > STALE_WAITING_MS && game.sockets.size === 0) {
      games.delete(id);
      store.remove(id);
    }
  }
  broadcastLobby();
}, 3600 * 1000);

// --- http ---------------------------------------------------------------------

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const p = new URL(req.url ?? '/', 'http://localhost').pathname;
  let m;
  if (p === '/api/games') return sendJson(res, finishedSummaries());
  if (p === '/api/live') return sendJson(res, liveSummaries());
  if ((m = p.match(/^\/api\/games\/([\w-]+)\/pgn$/))) return sendPgn(res, m[1]!);
  if ((m = p.match(/^\/api\/games\/([\w-]+)$/))) return sendGame(res, m[1]!);
  serveStatic(res, p === '/' ? '/index.html' : p);
});

function sendJson(res: http.ServerResponse, data: unknown, status = 200): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
}

function getRecord(id: string) {
  return games.get(id)?.record ?? store.load(id);
}

function finishedSummaries(): GameSummary[] {
  return store
    .loadAll()
    .filter((r) => r.status === 'finished')
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
    .map((r) => ({
      id: r.id,
      variant: r.variant,
      players: { white: r.players.white?.name ?? '?', black: r.players.black?.name ?? '?' },
      timeControl: r.timeControl,
      moveCount: r.moves.length,
      result: r.result,
      finishedAt: r.finishedAt ?? 0,
    }));
}

// Both record and PGN endpoints are finished-games-only: live records hold
// TRUE fens/sans, which would leak hidden-variant information.
function liveSummaries(): LiveGame[] {
  const out: LiveGame[] = [];
  for (const game of games.values()) {
    const r = game.record;
    if (r.status !== 'active') continue;
    out.push({
      id: r.id,
      variant: r.variant,
      players: { white: r.players.white?.name ?? '?', black: r.players.black?.name ?? '?' },
      timeControl: r.timeControl,
      moveCount: r.moves.length,
      startedAt: r.startedAt ?? 0,
    });
  }
  out.sort((a, b) => b.startedAt - a.startedAt);
  return out;
}

function sendGame(res: http.ServerResponse, id: string): void {
  const record = getRecord(id);
  if (!record || record.status !== 'finished') return sendJson(res, { error: 'not found' }, 404);
  sendJson(res, { ...store.sanitize(record), startFen: createRules(record).startFen(), ...replayExtras(record) });
}

function resultString(result: { winner: Color | null } | null): string {
  if (!result) return '*';
  if (result.winner === 'white') return '1-0';
  if (result.winner === 'black') return '0-1';
  return '1/2-1/2';
}

function sendPgn(res: http.ServerResponse, id: string): void {
  const record = getRecord(id);
  if (!record || record.status !== 'finished') return sendJson(res, { error: 'not found' }, 404);
  const pgn = createRules(record).pgn({
    Event: 'Casual game',
    Date: new Date(record.createdAt).toISOString().slice(0, 10).replaceAll('-', '.'),
    White: record.players.white?.name ?? '?',
    Black: record.players.black?.name ?? '?',
    Result: resultString(record.result),
  });
  res.writeHead(200, {
    'content-type': 'application/x-chess-pgn',
    'content-disposition': `attachment; filename="${id}.pgn"`,
  });
  res.end(pgn);
}

function serveStatic(res: http.ServerResponse, urlPath: string): void {
  const file = path.normalize(path.join(DIST, urlPath));
  if (!file.startsWith(DIST)) return notFound(res);
  fs.readFile(file, (err, data) => {
    if (err) return notFound(res);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  });
}

function notFound(res: http.ServerResponse): void {
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('not found (in dev, use the vite server: npm run dev)');
}

// --- websocket ------------------------------------------------------------------

const wss = new WebSocketServer({ server, path: '/ws' });

interface Ctx {
  token: string | null;
  game: Game | null;
}

wss.on('connection', (ws) => {
  const ctx: Ctx = { token: null, game: null };

  ws.on('message', (data) => {
    let msg: ClientMsg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    try {
      handle(ws, ctx, msg);
    } catch (err) {
      console.error(err);
      send(ws, { t: 'error', msg: 'server error' });
    }
  });

  ws.on('close', () => {
    lobbySockets.delete(ws);
    if (ctx.game) {
      ctx.game.sockets.delete(ws);
      ctx.game.broadcast();
    }
  });
});

function send(ws: WebSocket, msg: ServerMsg): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function cleanName(name: unknown): string {
  const clean = String(name ?? '')
    .replace(/[^\p{L}\p{N}\p{P} ]/gu, '')
    .trim()
    .slice(0, 20);
  return clean || 'Anonymous';
}

function validTimeControl(tc: unknown): TimeControl | null {
  const { initial, increment } = (tc ?? {}) as Record<string, unknown>;
  const init = Number(initial);
  const inc = Number(increment);
  if (!Number.isFinite(init) || init < 1000 || init > 2 * 3600 * 1000) return null;
  if (!Number.isFinite(inc) || inc < 0 || inc > 60 * 1000) return null;
  return { initial: Math.round(init), increment: Math.round(inc) };
}

// Live if we have it, else rehydrate from disk (spectating/reviewing old games).
function getGame(id: unknown): Game | null {
  const key = String(id);
  const live = games.get(key);
  if (live) return live;
  const record = store.load(key);
  if (!record) return null;
  const game = new Game(record);
  games.set(record.id, game);
  return game;
}

function lobbyMsg(): ServerMsg {
  const open = [];
  for (const game of games.values()) {
    const r = game.record;
    if (r.status === 'waiting' && r.open) {
      const creator = r.players.white ?? r.players.black;
      open.push({
        id: r.id,
        name: creator?.name ?? '?',
        variant: r.variant,
        timeControl: r.timeControl,
        createdAt: r.createdAt,
      });
    }
  }
  open.sort((a, b) => b.createdAt - a.createdAt);
  return { t: 'lobby', games: open };
}

function broadcastLobby(): void {
  for (const ws of lobbySockets) send(ws, lobbyMsg());
}

function handle(ws: WebSocket, ctx: Ctx, msg: ClientMsg): void {
  switch (msg.t) {
    case 'create': {
      const timeControl = validTimeControl(msg.timeControl);
      if (!timeControl) return send(ws, { t: 'error', msg: 'bad time control' });
      if (typeof msg.token !== 'string' || !msg.token) return send(ws, { t: 'error', msg: 'missing token' });
      const id = crypto.randomBytes(6).toString('base64url');
      const variant = VARIANTS.includes(msg.variant) ? msg.variant : 'standard';
      const game = Game.create({ id, token: msg.token, name: cleanName(msg.name), variant, timeControl, open: !!msg.open });
      games.set(id, game);
      send(ws, { t: 'created', gameId: id });
      if (game.record.open) broadcastLobby();
      break;
    }

    case 'join': {
      if (typeof msg.token !== 'string' || !msg.token) return send(ws, { t: 'error', msg: 'missing token' });
      const game = getGame(msg.gameId);
      if (!game) return send(ws, { t: 'error', msg: 'game not found' });
      ctx.token = msg.token;
      if (ctx.game && ctx.game !== game) ctx.game.sockets.delete(ws);
      const wasWaiting = game.record.status === 'waiting';
      const role = game.join(ctx.token, cleanName(msg.name));
      ctx.game = game;
      game.sockets.set(ws, role);
      game.broadcast();
      if (wasWaiting && game.record.status !== 'waiting' && game.record.open) broadcastLobby();
      break;
    }

    case 'lobby':
      lobbySockets.add(ws);
      send(ws, lobbyMsg());
      break;

    default: {
      const game = ctx.game;
      if (!game) return;
      const role = game.sockets.get(ws);
      if (role !== 'white' && role !== 'black') return send(ws, { t: 'error', msg: 'spectators cannot do that' });
      if (msg.t === 'move') game.move(ws, role, { from: String(msg.from), to: String(msg.to), promotion: msg.promotion });
      else if (msg.t === 'setup') game.setup(ws, role, msg.square);
      else if (msg.t === 'resign') game.resign(role);
      else if (msg.t === 'drawOffer') game.offerDraw(role);
      else if (msg.t === 'drawAccept') game.acceptDraw(role);
      else if (msg.t === 'drawDecline') game.declineDraw(role);
    }
  }
}

server.listen(PORT, () => console.log(`chess server on http://localhost:${PORT}`));
