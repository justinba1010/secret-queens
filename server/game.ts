import type { WebSocket } from 'ws';
import type { Color, GameRecord, GameResult, Role, ServerMsg, TimeControl, View } from '../shared/protocol.ts';
import { createRules, type MoveInput, type RulesEngine } from './rules/index.ts';
import * as store from './store.ts';

const FLAG_GRACE_MS = 200;

const opponent = (c: Color): Color => (c === 'white' ? 'black' : 'white');

export class Game {
  record: GameRecord;
  rules: RulesEngine;
  sockets = new Map<WebSocket, Role>();
  flagTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(record: GameRecord) {
    this.record = record;
    this.rules = createRules(record);
  }

  static create(opts: {
    id: string;
    token: string;
    name: string;
    variant: string;
    timeControl: TimeControl;
    open: boolean;
  }): Game {
    const record: GameRecord = {
      id: opts.id,
      variant: opts.variant,
      timeControl: opts.timeControl,
      open: opts.open,
      players: { white: null, black: null },
      status: 'waiting',
      moves: [],
      clocks: { white: opts.timeControl.initial, black: opts.timeControl.initial },
      turnStartedAt: null,
      drawOffer: null,
      result: null,
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      hidden: {},
    };
    record.players[Math.random() < 0.5 ? 'white' : 'black'] = { token: opts.token, name: opts.name };
    const game = new Game(record);
    game.save();
    return game;
  }

  roleFor(token: string): Color | null {
    if (this.record.players.white?.token === token) return 'white';
    if (this.record.players.black?.token === token) return 'black';
    return null;
  }

  // Server assigns the role: resume a seat, take the empty seat of a waiting
  // game, or spectate.
  join(token: string, name: string): Role {
    const existing = this.roleFor(token);
    if (existing) {
      const seat = this.record.players[existing];
      if (seat && name && seat.name !== name) {
        seat.name = name; // renamed since last visit
        this.save();
      }
      return existing;
    }
    if (this.record.status === 'waiting') {
      const seat: Color = this.record.players.white ? 'black' : 'white';
      this.record.players[seat] = { token, name };
      if (this.rules.setupFor('white') || this.rules.setupFor('black')) {
        this.record.status = 'setup'; // clocks stay untouched until picks are in
        this.save();
      } else {
        this.activate();
      }
      return seat;
    }
    return 'spectator';
  }

  activate(): void {
    this.record.status = 'active';
    this.record.startedAt = Date.now();
    this.record.turnStartedAt = Date.now();
    this.armFlagTimer();
    this.save();
  }

  setup(ws: WebSocket, role: Color, square: string): void {
    if (this.record.status !== 'setup') return this.error(ws, 'not in setup');
    const res = this.rules.applySetup(role, String(square));
    if (!res.ok) return this.error(ws, res.error);
    if (res.ready) this.activate();
    else this.save();
    this.broadcast();
  }

  remainingMs(color: Color): number {
    const r = this.record;
    if (r.status === 'active' && this.rules.turn() === color) {
      return r.clocks[color] - (Date.now() - (r.turnStartedAt ?? Date.now()));
    }
    return r.clocks[color];
  }

  move(ws: WebSocket, role: Color, input: MoveInput): void {
    const r = this.record;
    if (r.status !== 'active') return this.error(ws, 'game is not active');
    if (this.rules.turn() !== role) return this.error(ws, 'not your turn');

    const now = Date.now();
    const elapsed = now - (r.turnStartedAt ?? now);
    if (r.clocks[role] - elapsed <= 0) return this.checkFlag();

    const res = this.rules.applyMove(role, input);
    if (!res.ok) return this.error(ws, res.error);

    r.clocks[role] += r.timeControl.increment - elapsed;
    r.turnStartedAt = now;
    r.drawOffer = null;
    r.moves.push({
      san: res.san,
      displaySan: res.displaySan,
      uci: res.uci,
      fenAfter: res.fenAfter,
      clockAfterMs: r.clocks[role],
      at: now,
    });

    if (res.over) return this.finish(res.over);
    this.armFlagTimer();
    this.save();
    this.broadcast();
  }

