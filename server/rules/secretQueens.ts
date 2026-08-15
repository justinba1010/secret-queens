import { Chess, type Move, type Square } from 'chess.js';
import type { Color, Dests, GameRecord, GameResult, Role, VariantView } from '../../shared/protocol.ts';
import type { MoveInput, RulesEngine } from './index.ts';

// Secret Queens: each player picks one pawn during setup — that piece is
// ACTUALLY a queen. The game is always played on the true position; clients
// receive masked views (unrevealed queens drawn as pawns). Reveal happens when
// the queen makes a non-pawn move, reaches the last rank, or the moment its
// powers make the player-to-move's legal moves differ from what the visible
// board allows (checks, pins, guarded squares, castle rays, phantom ep).
// Capture of a hidden queen is silent by design.
//
// Accepted quirks: threefold repetition counts TRUE positions; hidden
// pawn-like pushes don't reset the halfmove clock the way the public board
// implies, so the fifty-move draw can fire "early" relative to public belief.

const COLOR: Record<'w' | 'b', Color> = { w: 'white', b: 'black' };
const CC: Record<Color, 'w' | 'b'> = { white: 'w', black: 'b' };
const other = (c: Color): Color => (c === 'white' ? 'black' : 'white');
const PROMOTIONS = ['q', 'r', 'b', 'n'];

interface QueenState {
  origin: string; // pick square — never changes; used to rebuild the start position
  square: string; // current square
  revealed: boolean;
  captured: boolean;
}

interface SqHidden {
  white: QueenState | null;
  black: QueenState | null;
  believedEp: string | null; // phantom ep square after a hidden double push
}

const fileOf = (s: string) => s.charCodeAt(0) - 97;
const rankOf = (s: string) => Number(s[1]);

// Geometric only — never chess.js legality (its internal ep square would
// classify a diagonal slide onto an empty ep square as a pawn capture).
function pawnLike(move: Move, color: Color): boolean {
  const dir = color === 'white' ? 1 : -1;
  const df = fileOf(move.to) - fileOf(move.from);
  const dr = rankOf(move.to) - rankOf(move.from);
  const captured = move.captured !== undefined;
  if (df === 0 && dr === dir && !captured) return true;
  if (df === 0 && dr === 2 * dir && !captured && rankOf(move.from) === (color === 'white' ? 2 : 7)) return true;
  if (Math.abs(df) === 1 && dr === dir && captured) return true;
  return false;
}

const onLastRank = (square: string, color: Color) => rankOf(square) === (color === 'white' ? 8 : 1);

// For replay: re-run the (deterministic) reveal logic over the recorded moves
// and report, per ply, where each still-hidden queen sits (null once revealed,
// captured, or never picked). Index 0 = start position, index i = after move i.
export function secretQueensTimeline(record: GameRecord): { white: string | null; black: string | null }[] {
  const orig = record.hidden['sq'] as SqHidden | undefined;
  const fresh = (q: QueenState | null | undefined): QueenState | null =>
    q ? { origin: q.origin, square: q.origin, revealed: false, captured: false } : null;
  const clone: GameRecord = {
    ...record,
    moves: [],
    hidden: { sq: { white: fresh(orig?.white), black: fresh(orig?.black), believedEp: null } satisfies SqHidden },
  };
  const rules = createSecretQueensRules(clone);
  const sq = clone.hidden['sq'] as SqHidden;
  const snap = () => ({
    white: sq.white && !sq.white.revealed && !sq.white.captured ? sq.white.square : null,
    black: sq.black && !sq.black.revealed && !sq.black.captured ? sq.black.square : null,
  });
  const out = [snap()];
  for (const m of record.moves) {
    const res = rules.applyMove(rules.turn(), {
      from: m.uci.slice(0, 2),
      to: m.uci.slice(2, 4),
      promotion: m.uci[4],
    });
    if (!res.ok) break; // should be unreachable: recorded moves replay cleanly
    out.push(snap());
  }
  return out;
}

