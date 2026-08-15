import '../style.css';
import { connect, el, fmtTimeControl, fmtVariant, playerName, token } from './common.ts';
import type { ServerMsg, TimeControl } from '../../shared/protocol.ts';

const name = playerName();
const send = connect(onMessage, (s) => s({ t: 'lobby', token }));

function onMessage(msg: ServerMsg): void {
  if (msg.t === 'created') {
    location.href = `/game.html?id=${msg.gameId}`;
  } else if (msg.t === 'lobby') {
    const list = el('lobby');
    list.replaceChildren();
    if (msg.games.length === 0) {
      const li = document.createElement('li');
      li.className = 'hint';
      li.textContent = 'No open games right now.';
      list.append(li);
      return;
    }
    for (const g of msg.games) {
      const li = document.createElement('li');
      const age = Math.max(0, Math.round((Date.now() - g.createdAt) / 60000));
      const label = document.createElement('span');
      const variantTag = g.variant === 'standard' ? '' : ` · ${fmtVariant(g.variant)}`;
      label.textContent = `${g.name}${variantTag} · ${fmtTimeControl(g.timeControl)} · ${age ? `${age}m ago` : 'just now'}`;
      const join = document.createElement('a');
      join.className = 'button';
      join.href = `/game.html?id=${g.id}`;
      join.textContent = 'Join';
      li.append(label, join);
      list.append(li);
    }
  } else if (msg.t === 'error') {
    alert(msg.msg);
  }
}

function timeControl(): TimeControl {
  // debug override, e.g. ?tc=15000,0 for instant flag testing
  const debug = new URLSearchParams(location.search).get('tc');
  const raw = debug ?? el<HTMLSelectElement>('tc').value;
  const [initial = 300000, increment = 0] = raw.split(',').map(Number);
  return { initial, increment };
}

const variant = () => el<HTMLSelectElement>('variant').value;
el('create-link').onclick = () => send({ t: 'create', token, name, variant: variant(), timeControl: timeControl(), open: false });
el('create-open').onclick = () => send({ t: 'create', token, name, variant: variant(), timeControl: timeControl(), open: true });