  resign(role: Color): void {
    if (this.record.status !== 'active') return;
    this.finish({ winner: opponent(role), reason: 'resign' });
  }

  offerDraw(role: Color): void {
    const r = this.record;
    if (r.status !== 'active' || r.drawOffer) return;
    r.drawOffer = role;
    this.save();
    this.broadcast();
  }

  acceptDraw(role: Color): void {
    const r = this.record;
    if (r.status !== 'active' || r.drawOffer !== opponent(role)) return;
    this.finish({ winner: null, reason: 'draw-agreed' });
  }

  declineDraw(role: Color): void {
    const r = this.record;
    if (r.status !== 'active' || r.drawOffer !== opponent(role)) return;
    r.drawOffer = null;
    this.save();
    this.broadcast();
  }

  finish(result: GameResult): void {
    if (this.flagTimer) clearTimeout(this.flagTimer);
    const r = this.record;
    r.status = 'finished';
    r.finishedAt = Date.now();
    r.result = result;
    r.drawOffer = null;
    this.save();
    this.broadcast();
  }

  // The timeout is only a wake-up call; timestamps are the authority.
  armFlagTimer(): void {
    if (this.flagTimer) clearTimeout(this.flagTimer);
    if (this.record.status !== 'active') return;
    const remaining = this.remainingMs(this.rules.turn());
    this.flagTimer = setTimeout(() => this.checkFlag(), remaining + FLAG_GRACE_MS);
  }

  checkFlag(): void {
    if (this.record.status !== 'active') return;
    const turn = this.rules.turn();
    if (this.remainingMs(turn) <= 0) {
      this.record.clocks[turn] = 0;
      this.finish({ winner: opponent(turn), reason: 'flag' });
    } else {
      this.armFlagTimer();
    }
  }

  isConnected(color: Color): boolean {
    for (const role of this.sockets.values()) if (role === color) return true;
    return false;
  }

  buildView(role: Role): View {
    const r = this.record;
    const { fen, check, variantView } = this.rules.viewFor(role);
    const turn = this.rules.turn();
    const last = r.moves.at(-1);
    const seated = role === 'white' || role === 'black';
    return {
      gameId: r.id,
      variant: r.variant,
      status: r.status,
      you: role,
      turn,
      fen,
      check,
      lastMove: last ? [last.uci.slice(0, 2), last.uci.slice(2, 4)] : null,
      dests: r.status === 'active' && turn === role ? this.rules.dests(turn) : null,
      moves: this.rules.movesFor(role),
      players: { white: r.players.white?.name ?? null, black: r.players.black?.name ?? null },
      setup:
        r.status === 'setup'
          ? {
              youPicked: seated ? this.rules.setupFor(role as Color) === null : false,
              opponentPicked: seated ? this.rules.setupFor(role === 'white' ? 'black' : 'white') === null : false,
              selectable: seated ? (this.rules.setupFor(role as Color)?.selectable ?? []) : [],
            }
          : null,
      variantView: variantView ?? null,
      clocks: {
        white: this.remainingMs('white'),
        black: this.remainingMs('black'),
        running: r.status === 'active' ? turn : null,
        serverNow: Date.now(),
      },
      drawOffer: r.drawOffer,
      connected: { white: this.isConnected('white'), black: this.isConnected('black') },
      result: r.result,
      timeControl: r.timeControl,
    };
  }

  broadcast(): void {
    for (const [ws, role] of this.sockets) {
      this.send(ws, { t: 'state', view: this.buildView(role) });
    }
  }

  error(ws: WebSocket, msg: string): void {
    this.send(ws, { t: 'error', msg });
    this.send(ws, { t: 'state', view: this.buildView(this.sockets.get(ws) ?? 'spectator') });
  }

  send(ws: WebSocket, msg: ServerMsg): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  save(): void {
    store.save(this.record);
  }
}
