// End-to-end smoke test against a running server (npm run dev or start).
// Creates a game, joins with a second token, plays Scholar's Mate, and checks
// the finished record on disk plus the HTTP endpoints.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type { ClientMsg, ServerMsg, View } from '../shared/protocol.ts';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const WS = BASE.replace('http', 'ws') + '/ws';

class Client {
  ws = new WebSocket(WS);
  queue: ServerMsg[] = [];
  waiters: ((msg: ServerMsg) => void)[] = [];

  token: string;

  constructor(token: string) {
    this.token = token;
    this.ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as ServerMsg;
      const waiter = this.waiters.shift();
      if (waiter) waiter(msg);
      else this.queue.push(msg);
    });
  }

  open(): Promise<void> {
    return new Promise((r) => this.ws.on('open', () => r()));
  }

  send(msg: ClientMsg): void {
    this.ws.send(JSON.stringify(msg));
  }

  next(): Promise<ServerMsg> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((r) => this.waiters.push(r));
  }

  async nextState(): Promise<View> {
    for (;;) {
      const msg = await this.next();
      if (msg.t === 'state') return msg.view;
      if (msg.t === 'error') throw new Error(`server error: ${msg.msg}`);
    }
  }
}

const a = new Client('smoke-a-' + Math.random());
const b = new Client('smoke-b-' + Math.random());
await Promise.all([a.open(), b.open()]);

a.send({
  t: 'create',
  token: a.token,
  name: 'Alice',
  variant: 'standard',
  timeControl: { initial: 300000, increment: 0 },
  open: false,
});
const created = await a.next();
assert(created.t === 'created', `expected created, got ${created.t}`);
const gameId = created.gameId;

a.send({ t: 'join', token: a.token, name: 'Alice', gameId });
let viewA = await a.nextState();
assert.equal(viewA.status, 'waiting');

b.send({ t: 'join', token: b.token, name: 'Bob', gameId });
let viewB = await b.nextState();
viewA = await a.nextState();
assert.equal(viewB.status, 'active');
assert.notEqual(viewA.you, viewB.you);

// Scholar's mate: 1.e4 e5 2.Bc4 Nc6 3.Qh5 Nf6 4.Qxf7#
const white = viewA.you === 'white' ? a : b;
const black = white === a ? b : a;
const moves: [string, string][] = [
  ['e2', 'e4'], ['e7', 'e5'],
  ['f1', 'c4'], ['b8', 'c6'],
  ['d1', 'h5'], ['g8', 'f6'],
  ['h5', 'f7'],
];
let final: View | null = null;
for (const [i, [from, to]] of moves.entries()) {
  const mover = i % 2 === 0 ? white : black;
  mover.send({ t: 'move', from, to });
  final = await white.nextState();
  await black.nextState();
}

assert(final, 'no final state');
assert.equal(final.status, 'finished');
assert.equal(final.result?.reason, 'checkmate');
assert.equal(final.result?.winner, 'white');
assert.equal(final.moves.at(-1), 'Qxf7#');

// disk record
const record = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'games', gameId + '.json'), 'utf8'));
assert.equal(record.status, 'finished');
assert.equal(record.moves.length, 7);
assert(record.players.white.token, 'tokens should be on disk');
assert.deepEqual(record.hidden, {});

// HTTP endpoints
const summaries = (await (await fetch(`${BASE}/api/games`)).json()) as { id: string }[];
assert(summaries.some((s) => s.id === gameId), 'game missing from /api/games');

const sanitized = (await (await fetch(`${BASE}/api/games/${gameId}`)).json()) as Record<string, unknown>;
assert(!JSON.stringify(sanitized).includes('token'), 'tokens must not leak');
assert.equal(sanitized.hidden, undefined, 'hidden must not leak');
const names = Object.values(sanitized.players as Record<string, { name: string }>).map((p) => p.name);
assert.deepEqual(names.sort(), ['Alice', 'Bob'], 'names must be public');

