---
name: red-sync
description: Use when making or changing a multiplayer game with red-sync (Blood rooms over WebSocket), when a file mentions `red_sync.Game`, `red_sync.serve`, `red_sync.Config` or `js/red-sync.js`, or when its page stays in "lost", gets 403 or 1008, or its server stops with a trap.
---

# red-sync

**English** · [Español](SKILL.es.md)

The game runs on the server, in one Blood type that implements `red_sync.Game`. Pages send what is pressed and draw what they receive. red-sync does rooms, codes, seats, WebSocket, TLS and coming back after a cut.

[The guide](https://github.com/DenilsonLab/red-sync/blob/main/docs/GUIDE.md) has a whole game with its page. For Blood itself: `blood guide`, `blood map --sig 'std.rand.*'`, `blood show X`. Made and tested with Blood 0.0.29.

## Project

`workspace.blood`, at the root. Grants only work here:

```blood
Workspace {
    members: ["server"]
    grants: [
        Grant { via: ["red_sync", "http"], source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Grant { via: ["red_sync", "http", "schedule"], source: .Blood, caps: [.Clock] }
        Grant { via: ["red_sync", "tls.io"], source: .Blood, caps: [.Fs, .Net] }
    ]
}
```

`server/package.blood`:

```blood
Package {
    name: "mygame"
    entry: "mygame.main"
    caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    ffi: Ffi {}
    deps: [
        Dep { name: "red_sync", source: .Git { url: "https://github.com/DenilsonLab/red-sync", rev: "db17846805b58287a815c6ff7e1d9c3f36a5f050", path: "red_sync" }, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio], allow_ffi: true }
        Dep { name: "tls", source: .Blood, caps: [.Fs] }
        Dep { name: "tls.awslc", source: .Blood, caps: [.Fs, .Random], allow_ffi: true }
    ]
}
```

Run `blood pkg lock` inside `server/`, and commit `package.lock`. `rev` is a full commit hash; there are no tags. `ffi` and `allow_ffi` are for one call to the system, which tells the address of each connection.

`server/main.blood`, complete. Only `main` can provide TLS, and it is needed without certificates too:

```blood
namespace mygame

/// How many times each seat pressed.
struct Clicks { count: [u8; 8], here: [bool; 8] }

impl red_sync.Game for Clicks {
    fn fresh(_seed: u64) -> Self { Clicks { count: [0; 8], here: [false; 8] } }
    fn join(mut g: Self, slot: u64, _name: str) {
        g.here[slot] = true
        g.count[slot] = 0
    }
    fn online(mut _g: Self, _slot: u64, _yes: bool) {}
    fn leave(mut g: Self, slot: u64) { g.here[slot] = false }
    fn input(mut g: Self, slot: u64, data: [u8]) {
        if data.len == 1 && data[0] == 1 && g.count[slot] < 255 { g.count[slot] += 1 }
    }
    fn tick(mut _g: Self) {}
    fn write(g: Self, _slot: u64, mut out: std.bytes.Bytes) {
        for i in 0..8u64 {
            if g.here[i] { out.push_bytes([i.to_u8(), g.count[i]]) }
        }
    }
}

fn main() needs { std.sys.Clock, std.sys.Net, std.sys.Poll, std.sys.Random, std.sys.Signals, std.sys.Stdio } fails { std.sys.IoError, tls.Error, tls.ServerConfigError, std.Malformed } {
    provide { tls.awslc.Sys, tls.awslc.Live, std.os.Libc } {
        red_sync.serve<Clicks>(red_sync.Config { port: 9443 })?
    }
}
```

`blood build mygame.main --release -o mygame && ./mygame` prints `red-sync: port 9443, ws`.

## When each function runs

| Function | When |
|---|---|
| `fresh(seed)` | A room opens. `std.rand.seeded(seed)` gives all the chance a game needs |
| `join(slot, name)` | A seat is taken. `slot` is the lowest free one, from 0, and is used again later: reset everything |
| `input(slot, data)` | As soon as a message arrives, up to 200 per second and player. Store it, and move things in `tick` |
| `tick()` | 30 times per second, also while everybody is offline |
| `write(slot, out)` | After every second `tick`, once per connected player. It must be the whole state: a slow page misses some |
| `online(slot, no)` | The connection was cut. The seat stays for 10 seconds: release what was pressed |
| `online(slot, yes)` | The player is back. It can come without a `no` before it, and doesn't come after `join` |
| `leave(slot)` | The player left, or didn't come back. A room with nobody closes, and no function is called for that |
| `dismisses(slot)` | Optional, after every `tick`. True frees the seat, and the page gets `idle`. Count in `tick` how long nobody presses anything, and start again in `join` |
| `allows(name)` | Optional, with no game: it is asked before anybody gets a seat. The name comes clean. False gives the page `not-allowed` |
| `welcome_all()` | Optional, once after `fresh`, if the room opened with `play`. Nobody knows each other there: start by yourself, and don't wait for a host |

## `Config`

| Field | Default | |
|---|---|---|
| `port` | 9443 | |
| `public` | false | `false`: only 127.0.0.1. `true`: every IPv4 interface |
| `cert`, `key` | empty | The PEM contents, not paths. Empty: `ws://`. Read once, at the start |
| `origins` | empty | Other origins whose pages can connect, exactly as the browser sends them: `https://example.com`, without a final `/` |
| `limits` | `Limits { rooms: 256, seats: 8, grace_ms: 10_000, per_address: 32 }` | More `seats` need room for them in the game. The JS client gives up after 10 seconds, whatever `grace_ms` says. `per_address`: see below |
| `rate`, `send_every` | 30, 2 | Ticks per second, and ticks per state. 0 counts as 1 |
| `connections` | 1000 | More are closed on arrival. Each one is a file descriptor: check `ulimit -n` |
| `proxy` | empty | The IPv4 address of a proxy in front, as text: `127.0.0.1`. It has to send `X-Forwarded-For`, and red-sync takes the last address in it. Without the header, 400. Others who send it are ignored |

## Limits per address

`limits.per_address` is N connections at once. It also allows N / 4 rooms open, and per minute N rooms created and N wrong codes. Over the connections, the connection closes on arrival, or gets a 429 behind a proxy. Over the rest, `too-many`. 0 takes all these limits out: use it for load tests, which come from one address.

People who share an address share its limits: a school, an office, some phone networks. If that is your public, raise N. An IPv6 visitor, who only comes through a proxy, counts by the first half of the address.

## The page

Copy `js/red-sync.js`. It works in browsers and in Node 22: `const room = connect("ws://localhost:9443", { onWelcome, onState, onStatus, onRefused })`.

- `onWelcome({ slot, code, again })`: there is a seat. `again` is true after a cut: send again what is pressed.
- `onState(bytes)`: a `Uint8Array` with what `write` wrote.
- `onStatus("online")`: right after each `onWelcome`. `"reconnecting"`: the connection was cut, and it is trying to come back.
- `onStatus("lost")`: it is over. No server, a 403, a broken rule, or no seat to come back to. Nothing says which: look at the browser's console.
- `onStatus("idle")`: the game sent this player away, with `dismisses`. Show the menu again.
- `onStatus("taken")`: the seat continues in another connection. This client keeps its token to itself, so it isn't expected.
- `onRefused(reason)`: `no-room`, `full` (8 players), `bad-name` (1 to 12 characters, and one that can be seen), `busy` (256 rooms), `too-many` (this address has too many rooms, or tried too much: wait a minute), `not-allowed` (the game refused the name, with `allows`). `expired` exists in the protocol, but this client turns it into `lost`.
- `room.create(name)`, `room.join(code, name)`: the code has 6 letters, in any case. `room.play(name)` takes a free seat in a room for anybody, or opens one, and never enters a room made with `create`. It counts as a room created in the limits. Call `leave()` first if there is a seat, or it stays taken for 10 seconds.
- `room.send(bytes)`: a `Uint8Array` of up to 1023 bytes. Returns false, and sends nothing, without a seat or a connection.
- `room.leave()`: frees the seat now. It calls nothing back. Call it on `pagehide`. Reloading the page loses the seat.

## Rules that keep the server up

**A trap in any function ends the process, with every room.** Index out of range, overflow, a negative `u64`, `to_u8()` above 255, division by zero.

- In `input`, check `data.len` before `data[0]`, and every value before using it as an index, a position or an amount. Empty messages arrive.
- Put a limit on everything that grows: points, `Vec`s, positions. Check before you subtract: `if x > 0 { x -= 1 }`.
- Never believe a position or a score from a page. Accept only what is pressed.
- In `write`, leave out what this `slot` must not know. Hiding it in the page hides nothing.
- Names are written by strangers and can hold `<b>`. red-sync takes out the characters that don't show, and numbers the ones that are repeated in a room: `Ann`, `Ann 2`. Show them with `textContent`.
- Don't block or loop for long: one thread moves all the rooms.

## Tests

- Call the functions directly, in `server/main_tests.blood`: `let g = Clicks.fresh(1)`, `g.join(0, "Ann")`, `g.input(0, [1])`, `g.tick()`, `assert g.count[0] == 1`. Run `blood test server/`.
- Always add one that sends random bytes to `input`: `test "no message can break the game" (_seed: u64, mut t: std.Tape) { ... }`, with `t.pick(256)` for each byte. The guide has it whole.
- Then play it with two browser pages, or two `connect` in Node. `http://localhost` and `ws://localhost` need no certificates.

## Protocol, for other clients

WebSocket 13, any path, no extensions. Binary messages, masked, whose first byte is the kind. Names are UTF-8.

| From | Message |
|---|---|
| Client, first | `1` name · `2` code(6) name · `3` code(6) token(16), to come back · `6` name, to play with anybody |
| Client, then | `4` data, for `input` · `5` leave |
| Server | `17` slot(1) code(6) token(16) · `18` state · `19` reason(1), and it closes |

Reasons: 1 no-room, 2 full, 3 bad-name, 4 expired, 5 busy, 6 too-many, 7 not-allowed. Close codes: 1000 after leaving, 1001 the server stops, 1008 a broken rule, 4001 taken, 4002 refused, 4003 idle. The first message has to arrive within 10 seconds of connecting. The server sends a ping every 2 seconds, and cuts who says nothing for 6: answer with pong. Without an `Origin` header there is no origin check. Text messages, more than 1024 bytes with the kind, or more than 200 frames per second close with 1008. Pings, pongs and pieces of a message count.

## Errors

| What you see | Cause |
|---|---|
| `authority approval required`, `needs blood pkg lock` | A `Dep`, a `Grant` or the lock is missing. Copy the lines that it prints, and run `blood pkg lock` inside `server/` |
| `does not resolve to a workspace member` | A `.Path` dependency outside this workspace. Use `.Git` |
| `needs std.os.Libc`, `package does not declare capability .Ffi` | `ffi: Ffi {}` in your `package.blood`, `allow_ffi: true` in the `Dep`, or `std.os.Libc` in `provide` is missing |
| `this call needs tls.Tls` | `serve` is outside `provide { ... }` |
| `blood failure: tls.ServerConfigError` | The key isn't the certificate's, or the certificate is `CA:TRUE`, as `openssl req -x509` makes it. Add `-addext basicConstraints=critical,CA:FALSE` |
| `blood failure: std.Malformed` | `proxy` isn't an address |
| `blood failure: std.sys.IoError` | The port is in use, or a file can't be read |
| `blood trap: ...`, exit 101 | A mistake in the game. The line is in the message |
| `lost` at once, 403 | The page's host isn't the server's: `127.0.0.1` isn't `localhost`, and `file://` has no host. Or a proxy doesn't pass `Host` |
| `lost` at once, no 403 | No server there, `ws://` against `wss://`, or a certificate that the browser doesn't trust |
| `lost` at once, 400 or 429 | Behind a proxy: it doesn't send `X-Forwarded-For`, or this visitor has too many connections. 429 for everybody: `proxy` isn't set |
| `lost` while playing | More than 200 messages per second, or one too long. Send only changes |

## Limits

Rooms live in the memory of one process, and end with it. There are no accounts, public rooms, chat or spectators. The limits per address stop one computer, and not thousands: for that, put a service such as Cloudflare in front. State goes out whole, without compression: keep it small.
