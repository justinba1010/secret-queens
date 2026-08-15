import type { Color, Dests, GameRecord, GameResult, Role, VariantView } from '../../shared/protocol.ts';
import { createStandardRules } from './standard.ts';
import { createSecretQueensRules, secretQueensTimeline } from './secretQueens.ts';

export interface MoveInput {
  from: string;
  to: string;
  promotion?: string | undefined;
}

export type ApplyResult =
  | { ok: true; san: string; displaySan: string; uci: string; fenAfter: string; over: GameResult | null }
  | { ok: false; error: string };

export type SetupResult = { ok: true; ready: boolean } | { ok: false; error: string };

// The variant seam. Everything outside rules/ speaks only this interface;
// nothing outside may assume `viewFor` returns the same board to every role,
// or that a stored `san`/`fenAfter` is safe to show a client mid-game.
export interface RulesEngine {
  turn(): Color;
  // Pre-game setup phase. null = nothing (left) to set up for that color.
  setupFor(color: Color): { selectable: string[] } | null;
  applySetup(color: Color, square: string): SetupResult;
  applyMove(color: Color, move: MoveInput): ApplyResult;
  dests(color: Color): Dests;
  viewFor(role: Role): { fen: string; check: boolean; variantView?: VariantView };
  movesFor(role: Role): string[];
  result(): GameResult | null;
  pgn(headers?: Record<string, string>): string;
  trueFen(): string;
  startFen(): string; // true position before any moves (replay ply 0)
}

export const VARIANTS = ['standard', 'secret-queens'];

const engines: Record<string, (record: GameRecord) => RulesEngine> = {
  standard: createStandardRules,
  'secret-queens': createSecretQueensRules,
};

// Variant-specific extras attached to the finished-game API response
// (e.g. the per-ply hidden-queen timeline the replay viewer renders).
export function replayExtras(record: GameRecord): Record<string, unknown> {
  if (record.variant === 'secret-queens') return { secret: secretQueensTimeline(record) };
  return {};
}

export function createRules(record: GameRecord): RulesEngine {
  const create = engines[record.variant];
  if (!create) throw new Error(`unknown variant: ${record.variant}`);
  return create(record);
}