const pgn = await (await fetch(`${BASE}/api/games/${gameId}/pgn`)).text();
assert(pgn.includes('Qxf7#'), 'pgn missing moves');
assert(pgn.includes('1-0'), 'pgn missing result');

console.log(`smoke ok — game ${gameId}: ${final.moves.join(' ')} (${pgn.trim().split('\n').at(-1)})`);
a.ws.close();
b.ws.close();

// ============================ Secret Queens ================================

const c1 = new Client('sq-a-' + Math.random());
const c2 = new Client('sq-b-' + Math.random());
await Promise.all([c1.open(), c2.open()]);

c1.send({
  t: 'create',
  token: c1.token,
  name: 'Carol',
  variant: 'secret-queens',
  timeControl: { initial: 300000, increment: 0 },
  open: false,
});
const created2 = await c1.next();
assert(created2.t === 'created');
const sqId = created2.gameId;

c1.send({ t: 'join', token: c1.token, name: 'Carol', gameId: sqId });
let v1 = await c1.nextState();
assert.equal(v1.status, 'waiting');

c2.send({ t: 'join', token: c2.token, name: 'Dan', gameId: sqId });
const v2 = await c2.nextState();
v1 = await c1.nextState();
assert.equal(v1.status, 'setup');

const white2 = v1.you === 'white' ? c1 : c2;
const black2 = white2 === c1 ? c2 : c1;
const whiteView = white2 === c1 ? v1 : v2;
assert.equal(whiteView.setup?.selectable.length, 8, 'white can pick any of 8 pawns');
assert(whiteView.setup!.selectable.includes('d2'));

// picks: white d2, black e7 — clocks must not run until both are in
white2.send({ t: 'setup', square: 'd2' });
let wv = await white2.nextState();
let bv = await black2.nextState();
assert.equal(wv.status, 'setup');
assert.equal(wv.setup?.youPicked, true);
assert.equal(wv.variantView?.badge, 'd2');
assert.equal(bv.variantView?.badge, null, 'opponent must not see the pick');

black2.send({ t: 'setup', square: 'e7' });
wv = await white2.nextState();
bv = await black2.nextState();
assert.equal(wv.status, 'active');
assert.equal(bv.variantView?.badge, 'e7');

const board = (fen: string) => fen.split(' ')[0]!;
const count = (fen: string, ch: string) => (board(fen).match(new RegExp(ch, 'g')) ?? []).length;

// hidden queen double push: looks exactly like a pawn move
white2.send({ t: 'move', from: 'd2', to: 'd4' });
wv = await white2.nextState();
bv = await black2.nextState();
assert.equal(wv.fen, bv.fen, 'both players see the same public fiction');
assert.equal(count(bv.fen, 'Q'), 1, 'hidden white queen must render as a pawn');
assert.equal(wv.variantView?.badge, 'd4', 'badge follows the queen');
assert.deepEqual(bv.variantView?.revealed, { white: null, black: null });
assert.equal(bv.moves.at(-1), 'd4', 'displaySan must be pawn-style, not Qd4');

// black's hidden queen advances quietly too
black2.send({ t: 'move', from: 'e7', to: 'e6' });
wv = await white2.nextState();
bv = await black2.nextState();
assert.equal(count(wv.fen, 'q'), 1, 'hidden black queen must render as a pawn');
assert.equal(wv.moves.at(-1), 'e6');

// sideways — a move no pawn could make: reveal
white2.send({ t: 'move', from: 'd4', to: 'a4' });
wv = await white2.nextState();
bv = await black2.nextState();
assert.equal(count(bv.fen, 'Q'), 2, 'revealed queen now visible to opponent');
assert.equal(bv.variantView?.revealed.white, 'a4');
assert.equal(bv.moves.at(-1), 'Qa4', 'revealed move uses real SAN');
assert.equal(count(bv.fen, 'q'), 1, 'black queen still hidden');

// live records must not be fetchable (they contain true fens/sans)
assert.equal((await fetch(`${BASE}/api/games/${sqId}`)).status, 404, 'live record must 404');
assert.equal((await fetch(`${BASE}/api/games/${sqId}/pgn`)).status, 404, 'live pgn must 404');

