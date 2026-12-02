# Frond playground

A small chat app written the way an app on Frond is written, for trying Frond out and for keeping
the docs honest: every pattern the docs teach should be one this app uses.

```bash
bun run playground                     # from the repository root: the chat server and Vite
```

Open the printed address, sign in with any name, and use the server panel at the top to slow the
server down or make it fail. Add `?devtools` to the address to attach the devtools to a local hub
(`frond-hub`).

## How it is built

- `server/` is the chat server: Effect RPC over a WebSocket at `/rpc`, with its state in memory, and
  a `/control` route the server panel uses to set its latency and failure rate. The app does not
  know it is a toy: it reaches it the way it would reach a real one.
- `src/protocol/chat.ts` is the procedures both sides share.
- `src/app/` is the app's nodes. `Transport` is the only code that knows how the app talks to the
  server; every other node reads it through `Frond.Dependency.on(Transport)`.
  - `Session` signs in with the name the person last used, kept in `Names`, and fails `SignedOut`
    without one. `Transport` reads it, so the socket belongs to one session: `SignOut` clears the
    name and evicts the session, which closes the socket and every node that read either.
  - `Directory` is the room list, filtered by a param: a refresh with another filter writes the
    rooms into the same box, and a manual validity the room screen marks stale after a join.
  - `Room` is one room, keyed by id: `join` and `post` operations, a live body that follows what the
    server pushes, a manual validity the screen marks stale when it leaves the room, and the
    composer's draft as UI state.
  - `Thread` is keyed by room and message, depends on its room through
    `Frond.Dependency.on(Room, { roomId: key.roomId })`, and derives its replies with a Sorus
    computed over the room's messages.
  - `People` and `Profile`: a thousand profiles read with one `useNodes` list, each going stale
    30 seconds after it landed.
- `src/ui/` is the React screen. `test/` runs the flows against the real server on a free port.
