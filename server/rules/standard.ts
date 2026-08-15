import { Chess, DEFAULT_POSITION } from 'chess.js';
import type { Color, Dests, GameRecord, GameResult } from '../../shared/protocol.ts';
import type { MoveInput, RulesEngine } from './index.ts';

const COLOR: Record<'w' | 'b', Color> = { w: 'white', b: 'black' };
const PROMOTIONS = ['q', 'r', 'b', 'n'];

export function createStandardRules(record: GameRecord): RulesEngine {
  const chess = new Chess();
  for (const m of record.moves) chess.move(m.san);

  const gameOver = (): GameResult | null => {
    if (chess.isCheckmate()) return { winner: chess.turn() === 'w' ? 'black' : 'white', reason: 'checkmate' };
    if (chess.isStalemate()) return { winner: null, reason: 'stalemate' };
    if (chess.isInsufficientMaterial()) return { winner: null, reason: 'insufficient' };
    if (chess.isThreefoldRepetition()) return { winner: null, reason: 'threefold' };
    if (chess.isDraw()) return { winner: null, reason: 'fifty-move' };
    return null;
  };

  return {
    turn: () => COLOR[chess.turn()],

    setupFor: () => null,
    applySetup: () => ({ ok: false, error: 'standard chess has no setup phase' }),
    movesFor: () => record.moves.map((m) => m.san),

    applyMove(color: Color, { from, to, promotion }: MoveInput) {
      if (COLOR[chess.turn()] !== color) return { ok: false, error: 'not your turn' };
      try {
        const move = chess.move({
          from: String(from),
          to: String(to),
          promotion: promotion && PROMOTIONS.includes(promotion) ? promotion : undefined,
        });
        return {
          ok: true,
          san: move.san,
          displaySan: move.san,
          uci: move.from + move.to + (move.promotion ?? ''),
          fenAfter: chess.fen(),
          over: gameOver(),
        };
      } catch {
        return { ok: false, error: 'illegal move' };
      }
    },

    dests(color: Color) {
      if (COLOR[chess.turn()] !== color || chess.isGameOver()) return {};
      const dests: Dests = {};
      for (const m of chess.moves({ verbose: true })) {
        const targets = (dests[m.from] ??= []);
        if (!targets.includes(m.to)) targets.push(m.to);
      }
      return dests;
    },

    // Standard chess: everyone sees the same board. Variants differ per role.
    viewFor() {
      return { fen: chess.fen(), check: chess.inCheck() };
    },

    result: gameOver,

    pgn(headers = {}) {
      const c = new Chess();
      for (const [k, v] of Object.entries(headers)) c.header(k, v);
      for (const m of record.moves) c.move(m.san);
      let pgn = c.pgn();
      const result = headers['Result'];
      if (result && !pgn.trimEnd().endsWith(result)) pgn += ` ${result}`;
      return pgn + '\n';
    },

    trueFen: () => chess.fen(),

    startFen: () => DEFAULT_POSITION,
  };
}
