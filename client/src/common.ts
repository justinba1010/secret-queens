import type { ClientMsg, GameResult, ServerMsg, TimeControl } from '../../shared/protocol.ts';

export const token: string = (localStorage['token'] ||= crypto.randomUUID());

// Asked once, kept in localStorage. Cancel/empty falls back to Anonymous
// (and won't re-prompt); the server enforces its own sanitization anyway.
export function playerName(): string {
  let name = (localStorage['name'] ?? '').trim();
  if (!name) {
    name = (prompt('What should we call you?') ?? '').trim().slice(0, 20) || 'Anonymous';
    localStorage['name'] = name;
  }
  return name;
}

export type Send = (msg: ClientMsg) => void;

// Connect with auto-reconnect. onOpen fires on every (re)connect so the page
// can re-join and receive a fresh full state.
export function connect(onMessage: (msg: ServerMsg) => void, onOpen: (send: Send) => void): Send {
  let ws: WebSocket;
  let delay = 1000;

  const send: Send = (msg) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  function open() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      delay = 1000;
      onOpen(send);
    };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data) as ServerMsg);
    ws.onclose = () => {
      delay = Math.min(delay * 1.7, 5000);
      setTimeout(open, delay);
    };
  }

  open();
  return send;
}

export function el<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function fmtTimeControl(tc: TimeControl): string {
  return `${Math.round(tc.initial / 60000)}+${Math.round(tc.increment / 1000)}`;
}

export function fmtVariant(variant: string): string {
  return variant === 'secret-queens' ? 'Secret Queens' : 'Standard';
}

export function fmtResult(result: GameResult | null): string {
  if (!result) return '';
  const score = result.winner === 'white' ? '1-0' : result.winner === 'black' ? '0-1' : '½-½';
  const reasons: Record<string, string> = {
    checkmate: 'checkmate',
    resign: 'resignation',
    flag: 'time out',
    'draw-agreed': 'draw agreed',
    stalemate: 'stalemate',
    insufficient: 'insufficient material',
    threefold: 'threefold repetition',
    'fifty-move': 'fifty-move rule',
  };
  return `${score} · ${reasons[result.reason] ?? result.reason}`;
}
