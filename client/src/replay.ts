import '../style.css';
import { makeBoard, tagSecretPawn, type Key } from './board.ts';
import { el, fmtClock, fmtResult, fmtTimeControl, fmtVariant } from './common.ts';
import type { GameSummary, SanitizedGame } from '../../shared/protocol.ts';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const cg = makeBoard(el('board'), { viewOnly: true, fen: START_FEN });

let game: SanitizedGame | null = null;
let ply = 0; // 0 = start position, n = after move n

async function loadList(): Promise<void> {
  const summaries: GameSummary[] = await (await fetch('/api/games')).json();
  const list = el('list');
  list.replaceChildren();
  if (summaries.length === 0) {
    const li = document.createElement('li');
    li.className = 'hint';
    li.textContent = 'No finished games yet.';
    list.append(li);
    return;
  }
  for (const s of summaries) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = `/games.html?id=${s.id}`;
    const variantTag = s.variant === 'standard' ? '' : ` · ${fmtVariant(s.variant)}`;
    a.textContent = `${s.players.white} vs ${s.players.black}${variantTag} · ${new Date(s.finishedAt).toLocaleDateString()} · ${
      fmtTimeControl(s.timeControl)
    } · ${fmtResult(s.result) || 'unfinished'} · ${Math.ceil(s.moveCount / 2)} moves`;
    a.onclick = (e) => {
      e.preventDefault();
      history.replaceState(null, '', a.href);
      void open(s.id);
    };
    li.append(a);
    list.append(li);
  }
}

async function open(id: string): Promise<void> {
  const res = await fetch(`/api/games/${id}`);
  if (!res.ok) return;
  game = (await res.json()) as SanitizedGame;
  ply = game.moves.length;
  el('detail').hidden = false;
  el('name-top').textContent = game.players.black?.name ?? '?';
  el('name-bottom').textContent = game.players.white?.name ?? '?';
  el('clock-top').hidden = false;
  el('clock-bottom').hidden = false;
  const names = `${game.players.white?.name ?? '?'} vs ${game.players.black?.name ?? '?'}`;
  const variantTag = game.variant === 'standard' ? '' : ` · ${fmtVariant(game.variant)}`;
  el('status').textContent = `${names}${variantTag} · ${fmtResult(game.result) || 'unfinished'}`;
  const pgn = el<HTMLAnchorElement>('pgn');
  pgn.hidden = false;
  pgn.href = `/api/games/${id}/pgn`;
  renderMoves();
  show();
}

function show(): void {
  if (!game) return;
  const move = ply > 0 ? game.moves[ply - 1] : null;
  cg.set({
    fen: move ? move.fenAfter : (game.startFen ?? START_FEN),
    lastMove: move ? ([move.uci.slice(0, 2), move.uci.slice(2, 4)] as Key[]) : undefined,
  });
  // Secret queens render as upside-down pawns until the ply they were revealed.
  const secret = game.secret?.[ply];
  if (secret) {
    tagSecretPawn(cg, secret.white, 'white');
    tagSecretPawn(cg, secret.black, 'black');
  }
  // Clocks as they stood after this ply (clockAfterMs = mover's clock per move).
  const clocks = { white: game.timeControl.initial, black: game.timeControl.initial };
  for (let i = 0; i < ply; i++) {
    clocks[i % 2 === 0 ? 'white' : 'black'] = game.moves[i]!.clockAfterMs;
  }
  const toMove = ply % 2 === 0 ? 'white' : 'black';
  for (const [pos, color] of [['top', 'black'], ['bottom', 'white']] as const) {
    const clock = el(`clock-${pos}`);
    clock.textContent = fmtClock(clocks[color]);
    clock.classList.toggle('running', color === toMove && ply < game.moves.length);
  }
  document.querySelectorAll('#moves .ply').forEach((n, i) => n.classList.toggle('current', i === ply - 1));
}

function renderMoves(): void {
  if (!game) return;
  const ol = el('moves');
  ol.replaceChildren();
  game.moves.forEach((m, i) => {
    if (i % 2 === 0) {
      const li = document.createElement('li');
      ol.append(li);
    }
    const span = document.createElement('span');
    span.className = 'ply';
    span.textContent = m.displaySan ?? m.san; // the fiction everyone saw live
    span.onclick = () => {
      ply = i + 1;
      show();
    };
    ol.lastElementChild!.append(span, ' ');
  });
}

function step(delta: number): void {
  if (!game) return;
  ply = Math.min(Math.max(ply + delta, 0), game.moves.length);
  show();
}

el('first').onclick = () => step(-Infinity);
el('prev').onclick = () => step(-1);
el('next').onclick = () => step(1);
el('last').onclick = () => step(Infinity);
document.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') step(-1);
  else if (e.key === 'ArrowRight') step(1);
  else if (e.key === 'ArrowUp') step(-Infinity);
  else if (e.key === 'ArrowDown') step(Infinity);
});

void loadList();
const deepLink = new URLSearchParams(location.search).get('id');
if (deepLink) void open(deepLink);
