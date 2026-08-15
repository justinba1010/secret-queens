import fs from 'node:fs';
import path from 'node:path';
import type { GameRecord, SanitizedGame } from '../shared/protocol.ts';

const DIR = path.join(import.meta.dirname, '..', 'games');
fs.mkdirSync(DIR, { recursive: true });

const file = (id: string) => path.join(DIR, id + '.json');

export function save(record: GameRecord): void {
  const p = file(record.id);
  fs.writeFileSync(p + '.tmp', JSON.stringify(record));
  fs.renameSync(p + '.tmp', p);
}

export function load(id: string): GameRecord | null {
  try {
    return JSON.parse(fs.readFileSync(file(id), 'utf8')) as GameRecord;
  } catch {
    return null;
  }
}

export function loadAll(): GameRecord[] {
  const records: GameRecord[] = [];
  for (const f of fs.readdirSync(DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      records.push(JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')) as GameRecord);
    } catch {}
  }
  return records;
}

export function remove(id: string): void {
  try {
    fs.unlinkSync(file(id));
  } catch {}
}

// What the HTTP API is allowed to expose: no player tokens, no variant secrets.
export function sanitize(record: GameRecord): SanitizedGame {
  const { players, hidden, ...rest } = record;
  return {
    ...rest,
    players: {
      white: players.white ? { name: players.white.name } : null,
      black: players.black ? { name: players.black.name } : null,
    },
  };
}
