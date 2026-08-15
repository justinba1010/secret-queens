export type Color = 'white' | 'black';
export type Role = Color | 'spectator';
export type GameStatus = 'waiting' | 'setup' | 'active' | 'finished';

export interface TimeControl {
  initial: number; // ms
  increment: number; // ms
}

export type EndReason =
  | 'checkmate'
  | 'stalemate'
  | 'insufficient'
  | 'threefold'
  | 'fifty-move'
  | 'resign'
  | 'flag'
  | 'draw-agreed';

export interface GameResult {
  winner: Color | null;
  reason: EndReason;
}

// Legal destination squares, keyed by origin square. Always server-computed:
// the client never derives legality (hidden-information variants depend on this).
export type Dests = Record<string, string[]>;

export interface MoveRecord {
  san: string; // against the TRUE position (rehydration, PGN)
  displaySan: string; // against the public masked position (what clients see)
  uci: string;
  fenAfter: string; // TRUE fen — never sent to clients while the game is live
  clockAfterMs: number;
  at: number;
}

// Variant setup phase (e.g. picking your secret queen).
export interface SetupView {
  youPicked: boolean;
  opponentPicked: boolean;
  selectable: string[]; // squares you may pick, empty when not yours to do
}

// Variant-specific per-role display data.
export interface VariantView {
  badge: string | null; // your own hidden piece's current square
  revealed: { white: string | null; black: string | null };
}

// Everything a client is allowed to know about a game. Built per recipient —
// in variants with hidden info, two players receive different `fen`s.
export interface View {
  gameId: string;
  variant: string;
  status: GameStatus;
  you: Role;
  turn: Color;
  fen: string;
  check: boolean;
  lastMove: [string, string] | null;
  dests: Dests | null; // present only when active and it's your turn
  moves: string[]; // SAN (masked for hidden-information variants while live)
  players: { white: string | null; black: string | null }; // display names
  setup: SetupView | null; // non-null only while status === 'setup'
  variantView: VariantView | null;
  clocks: { white: number; black: number; running: Color | null; serverNow: number };
  drawOffer: Color | null;
  connected: { white: boolean; black: boolean };
  result: GameResult | null;
  timeControl: TimeControl;
}

export interface LobbyEntry {
  id: string;
  name: string; // creator's display name
  variant: string;
  timeControl: TimeControl;
  createdAt: number;
}

export type ClientMsg =
  | { t: 'create'; token: string; name: string; variant: string; timeControl: TimeControl; open: boolean }
  | { t: 'join'; token: string; name: string; gameId: string }
  | { t: 'lobby'; token: string }
  | { t: 'setup'; square: string }
  | { t: 'move'; from: string; to: string; promotion?: string }
  | { t: 'resign' }
  | { t: 'drawOffer' }
  | { t: 'drawAccept' }
  | { t: 'drawDecline' };

export type ServerMsg =
  | { t: 'created'; gameId: string }
  | { t: 'lobby'; games: LobbyEntry[] }
  | { t: 'error'; msg: string }
  | { t: 'state'; view: View };

// --- persistence / HTTP API ---------------------------------------------------

// A live game as listed by GET /api/live (public info only — for the TV page).
export interface LiveGame {
  id: string;
  variant: string;
  players: { white: string; black: string };
  timeControl: TimeControl;
  moveCount: number;
  startedAt: number;
}

// A finished game as listed by GET /api/games.
export interface GameSummary {
  id: string;
  variant: string;
  players: { white: string; black: string };
  timeControl: TimeControl;
  moveCount: number;
  result: GameResult | null;
  finishedAt: number;
}

// GET /api/games/:id — the stored record minus player tokens and variant secrets.
export interface SanitizedGame {
  id: string;
  variant: string;
  startFen?: string; // attached by the API for finished games (replay ply 0)
  // secret-queens only: per-ply squares of still-hidden queens (index = ply,
  // 0 = start). null once revealed or captured. Lets replay show the fiction.
  secret?: { white: string | null; black: string | null }[];
  players: { white: { name: string } | null; black: { name: string } | null };
  timeControl: TimeControl;
  open: boolean;
  status: GameStatus;
  moves: MoveRecord[];
  clocks: { white: number; black: number };
  turnStartedAt: number | null;
  drawOffer: Color | null;
  result: GameResult | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

// The full on-disk record (games/<id>.json). `hidden` is the variant-private
// bag (e.g. secret queen squares) — persisted, never sent to any client.
export interface GameRecord extends SanitizedGame {
  players: {
    white: { token: string; name: string } | null;
    black: { token: string; name: string } | null;
  };
  hidden: Record<string, unknown>;
}
