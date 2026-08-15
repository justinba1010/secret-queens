import '../style.css';
import { makeBoard, tagSecretPawn, toDests, type Key } from './board.ts';
import { connect, el, fmtClock, fmtResult, playerName, token } from './common.ts';
import type { Color, ServerMsg, View } from '../../shared/protocol.ts';

const gameId = new URLSearchParams(location.search).get('id') ?? '';
if (!gameId) location.href = '/';

let view: View | null = null;
let receivedAt = 0;
let flashTimer: ReturnType<typeof setTimeout> | null = null;

const name = playerName();
const cg = makeBoard(el('board'), { events: { select: onSelect } });
const send = connect(onMessage, (s) => s({ t: 'join', token, name, gameId }));

function onMessage(msg: ServerMsg): void {
  if (msg.t === 'state') {
    const prev = view;
    view = msg.view;
    receivedAt = Date.now();
    render(msg.view);
    if (prev?.variantView && msg.view.variantView) {
      for (const c of ['white', 'black'] as const) {
        if (!prev.variantView.revealed[c] && msg.view.variantView.revealed[c]) {
          flash(`${c === 'white' ? "White" : "Black"}'s secret queen is revealed!`, 3000);
        }
      }
    }
  } else if (msg.t === 'error') {
    flash(msg.msg);
  }
}

// Setup phase: pick your secret queen by tapping one of your pawns.
function onSelect(key: Key): void {
  if (view?.status === 'setup' && view.setup?.selectable.includes(key)) {
    send({ t: 'setup', square: key });
  }
}

function orientation(v: View): Color {
  return v.you === 'black' ? 'black' : 'white';
}

function render(v: View): void {
  const playing = v.you !== 'spectator';

  cg.set({
    fen: v.fen,
    orientation: orientation(v),
    turnColor: v.turn,
    check: v.check,
    lastMove: v.lastMove ? (v.lastMove as Key[]) : undefined,
    // 'setup' must NOT be viewOnly: chessground swallows select events on
    // view-only boards, and setup picks arrive via events.select.
    viewOnly: !playing || v.status === 'finished' || v.status === 'waiting',
    movable: {
      color: playing && v.status === 'active' ? (v.you as Color) : undefined,
      free: false,
      dests: toDests(v.dests),
      events: { after: onUserMove },
    },
  });

  if (playing && v.variantView?.badge) {
    tagSecretPawn(cg, v.variantView.badge, v.you as Color);
  }

  el('waiting').hidden = v.status !== 'waiting';
  el('actions').hidden = !(playing && v.status === 'active');
  el('draw-offer').hidden = !(playing && v.status === 'active' && v.drawOffer && v.drawOffer !== v.you);
  const draw = el<HTMLButtonElement>('draw');
  draw.disabled = v.drawOffer === v.you;
  draw.textContent = v.drawOffer === v.you ? 'Draw offered…' : 'Offer draw';

  renderMoves(v.moves);
  setStatus(statusText(v));
  tick();
}

function statusText(v: View): string {
  if (v.status === 'waiting') return 'Waiting for an opponent';
  if (v.status === 'setup') {
    if (v.you === 'spectator') return 'Players are picking their secret queens…';
    return v.setup?.youPicked
      ? 'Waiting for your opponent to pick their secret queen…'
      : 'Pick your secret queen — tap one of your pawns';
  }
  if (v.status === 'finished') {
    const winner = v.result?.winner;
    const who = winner ? `${winner[0]!.toUpperCase()}${winner.slice(1)} wins` : 'Draw';
    return `${who} — ${fmtResult(v.result)}`;
  }
  const turnText =
    v.you === 'spectator'
      ? `${v.turn === 'white' ? 'White' : 'Black'} to move`
      : v.turn === v.you
        ? 'Your turn'
        : 'Waiting for opponent…';
  const opp: Color = v.you === 'black' ? 'white' : 'black';
  const disco = v.you !== 'spectator' && !v.connected[opp] ? ' · opponent disconnected' : '';
  return turnText + disco;
}

function setStatus(text: string): void {
  el('status').textContent = text;
}

function flash(msg: string, ms = 1500): void {
  setStatus(msg);
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => view && setStatus(statusText(view)), ms);
}

function onUserMove(from: Key, to: Key): void {
  // Auto-queen: chessground has no promotion picker; a pawn landing on the
  // last rank promotes to a queen. The server's next state push shows it.
  const piece = cg.state.pieces.get(to);
  const promotion = piece?.role === 'pawn' && (to[1] === '8' || to[1] === '1') ? 'q' : undefined;
  send({ t: 'move', from, to, promotion });
}

function renderMoves(moves: string[]): void {
  const ol = el('moves');
  ol.replaceChildren();
  for (let i = 0; i < moves.length; i += 2) {
    const li = document.createElement('li');
    li.textContent = `${moves[i]} ${moves[i + 1] ?? ''}`;
    ol.append(li);
  }
  ol.scrollTop = ol.scrollHeight;
}

// --- clocks: tick locally between server pushes -------------------------------

function remaining(v: View, color: Color): number {
  const base = v.clocks[color];
  return v.clocks.running === color ? base - (Date.now() - receivedAt) : base;
}

function tick(): void {
  if (!view) return;
  const bottom = orientation(view);
  const top: Color = bottom === 'white' ? 'black' : 'white';
  for (const [pos, color] of [['top', top], ['bottom', bottom]] as const) {
    const ms = remaining(view, color);
    const clock = el(`clock-${pos}`);
    clock.textContent = fmtClock(ms);
    clock.classList.toggle('running', view.clocks.running === color);
    clock.classList.toggle('low', view.status === 'active' && ms < 30_000);
    const isYou = view.you === color;
    el(`name-${pos}`).textContent = (view.players[color] ?? 'waiting…') + (isYou ? ' (you)' : '');
  }
}
setInterval(tick, 200);

// --- buttons -------------------------------------------------------------------

el('copy-link').onclick = async () => {
  await navigator.clipboard.writeText(location.href);
  el('copy-link').textContent = 'Copied!';
  setTimeout(() => (el('copy-link').textContent = 'Copy invite link'), 1500);
};
el('resign').onclick = () => {
  if (confirm('Resign this game?')) send({ t: 'resign' });
};
el('draw').onclick = () => send({ t: 'drawOffer' });
el('draw-accept').onclick = () => send({ t: 'drawAccept' });
el('draw-decline').onclick = () => send({ t: 'drawDecline' });
