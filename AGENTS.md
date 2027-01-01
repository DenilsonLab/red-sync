# Working on red-sync

This is how to change the library. To make a game with it, read [the skill](skills/red-sync/SKILL.md).

## Folders

| Path | What |
|---|---|
| `red_sync/game.blood` | The `Game` trait |
| `red_sync/hub.blood` | Rooms, seats, codes and tokens. No sockets |
| `red_sync/guests.blood` | What each address has open, and what it has tried. No sockets |
| `red_sync/wire.blood` | The WebSocket handshake and frames. No sockets |
| `red_sync/server.blood` | `Config`, `serve`, sockets, TLS and time limits |
| `js/red-sync.js` | The browser client. No dependencies, no build |
| `examples/echo` | The smallest game. `tests/net.sh` runs it |
| `docs`, `skills`, `README*.md` | Each one in English and in Spanish (`.es.md`) |

## Checks

Blood 0.0.29, Clang, Node 22 and OpenSSL. Run both after any change:

```bash
blood test red_sync/
```

```bash
tests/net.sh
```

To run one test: `blood test red_sync/ -k "ten seconds"`. `tests/net.sh` uses ports 9101 to 9103, and writes in `out/`.

## Rules

- The game [red-frog](https://github.com/DenilsonLab/red-frog) depends on this. Don't change `Game`, `Config`, the protocol or the JS client's callbacks without being asked to.
- The protocol is in `server.blood` and in `js/red-sync.js`, and the skill describes it. Change all of them together.
- The server must not trap, whatever arrives: a trap ends every room. Bytes from the network get a test, in `wire_tests.blood` or in the hostile bytes of `tests/net.mjs`.
- What one visitor can take has a limit, per connection and per address. A new way to take something needs one too, and a check in `tests/net.mjs` that tries to pass it.
- Rooms and frames stay without sockets, so they can be tested alone.
- Grants go only in the root `workspace.blood`. After changing a `Dep`, run `blood pkg lock` inside the folder of that package, and commit `package.lock`.
- Code, comments, tests, commits and text on screen are in English. Only the `.es.md` documents are in Spanish. Code samples are the same in both.
- Change both languages together. Run every sample that you change.
- Don't change the measured load in the README without measuring again.
- Never commit certificates or keys. `*.pem` and `out/` are ignored.
