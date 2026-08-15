# Chess

A small websocket chess site with no accounts, game recordings, and a hidden-information
variant called **Secret Queens**.

**Live at [chess.jbaum.dev](https://chess.jbaum.dev)**

- Play a friend over a shareable link, or post an open game to the lobby.
- Server-authoritative clocks, draw offers, resignation, live spectating.
- Every finished game is recorded: step through it move by move with the clocks
  as they stood, or download the PGN.
- **[TV](https://chess.jbaum.dev/tv.html)** — auto-tunes to a live game; when nobody
  is playing it reruns random games from the archive at their original pace.

No accounts, no passwords. Your identity is a random token in `localStorage` plus a
display name you're asked for once.

## Secret Queens

Before the clocks start, each player secretly picks one of their pawns. That piece is
**actually a queen**. Your opponent sees an ordinary pawn; on your own board it shows as
an upside-down pawn.

It stays hidden as long as it behaves like a pawn, and is revealed the moment it:

1. makes a move a pawn couldn't (sideways, backward, multi-square, capturing straight ahead),
2. **or** its queen powers change what's legal — it gives check, pins a piece, or guards a
   square the enemy king wanted,
3. **or** it reaches the last rank (a pawn can't stand there unpromoted).

Once revealed, it's a visible queen for the rest of the game. If it's captured while
hidden, nobody is told — it looks like taking a pawn, and the opponent may spend the rest
of the game fearing a queen that's already dead.

Rule 2 deserves a note, because it looks like a bug the first time it fires: the server
sends each player their legal moves (that's what the board uses to allow or grey out
squares), so if a hidden queen silently removed one of your options, its location would
leak anyway — as an unexplainable greyed-out square. Revealing instead is both honest and
less confusing. In practice this means a hidden queen covering squares near where the enemy
king castles will out herself without moving.

## Stack

TypeScript everywhere, no framework.

- **Server**: Node 24 running `.ts` files natively (no build step). `node:http` for static
  files and the JSON API, [`ws`](https://github.com/websockets/ws) for websockets,
  [`chess.js`](https://github.com/jhlywa/chess.js) for rules and PGN.
- **Client**: Vite + vanilla TypeScript, [chessground](https://github.com/lichess-org/chessground)
  (lichess's board widget) for the board. Note chessground is GPL-3.0.
- **Storage**: one JSON file per game in `games/`. No database.
- ~2,600 lines total.

## Architecture

Two decisions carry the whole design, and both exist to make hidden information possible.

**The server sends complete per-recipient views, never diffs.** Every event — a move, a
draw offer, a disconnect — rebroadcasts a full `state` message built separately for each
socket. Reconnecting is therefore free (refresh = rejoin = same render path), spectating is
free, and sending two players *different boards* is a natural consequence of the protocol
rather than a bolt-on.

**The client never computes legality.** The server sends a `dests` map (legal destination
squares) with each view; the client is a dumb renderer. A client that computed its own
legal moves would be wrong the instant hidden pieces existed.

```
shared/protocol.ts     every websocket message + the View type, imported by both sides
server/index.ts        http static + JSON API + websocket router
server/game.ts         Game lifecycle: seats, setup phase, clocks, draws, per-role broadcast
server/store.ts        JSON persistence (atomic write + rename), boot rehydration
server/rules/index.ts  the variant seam — the RulesEngine interface
server/rules/standard.ts     normal chess; the only place chess.js is imported for it
server/rules/secretQueens.ts the variant: true position, masked views, reveal logic
client/src/            one module per page (lobby, game, replay, tv) + board/common helpers
test/smoke.ts          end-to-end tests over real websockets
```

### The variant seam

Nothing outside `server/rules/` touches chess.js, and nothing outside it may assume that
`viewFor(role)` returns the same board to everyone or that a stored SAN is safe to show a
client mid-game. Resignation, draw agreement, and flagging live *outside* the rules module
— they aren't rules.

`secretQueens.ts` keeps one chess.js instance on the **true** position and derives masked
views from it. The interesting parts:

- **Auto-reveal** rests on an invariant: masking an enemy queen down to a pawn only ever
  *removes* attack coverage, so the true legal move set is always a subset of the masked
  one. After every move the engine compares the two for the player about to move; any
  difference means the queen's powers are biting, so she's revealed.
- **Pawn-likeness is geometric**, never a chess.js legality query — chess.js's internal
  en-passant square would happily call a diagonal queen slide onto an empty square a legal
  pawn capture.
- **Check comes from the masked board.** A hidden queen can give check without the
  comparison firing (if every escape square she covers is already covered by another
  piece), and showing a check with no visible checker would be worse than showing none.
  Masked-check implies true-check, so this never lies.
- **Display SAN is computed on the masked board for every move**, so a real queen's
  disambiguator (`Qad4`) can't hint that a second queen exists.
- Hidden state lives in `record.hidden`, which is persisted but stripped from everything
  client-facing. The `/api/games/:id` and `/pgn` endpoints only serve *finished* games,
  since live records contain the truth.

Reveal timing isn't stored. It doesn't need to be: the logic is deterministic, so the
server replays a finished game through the engine to produce the per-ply timeline the
replay viewer uses to show upside-down pawns flipping to queens at the right moment.

### Websocket protocol

Single `/ws` endpoint, JSON messages tagged with `t`.

Client → server: `create`, `join` (also used to resume and to spectate — the server decides
your role, the client never claims one), `lobby`, `setup`, `move`, `resign`, `drawOffer`,
`drawAccept`, `drawDecline`.

Server → client: `created`, `lobby`, `error`, and `state` (the one that matters — a full
`View`). Clocks are timestamps, not ticks: the view carries `serverNow`, the client
computes an offset and ticks locally, and the server stays the sole authority on flagging.

### HTTP API

| Endpoint | Description |
| --- | --- |
| `GET /api/live` | Active games (public info only) — powers TV |
| `GET /api/games` | Finished game summaries |
| `GET /api/games/:id` | One finished game: moves, FENs, secret-queen timeline |
| `GET /api/games/:id/pgn` | PGN download |

## Development

```bash
npm install
npm run dev     # vite on :5173 (proxies to the server on :3000), server auto-restarts
```

| Command | |
| --- | --- |
| `npm run dev` | dev server with hot reload |
| `npm start` | build the client, then serve everything from `:3000` |
| `npm run check` | typecheck server and client |
| `npm run smoke` | end-to-end tests (needs a server running) |

`npm run smoke` plays real games over websockets: a standard Scholar's Mate, a Secret
Queens game (hidden move renders as a pawn → sideways move reveals → live API 404s →
finished record discloses everything), and the subtle case where a hidden queen's pin
auto-reveals her without her ever moving.

Testing two players locally needs two identities, so use a normal window and an incognito
window — identity is per-browser `localStorage`.

## Deployment

Runs on a small Ubuntu box behind nginx, as a systemd unit (`chess.service`) listening on
`127.0.0.1:3000`. nginx terminates TLS for `chess.jbaum.dev` and proxies through, with the
websocket upgrade headers and a 1-hour read timeout so idle games don't get cut.

Deploy is an rsync and a restart:

```bash
npm run build
rsync -az --exclude node_modules --exclude games ./ ubuntu@<host>:/home/ubuntu/chess/
ssh ubuntu@<host> 'sudo systemctl restart chess.service'   # only if server code changed
```

Always exclude `games/` and never pass `--delete` — that directory holds the recordings.
Unfinished games survive a restart (the server rehydrates them from disk on boot and
forgives the downtime on the clocks).

The TLS certificate was issued by hand and **does not auto-renew** — it expires
2026-11-06. Re-issue and copy it to `/etc/nginx/certs/chess.jbaum.dev/`, or switch the host
to certbot (the domain resolves there, so an HTTP-01 challenge would work and would renew
itself).

## Deliberately not built

Takebacks, rematch buttons, chat, ratings, untimed games, premoves, an underpromotion
picker (promotion is auto-queen), pagination. Two accepted quirks in Secret Queens: draws
by repetition and the fifty-move rule are judged on the true position, so in rare corners
they can fire when the public board suggests otherwise.
