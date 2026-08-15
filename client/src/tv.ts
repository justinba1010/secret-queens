import '../style.css';
import { makeBoard, tagSecretPawn, type Key } from './board.ts';
import { connect, el, fmtClock, fmtResult, fmtTimeControl, fmtVariant, token } from './common.ts';
import type { Color, GameSummary, LiveGame, SanitizedGame, ServerMsg, View } from '../../shared/protocol.ts';

// TV: auto-tune to a live game, linger on the result, hop to the next.
// With nobody playing, it reruns finished games at their recorded pace
// (each move fires after the think time the player actually spent, capped
// so a long tank doesn't stall the channel). Live games always preempt.
const name = localStorage['name'] ?? 'tv';
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const MAX_THINK_MS = 30_000;
const MIN_THINK_MS = 500;

let view: View | null = null;
let receivedAt = 0;
let currentId: string | null = null;
let switching = false;

interface Rerun {
  game: SanitizedGame;
  ply: number;
  renderedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}
let rerun: Rerun | null = null;
let lastRerunId: string | null = null;

const cg = makeBoard(el('board'), { viewOnly: true });
const send = connect(onMessage, () => {
  if (currentId) send({ t: 'join', token, name, gameId: currentId });
  else if (!rerun) void pickNext();
});

function onMessage(msg: ServerMsg): void {
  if (msg.t !== 'state' || msg.view.gameId !== currentId) return; // stale pushes during switches
  view = msg.view;
  receivedAt = Date.now();
  renderLive(msg.view);
  if (msg.view.status === 'finished' && !switching) {
    switching = true;
    setTimeout(() => {
      switching = false;
      void pickNext(msg.view.gameId);
    }, 5000);
  }
}

function watch(id: string): void {
  stopRerun();
  currentId = id;
  switching = false;
  send({ t: 'join', token, name, gameId: id });
}

function stopRerun(): void {
  if (rerun?.timer) clearTimeout(rerun.timer);
  rerun = null;
}

async function pickNext(excludeId?: string): Promise<void> {
  stopRerun();
  currentId = null;
  let live: LiveGame[] = [];
  try {
    live = await (await fetch('/api/live')).json();
  } catch {}
  renderList(live);
  const nextLive = live.find((g) => g.id !== excludeId) ?? live[0];
  if (nextLive) {
    watch(nextLive.id);
    return;
  }
  // Nobody playing — run an old game from the archive.
  let finished: GameSummary[] = [];
  try {
    finished = await (await fetch('/api/games')).json();
  } catch {}
  finished = finished.filter((g) => g.moveCount > 0);
  if (finished.length === 0) {
    el('status').textContent = 'No games to show — waiting…';
    setTimeout(() => {
      if (!currentId && !rerun) void pickNext();
    }, 5000);
    return;
  }
  // Always a random game; avoid replaying the same one twice in a row.
  const pool = finished.length > 1 ? finished.filter((g) => g.id !== lastRerunId) : finished;
  const pick = pool[Math.floor(Math.random() * pool.length)]!;
  lastRerunId = pick.id;
  try {
    const game: SanitizedGame = await (await fetch(`/api/games/${pick.id}`)).json();
    rerun = { game, ply: 0, renderedAt: Date.now(), timer: null };
    renderRerun();
    scheduleRerun();
  } catch {
    setTimeout(() => void pickNext(), 5000);
  }
}

// --- rerun playback -----------------------------------------------------------

function rerunClocks(game: SanitizedGame, ply: number): { white: number; black: number } {
  const clocks = { white: game.timeControl.initial, black: game.timeControl.initial };
  for (let i = 0; i < ply; i++) {
    clocks[i % 2 === 0 ? 'white' : 'black'] = game.moves[i]!.clockAfterMs;
  }
  return clocks;
}

