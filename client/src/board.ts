import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Config } from 'chessground/config';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import type { Dests } from '../../shared/protocol.ts';

export type { Api, DrawShape, Key };

export function makeBoard(element: HTMLElement, config: Config = {}): Api {
  return Chessground(element, {
    animation: { duration: 150 },
    draggable: { showGhost: true },
    premovable: { enabled: false },
    ...config,
  });
}

// Re-tag the owner's hidden queen as a custom 'secret-pawn' role — rendered
// by style.css as an upside-down pawn. Chessground only uses the role for a
// CSS class (premoves are disabled), and the swap is purely cosmetic: the
// square, color, and server-sent dests are unchanged.
export function tagSecretPawn(cg: Api, square: string | null, color: 'white' | 'black'): void {
  if (!square) return;
  const piece = cg.state.pieces.get(square as Key);
  if (!piece || piece.color !== color) return;
  cg.setPieces(new Map([[square as Key, { ...piece, role: 'secret-pawn' as typeof piece.role }]]));
}

// Server sends a plain JSON object; chessground wants a Map.
export function toDests(dests: Dests | null): Map<Key, Key[]> {
  const map = new Map<Key, Key[]>();
  if (dests) {
    for (const [from, tos] of Object.entries(dests)) map.set(from as Key, tos as Key[]);
  }
  return map;
}