export function createSecretQueensRules(record: GameRecord): RulesEngine {
  if (!record.hidden['sq']) {
    record.hidden['sq'] = { white: null, black: null, believedEp: null } satisfies SqHidden;
  }
  const sq = record.hidden['sq'] as SqHidden;

  // True position: standard start, picked pawns swapped for queens, moves replayed.
  const chess = new Chess();
  for (const color of ['white', 'black'] as const) {
    const q = sq[color];
    if (q) {
      chess.remove(q.origin as Square);
      chess.put({ type: 'q', color: CC[color] }, q.origin as Square);
    }
  }
  for (const m of record.moves) chess.move(m.san);

  // Swap the given queens (at explicit squares) back to pawns on a scratch board.
  function maskFen(baseFen: string, masks: [Color, string][], ep: string | null = null): string {
    const scratch = new Chess(baseFen);
    for (const [color, square] of masks) {
      scratch.remove(square as Square);
      scratch.put({ type: 'p', color: CC[color] }, square as Square);
    }
    let fen = scratch.fen();
    if (ep) {
      const parts = fen.split(' ');
      parts[3] = ep;
      fen = parts.join(' ');
    }
    return fen;
  }

  // Everyone's fiction: ALL unrevealed queens drawn as pawns.
  function publicMasks(): [Color, string][] {
    const masks: [Color, string][] = [];
    for (const color of ['white', 'black'] as const) {
      const q = sq[color];
      if (q && !q.revealed && !q.captured) masks.push([color, q.square]);
    }
    return masks;
  }

  const moveSet = (c: Chess) => new Set(c.moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion ?? '')));

  // Auto-reveal: mask ONLY the enemy of the player to move (players know their
  // own queen). True legal set ⊆ masked legal set always, so any difference
  // means the queen's powers are biting — reveal. Runs even on game-over
  // positions (true set empty vs masked nonempty must still reveal).
  function autoRevealPass(): void {
    const toMove = COLOR[chess.turn()];
    const q = sq[other(toMove)];
    if (!q || q.revealed || q.captured) return;
    const cmp = new Chess(maskFen(chess.fen(), [[other(toMove), q.square]], sq.believedEp));
    const trueSet = moveSet(chess);
    const maskedSet = moveSet(cmp);
    if (trueSet.size !== maskedSet.size || [...trueSet].some((m) => !maskedSet.has(m))) {
      q.revealed = true;
      sq.believedEp = null; // fiction over; no phantom ep to maintain
    }
  }

  const gameOver = (): GameResult | null => {
    if (chess.isCheckmate()) return { winner: chess.turn() === 'w' ? 'black' : 'white', reason: 'checkmate' };
    if (chess.isStalemate()) return { winner: null, reason: 'stalemate' };
    if (chess.isInsufficientMaterial()) return { winner: null, reason: 'insufficient' };
    if (chess.isThreefoldRepetition()) return { winner: null, reason: 'threefold' };
    if (chess.isDraw()) return { winner: null, reason: 'fifty-move' };
    return null;
  };

  // Pawn-style (or fiction-consistent) SAN: replay the move on the pre-move
  // board masked with post-move reveal knowledge. Fixes disambiguation leaks
  // (true "Qad4" with one visible queen) and +/# suffixes matching the fiction.
  function displaySanFor(trueFenBefore: string, preSquares: SqHidden, move: Move): string {
    const masks: [Color, string][] = [];
    for (const color of ['white', 'black'] as const) {
      const cur = sq[color];
      const pre = preSquares[color];
      if (cur && pre && !pre.captured && !cur.revealed) masks.push([color, pre.square]);
    }
    if (masks.length === 0) return move.san;
    try {
      const scratch = new Chess(maskFen(trueFenBefore, masks));
      return scratch.move({ from: move.from, to: move.to, promotion: move.promotion }).san;
    } catch {
      return move.san; // unreachable by the subset invariant; fail open to truth
    }
  }

  const finished = () => record.status === 'finished';

  return {
    turn: () => COLOR[chess.turn()],

    setupFor(color: Color) {
      if (sq[color]) return null;
      const selectable: string[] = [];
      for (const row of chess.board()) {
        for (const piece of row) {
          if (piece && piece.type === 'p' && piece.color === CC[color]) selectable.push(piece.square);
        }
      }
      return { selectable };
    },

    applySetup(color: Color, square: string) {
      if (sq[color]) return { ok: false, error: 'already picked' };
      const piece = chess.get(square as Square);
      if (!piece || piece.type !== 'p' || piece.color !== CC[color]) {
        return { ok: false, error: 'pick one of your own pawns' };
      }
      chess.remove(square as Square);
      chess.put({ type: 'q', color: CC[color] }, square as Square);
      sq[color] = { origin: square, square, revealed: false, captured: false };
      return { ok: true, ready: !!sq.white && !!sq.black };
    },

    applyMove(color: Color, { from, to, promotion }: MoveInput) {
      if (COLOR[chess.turn()] !== color) return { ok: false, error: 'not your turn' };
      const trueFenBefore = chess.fen();
      const pre: SqHidden = {
        white: sq.white ? { ...sq.white } : null,
        black: sq.black ? { ...sq.black } : null,
        believedEp: sq.believedEp,
      };
      let move: Move;
      try {
        move = chess.move({
          from: String(from),
          to: String(to),
          promotion: promotion && PROMOTIONS.includes(promotion) ? promotion : undefined,
        });
      } catch {
        return { ok: false, error: 'illegal move' };
      }

      const mine = sq[color];
      const theirs = sq[other(color)];
      let secretStillHidden = false;
      if (mine && !mine.captured && mine.square === move.from) {
        mine.square = move.to;
        if (!mine.revealed && (!pawnLike(move, color) || onLastRank(move.to, color))) mine.revealed = true;
        secretStillHidden = !mine.revealed;
      }
      if (theirs && !theirs.captured && theirs.square === move.to) theirs.captured = true; // silent

      // Phantom ep lives exactly one ply, like the real thing.
      sq.believedEp =
        secretStillHidden && Math.abs(rankOf(move.to) - rankOf(move.from)) === 2
          ? move.from[0]! + (color === 'white' ? '3' : '6')
          : null;

      autoRevealPass();

      return {
        ok: true,
        san: move.san,
        displaySan: displaySanFor(trueFenBefore, pre, move),
        uci: move.from + move.to + (move.promotion ?? ''),
        fenAfter: chess.fen(),
        over: gameOver(),
      };
    },

    // True dests: the owner knows their queen, and auto-reveal guarantees any
    // enemy-queen restriction is already public before dests can differ.
    dests(color: Color) {
      if (COLOR[chess.turn()] !== color || chess.isGameOver()) return {};
      const dests: Dests = {};
      for (const m of chess.moves({ verbose: true })) {
        const targets = (dests[m.from] ??= []);
        if (!targets.includes(m.to)) targets.push(m.to);
      }
      return dests;
    },

    viewFor(role: Role): { fen: string; check: boolean; variantView: VariantView } {
      const revealed = (c: Color) => {
        const q = sq[c];
        return q && !q.captured && (q.revealed || finished()) ? q.square : null;
      };
      const variantView: VariantView = {
        badge:
          role !== 'spectator' && sq[role] && !sq[role]!.captured && !sq[role]!.revealed && !finished()
            ? sq[role]!.square
            : null,
        revealed: { white: revealed('white'), black: revealed('black') },
      };
      if (finished()) {
        return { fen: chess.fen(), check: chess.inCheck(), variantView }; // full disclosure
      }
      const fen = maskFen(chess.fen(), publicMasks());
      // Check must come from the MASKED board: a hidden queen can give check
      // without the comparison firing (all its extra restrictions already
      // covered by other pieces). Masked-check ⟹ true-check, never false.
      return { fen, check: new Chess(fen).inCheck(), variantView };
    },

    movesFor: (role: Role) => record.moves.map((m) => (finished() ? m.san : m.displaySan)),

    result: gameOver,

    pgn(headers = {}) {
      const c = new Chess();
      for (const color of ['white', 'black'] as const) {
        const q = sq[color];
        if (q) {
          c.remove(q.origin as Square);
          c.put({ type: 'q', color: CC[color] }, q.origin as Square); // auto-sets SetUp/FEN headers
        }
      }
      c.header('Variant', 'Secret Queen');
      for (const [k, v] of Object.entries(headers)) c.header(k, v);
      for (const m of record.moves) c.move(m.san);
      let pgn = c.pgn();
      const result = headers['Result'];
      if (result && !pgn.trimEnd().endsWith(result)) pgn += ` ${result}`;
      return pgn + '\n';
    },

    trueFen: () => chess.fen(),

    startFen() {
      const c = new Chess();
      for (const color of ['white', 'black'] as const) {
        const q = sq[color];
        if (q) {
          c.remove(q.origin as Square);
          c.put({ type: 'q', color: CC[color] }, q.origin as Square);
        }
      }
      return c.fen();
    },
  };
}
