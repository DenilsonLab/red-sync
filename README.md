# red-sync

**English** · [Español](README.es.md)

Rooms and real-time state for multiplayer games, written in [Blood](https://blood-lang.org). You write the rules of your game. red-sync does the rest: rooms with a code, players, WebSocket with or without TLS, and coming back after a cut.

The server decides everything. Players only send what they press, and the server sends each of them what they see.

- [Guide](docs/GUIDE.md): make a small game step by step, and play it in two browsers.
- [Skill](skills/red-sync/SKILL.md) for AI agents: copy `skills/red-sync` to the `.claude/skills` folder of your game.

## Your game

A game is seven functions, and three optional ones. This one shows everybody the last byte each player sent ([`examples/echo`](examples/echo) is the whole program):

| Function | When |
|---|---|
| `fresh(seed)` | A room opens |
| `join(slot, name)`, `leave(slot)` | Somebody takes or frees a seat |
| `online(slot, yes)` | A player loses the connection, or comes back |
| `input(slot, data)` | A message from a player. It can be anything: check it |
| `tick()` | 30 times per second |
| `write(slot, out)` | What this player sees, 15 times per second |
| `dismisses(slot)` | Optional: true sends the player away, for example when they don't play |
| `allows(name)` | Optional: false refuses a name |
| `welcome_all()` | Optional: the room that just opened is for anybody, and not for who has the code |

```blood
impl red_sync.Game for Echo { ... }

red_sync.serve<Echo>(red_sync.Config { port: 9443, cert: move cert, key: move key })?
```

Add it to your `package.blood`, and run `blood pkg lock` to see the grants that your `workspace.blood` needs. `allow_ffi` is for one call to the system, which tells the address of each connection:

```blood
Dep { name: "red_sync", source: .Git { url: "https://github.com/DenilsonLab/red-sync", rev: "a2aae1603fe248c0355374caaeb340ecf1f175b6", path: "red_sync" }, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio], allow_ffi: true }
```

## Your page

Copy [`js/red-sync.js`](js/red-sync.js):

```js
import { connect } from "./red-sync.js";

const room = connect("wss://localhost:9443", {
  onWelcome: ({ slot, code }) => {},
  onState: (bytes) => {},      // what `write` wrote
  onStatus: (status) => {},    // online, reconnecting, lost, idle
  onRefused: (reason) => {},   // no-room, full, bad-name, busy, too-many, not-allowed
});
room.create("Ann");            // or room.join("ABCDEF", "Ann"), or room.play("Ann") with anybody
room.send(Uint8Array.of(7));   // what `input` receives
```

## What to know

- 8 players per room. A player who loses the connection has 10 seconds to come back to the same seat.
- Only pages of the same host can connect, on any port. `origins` allows others.
- Each connection can send 200 messages per second of up to 1 KiB, pings included. A slow one misses states instead of piling them up.
- Each IP address can have 32 connections and 8 rooms open, and each minute it can open 32 rooms and try 32 wrong codes. `Limits.per_address` changes all of them. Behind a proxy, set `Config.proxy`, or everybody shares the limits of one address.
- This stops one computer, and not an attack from thousands. For that, put a service such as Cloudflare in front.
- One thread moves all the rooms. With [red-frog](https://github.com/DenilsonLab/red-frog), 480 players in 60 rooms took 13 % of one core with TLS.
- Rooms live in memory: they end with the server.

## Tests

```bash
blood test red_sync/
```

```bash
tests/net.sh
```

The second one makes real connections with and without TLS, and needs Node and OpenSSL.

## License

[MIT](LICENSE).