function renderRerun(): void {
  if (!rerun) return;
  const { game, ply } = rerun;
  const move = ply > 0 ? game.moves[ply - 1] : null;
  cg.set({
    fen: move ? move.fenAfter : (game.startFen ?? START_FEN),
    orientation: 'white',
    lastMove: move ? ([move.uci.slice(0, 2), move.uci.slice(2, 4)] as Key[]) : undefined,
  });
  const secret = game.secret?.[ply];
  if (secret) {
    tagSecretPawn(cg, secret.white, 'white');
    tagSecretPawn(cg, secret.black, 'black');
  }
  rerun.renderedAt = Date.now();
  const tag = game.variant === 'standard' ? '' : `${fmtVariant(game.variant)} · `;
  el('status').textContent =
    ply >= game.moves.length
      ? `Re-Run · ${tag}${fmtResult(game.result)} — next game shortly…`
      : `Re-Run · ${tag}${ply % 2 === 0 ? 'White' : 'Black'} to move`;
  tick();
}

function scheduleRerun(): void {
  if (!rerun) return;
  const { game, ply } = rerun;
  if (ply >= game.moves.length) {
    rerun.timer = setTimeout(() => void pickNext(), 5000);
    return;
  }
  const next = game.moves[ply]!;
  const prevAt = ply === 0 ? (game.startedAt ?? next.at) : game.moves[ply - 1]!.at;
  const delay = Math.min(Math.max(next.at - prevAt, MIN_THINK_MS), MAX_THINK_MS);
  rerun.timer = setTimeout(() => {
    if (!rerun) return;
    rerun.ply++;
    renderRerun();
    scheduleRerun();
  }, delay);
}

// --- live rendering -----------------------------------------------------------

function renderLive(v: View): void {
  cg.set({
    fen: v.fen,
    orientation: 'white',
    turnColor: v.turn,
    check: v.check,
    lastMove: v.lastMove ? (v.lastMove as Key[]) : undefined,
  });
  const tag = v.variant === 'standard' ? '' : `${fmtVariant(v.variant)} · `;
  el('status').textContent =
    v.status === 'finished'
      ? `Live · ${tag}${fmtResult(v.result)} — next game shortly…`
      : `Live · ${tag}${v.turn === 'white' ? 'White' : 'Black'} to move`;
  tick();
}

function renderList(list: LiveGame[]): void {
  const ul = el('live');
  ul.replaceChildren();
  if (list.length === 0) {
    const li = document.createElement('li');
    li.className = 'hint';
    li.textContent = 'Nobody is playing right now — showing reruns.';
    ul.append(li);
    return;
  }
  for (const g of list) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = `/tv.html`;
    const tag = g.variant === 'standard' ? '' : ` · ${fmtVariant(g.variant)}`;
    a.textContent = `${g.players.white} vs ${g.players.black}${tag} · ${fmtTimeControl(g.timeControl)} · ${g.moveCount} moves`;
    a.onclick = (e) => {
      e.preventDefault();
      watch(g.id);
    };
    li.append(a);
    ul.append(li);
  }
}

// --- clocks --------------------------------------------------------------------

function tick(): void {
  if (rerun) {
    const { game, ply, renderedAt } = rerun;
    const clocks = rerunClocks(game, ply);
    const over = ply >= game.moves.length;
    const toMove: Color = ply % 2 === 0 ? 'white' : 'black';
    for (const [pos, color] of [['top', 'black'], ['bottom', 'white']] as const) {
      let ms = clocks[color];
      if (!over && color === toMove) ms -= Date.now() - renderedAt; // think along in real time
      const clock = el(`clock-${pos}`);
      clock.textContent = fmtClock(ms);
      clock.classList.toggle('running', !over && color === toMove);
      clock.classList.toggle('low', !over && ms < 30_000);
      el(`name-${pos}`).textContent = game.players[color]?.name ?? '?';
    }
    return;
  }
  if (!view) return;
  for (const [pos, color] of [['top', 'black'], ['bottom', 'white']] as const) {
    const base = view.clocks[color];
    const ms = view.clocks.running === color ? base - (Date.now() - receivedAt) : base;
    const clock = el(`clock-${pos}`);
    clock.textContent = fmtClock(ms);
    clock.classList.toggle('running', view.clocks.running === color);
    clock.classList.toggle('low', view.status === 'active' && ms < 30_000);
    el(`name-${pos}`).textContent = view.players[color] ?? '?';
  }
}
setInterval(tick, 200);

// Refresh the sidebar and preempt reruns the moment someone starts playing.
setInterval(async () => {
  try {
    const live: LiveGame[] = await (await fetch('/api/live')).json();
    renderList(live);
    if (!currentId && live.length > 0) watch(live[0]!.id);
  } catch {}
}, 10_000);