white2.send({ t: 'resign' });
wv = await white2.nextState();
assert.equal(wv.status, 'finished');
assert.equal(wv.result?.winner, 'black');
assert.equal(count(wv.fen, 'q'), 2, 'finished game discloses everything');

const sqRecord = (await (await fetch(`${BASE}/api/games/${sqId}`)).json()) as {
  startFen: string;
  moves: { san: string; displaySan: string }[];
};
assert.equal(sqRecord.moves[0]!.san, 'Qd4', 'true san stored');
assert.equal(sqRecord.moves[0]!.displaySan, 'd4', 'masked san stored');
assert(sqRecord.startFen.includes('PPPQPPPP'), 'startFen has white queen on d2');
assert(sqRecord.startFen.includes('ppppqppp'), 'startFen has black queen on e7');

const sqPgn = await (await fetch(`${BASE}/api/games/${sqId}/pgn`)).text();
assert(sqPgn.includes('[SetUp "1"]') && sqPgn.includes('[FEN "'), 'pgn needs SetUp/FEN headers');
assert(sqPgn.includes('[Variant "Secret Queen"]'), 'pgn needs Variant header');
assert(sqPgn.includes('Qd4'), 'pgn uses true sans');

console.log(`smoke ok — secret queens game ${sqId}: ${wv.moves.join(' ')} (0-1 by resignation)`);
c1.ws.close();
c2.ws.close();

// --- auto-reveal: hidden queen's powers restrict the opponent's legal moves ---
// Black's secret queen on e7 slides to e6. After 1.e4 e6* 2.d4 d5, white's
// exd5 LOOKS legal (pawn view) but would expose the e1 king to the hidden
// queen down the open e-file — the difference must auto-reveal her.

const c3 = new Client('sq3-a-' + Math.random());
const c4 = new Client('sq3-b-' + Math.random());
await Promise.all([c3.open(), c4.open()]);

c3.send({
  t: 'create',
  token: c3.token,
  name: 'Erin',
  variant: 'secret-queens',
  timeControl: { initial: 300000, increment: 0 },
  open: false,
});
const created3 = await c3.next();
assert(created3.t === 'created');

c3.send({ t: 'join', token: c3.token, name: 'Erin', gameId: created3.gameId });
await c3.nextState();
c4.send({ t: 'join', token: c4.token, name: 'Frank', gameId: created3.gameId });
const v4 = await c4.nextState();
const v3 = await c3.nextState();

const white3 = v3.you === 'white' ? c3 : c4;
const black3 = white3 === c3 ? c4 : c3;
white3.send({ t: 'setup', square: 'h2' }); // decoy in the corner
await Promise.all([white3.nextState(), black3.nextState()]);
black3.send({ t: 'setup', square: 'e7' });
await Promise.all([white3.nextState(), black3.nextState()]);

const play = async (mover: Client, from: string, to: string) => {
  mover.send({ t: 'move', from, to });
  const [w, b] = await Promise.all([white3.nextState(), black3.nextState()]);
  return { w, b };
};

await play(white3, 'e2', 'e4');
let r = await play(black3, 'e7', 'e6'); // hidden queen advances; e4 pawn now secretly pinned
assert.equal(r.w.variantView?.revealed.black, null, 'quiet push must stay hidden');
await play(white3, 'd2', 'd4');
r = await play(black3, 'd7', 'd5'); // now exd5 differs between true and pawn view

assert.equal(r.w.variantView?.revealed.black, 'e6', 'queen must auto-reveal when her pin bites');
assert.equal(count(r.w.fen, 'q'), 2, 'revealed queen visible on the board');
assert.deepEqual(r.w.dests?.['e4'], ['e5'], 'exd5 must be gone from dests — pawn is pinned');

console.log(`smoke ok — auto-reveal game ${created3.gameId}: pin revealed the queen without her moving`);
c3.ws.close();
c4.ws.close();
