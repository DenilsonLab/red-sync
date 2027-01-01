# Make a game with red-sync

**English** · [Español](GUIDE.es.md)

You are going to make *Catch the coin*: up to 8 players walk over a board and race for a coin. At the end, two browsers play it in the same room.

You need:

- [Blood](https://github.com/anomalyco/blood/releases) 0.0.29, the version this guide was tested with, and Clang 16 or newer.
- Git with access to this repository, which is private.
- Something that serves files. Here it is Python 3.

## 1. The project

```
coins/
  workspace.blood
  server/   package.blood, game.blood, game_tests.blood, main.blood
  page/     index.html, game.js, red-sync.js
```

`workspace.blood` gives the permissions that red-sync's own dependencies need:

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

`server/package.blood` says what the server uses. `ffi` and `allow_ffi` are for one call to the system, which tells red-sync the address of each player:

```blood
/// Catch the coin: a small multiplayer game.
Package {
    name: "coins"
    entry: "coins.main"
    caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    ffi: Ffi {}
    deps: [
        Dep { name: "red_sync", source: .Git { url: "https://github.com/DenilsonLab/red-sync", rev: "db17846805b58287a815c6ff7e1d9c3f36a5f050", path: "red_sync" }, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio], allow_ffi: true }
        Dep { name: "tls", source: .Blood, caps: [.Fs] }
        Dep { name: "tls.awslc", source: .Blood, caps: [.Fs, .Random], allow_ffi: true }
    ]
}
```

Lock the versions, from inside `server`. If a permission is missing, this prints the line to add:

```bash
cd server
blood pkg lock
cd ..
```

## 2. The rules

All of this goes in `server/game.blood`, one piece after another.

**The state of a room.** Each player has a seat, or `slot`, from 0 to 7:

```blood
/// The rules: players walk over a board and race for one coin.
namespace coins

const SEATS: u64 = 8
const WIDTH: u64 = 16
const HEIGHT: u64 = 10
/// Steps of time between two moves: 30 / 5 = 6 squares per second.
const PACE: u64 = 5

struct Player {
    here: bool = false,
    online: bool = false,
    name: str = "",
    x: u64 = 0,
    y: u64 = 0,
    /// The direction that is pressed: 0 none, 1 left, 2 right, 3 up, 4 down.
    going: u8 = 0,
    coins: u8 = 0,
}

pub struct Coins {
    players: Vec<Player>,
    coin_x: u64,
    coin_y: u64,
    steps: u64,
    rng: std.rand.Rng,
}

fn Coins.drop_coin(mut g: Coins) {
    g.coin_x = g.rng.below(WIDTH)
    g.coin_y = g.rng.below(HEIGHT)
}
```

**Who is there.** `fresh` opens the room. The same seed gives the same game, so chance comes from it. When somebody loses the connection, their seat waits for 10 seconds: `online` tells you about the cut and the return, and `leave` comes when they are gone for good.

```blood
impl red_sync.Game for Coins {
    fn fresh(seed: u64) -> Self {
        let players: Vec<Player> = []
        for _ in 0..SEATS { players.push(Player {}) }
        let g = Coins { players, coin_x: 0, coin_y: 0, steps: 0, rng: std.rand.seeded(seed) }
        g.drop_coin()
        g
    }

    fn join(mut g: Self, slot: u64, name: str) {
        g.players[slot] = Player { here: true, online: true, name: name.clone(), x: slot * 2, y: HEIGHT / 2 }
    }

    fn online(mut g: Self, slot: u64, yes: bool) {
        g.players[slot].online = yes
        // Nobody is pressing anything while the connection is cut.
        g.players[slot].going = 0
    }

    fn leave(mut g: Self, slot: u64) { g.players[slot] = Player {} }
```

**What players do.** `input` only remembers what is pressed. `tick` runs 30 times per second and does the moving, so nobody walks faster by sending more messages.

A message can be anything, because anybody can write their own page. If `input` read `data[0]` of an empty message, the whole server would stop, with every room in it. So it checks the length first, and then the value.

```blood
    fn input(mut g: Self, slot: u64, data: [u8]) {
        if data.len == 1 && data[0] <= 4 { g.players[slot].going = data[0] }
    }

    fn tick(mut g: Self) {
        g.steps += 1
        if g.steps % PACE != 0 { return }
        for i in 0..SEATS {
            if !g.players[i].here { continue }
            let x = g.players[i].x
            let y = g.players[i].y
            match g.players[i].going {
                1 => { if x > 0 { x -= 1 } },
                2 => { if x + 1 < WIDTH { x += 1 } },
                3 => { if y > 0 { y -= 1 } },
                4 => { if y + 1 < HEIGHT { y += 1 } },
                _ => (),
            }
            g.players[i].x = x
            g.players[i].y = y
            if x == g.coin_x && y == g.coin_y {
                // The number has to fit in one byte.
                if g.players[i].coins < 255 { g.players[i].coins += 1 }
                g.drop_coin()
            }
        }
    }
```

**What players see.** `write` runs 15 times per second for each player. You choose the format. Send everything each time: a slow page misses some states, and the next one has to be enough. If a player must not know something, don't write it for their `slot`.

```blood
    /// The coin, and then every player: slot, online, x, y, coins, and the name after its length.
    fn write(g: Self, _slot: u64, mut out: std.bytes.Bytes) {
        out.push_byte(g.coin_x.to_u8())
        out.push_byte(g.coin_y.to_u8())
        for i in 0..SEATS {
            if !g.players[i].here { continue }
            out.push_byte(i.to_u8())
            out.push_byte(if g.players[i].online { 1 } else { 0 })
            out.push_byte(g.players[i].x.to_u8())
            out.push_byte(g.players[i].y.to_u8())
            out.push_byte(g.players[i].coins)
            out.push_byte(g.players[i].name.len().to_u8())
            out.push_str(g.players[i].name)
        }
    }
}
```

## 3. Test the rules

The rules are plain functions, so they can be tested without a server. The last test sends random messages. This is `server/game_tests.blood`:

```blood
namespace coins

fn run(mut g: Coins, steps: u64) { for _ in 0..steps { g.tick() } }

test "a player walks and stops at the edge" {
    let g = Coins.fresh(1)
    g.join(0, "Ann")
    g.input(0, [2])
    run(mut g, PACE)
    assert g.players[0].x == 1
    run(mut g, PACE * 100)
    assert g.players[0].x == WIDTH - 1
}

test "the first one to touch the coin gets it" {
    let g = Coins.fresh(1)
    g.join(0, "Ann")
    g.coin_x = 1
    g.coin_y = HEIGHT / 2
    g.input(0, [2])
    run(mut g, PACE)
    assert g.players[0].coins == 1
}

test "no message can break the game" (_seed: u64, mut t: std.Tape) {
    let g = Coins.fresh(1)
    g.join(0, "Ann")
    for _ in 0..50 {
        let data: Vec<u8> = []
        for _ in 0..t.pick(4) { data.push(t.pick(256).to_u8()) }
        g.input(0, data)
        g.tick()
    }
    let out = std.bytes.Bytes.new()
    g.write(0, mut out)
    assert out.len() == 2 + 6 + 3
}
```

```bash
blood test server/
```

## 4. The server

`server/main.blood` starts it. It provides TLS even when there is no certificate, because `serve` asks for it, and `std.os.Libc` for the addresses:

```blood
/// coins PORT [CERT KEY]
namespace coins

fn main() needs { std.sys.Clock, std.sys.Env, std.sys.Fs, std.sys.Net, std.sys.Poll, std.sys.Random, std.sys.Signals, std.sys.Stdio } fails { std.sys.IoError, tls.Error, tls.ServerConfigError, std.Malformed, std.Overflow } {
    provide { tls.awslc.Sys, tls.awslc.Live, std.os.Libc } {
        let args = std.os.args()
        let config = red_sync.Config { port: std.num.parse_u16(args[0])? }
        if args.len() == 3 {
            config.cert = std.sys.Fs.read(args[1])?
            config.key = std.sys.Fs.read(args[2])?
        }
        red_sync.serve<Coins>(move config)?
    }
}
```

```bash
blood build coins.main --release -o coins
./coins 9443
```

It answers `red-sync: port 9443, ws`. Leave it running. Ctrl+C stops it.

## 5. The page

Copy [`js/red-sync.js`](../js/red-sync.js) to `page/`. Then write `page/index.html`:

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Catch the coin</title>
<style>
  body { font: 16px system-ui, sans-serif; max-width: 640px; margin: 2rem auto; padding: 0 1rem; }
  canvas { width: 100%; background: #eee; }
</style>
<form id="enter">
  <label>Name <input id="name" maxlength="12" required></label>
  <label>Code <input id="code" maxlength="6" placeholder="empty: new room"></label>
  <button>Play</button>
</form>
<p id="status" role="status"></p>
<canvas id="board" width="640" height="400"></canvas>
<ul id="players"></ul>
<script type="module" src="game.js"></script>
</html>
```

And `page/game.js`. It sends a byte when a key changes, and draws each state that arrives:

```js
import { connect } from "./red-sync.js";

const SQUARE = 40;
const COLORS = ["#c33", "#36c", "#283", "#a3a", "#b60", "#088", "#555", "#840"];
const KEYS = { ArrowLeft: 1, ArrowRight: 2, ArrowUp: 3, ArrowDown: 4 };
const REFUSED = {
  "no-room": "There is no room with that code.",
  "full": "That room is full.",
  "bad-name": "Write a name of 1 to 12 characters.",
  "busy": "The server is full. Try again later.",
  "too-many": "Too many tries, or too many rooms. Wait a minute.",
};

const $ = (id) => document.getElementById(id);
const pen = $("board").getContext("2d");
const utf8 = new TextDecoder();
let me = -1, code = "", going = 0;

const say = (text) => { $("status").textContent = text; };
const entered = (yes) => { $("enter").hidden = yes; };

// While developing, the server is on its own port. In production, it is behind the page's own address.
const url = location.protocol === "https:" ? `wss://${location.host}/play` : `ws://${location.hostname}:9443`;

const room = connect(url, {
  onWelcome: (seat) => {
    me = seat.slot;
    code = seat.code;
    entered(true);
    // After a cut, the server has forgotten what was pressed.
    room.send(Uint8Array.of(going));
  },
  onState: draw,
  onStatus: (status) => {
    if (status === "online") say(`Room ${code}`);
    if (status === "reconnecting") say("Connection lost. Coming back…");
    if (status === "lost") { say("There is no connection to the server."); entered(false); }
  },
  onRefused: (reason) => { say(REFUSED[reason] ?? reason); entered(false); },
});

$("enter").onsubmit = (e) => {
  e.preventDefault();
  document.activeElement.blur();
  if ($("code").value) room.join($("code").value, $("name").value);
  else room.create($("name").value);
};

function press(way) {
  if (way === going) return;
  going = way;
  room.send(Uint8Array.of(way));
}
addEventListener("keydown", (e) => {
  if (me < 0 || !KEYS[e.key]) return;
  e.preventDefault();
  press(KEYS[e.key]);
});
addEventListener("keyup", (e) => { if (KEYS[e.key] === going) press(0); });
addEventListener("blur", () => press(0));
addEventListener("pagehide", () => room.leave());

/** Reads what `write` wrote, in the same order. */
function draw(b) {
  pen.clearRect(0, 0, 640, 400);
  pen.fillStyle = "gold";
  pen.beginPath();
  pen.arc((b[0] + 0.5) * SQUARE, (b[1] + 0.5) * SQUARE, 12, 0, 7);
  pen.fill();
  const lines = [];
  for (let at = 2; at < b.length;) {
    const [slot, online, x, y, coins, length] = b.subarray(at, at + 6);
    const name = utf8.decode(b.subarray(at + 6, at + 6 + length));
    at += 6 + length;
    pen.globalAlpha = online ? 1 : 0.3;
    pen.fillStyle = COLORS[slot];
    pen.fillRect(x * SQUARE + 4, y * SQUARE + 4, SQUARE - 8, SQUARE - 8);
    const li = document.createElement("li");
    // `textContent`, never `innerHTML`: another person wrote this name.
    li.textContent = `${name}${slot === me ? " (you)" : ""}: ${coins}`;
    li.style.color = COLORS[slot];
    lines.push(li);
  }
  pen.globalAlpha = 1;
  $("players").replaceChildren(...lines);
}
```

## 6. Play

In another terminal:

```bash
python3 -m http.server 8000 -d page
```

1. Open `http://localhost:8000` in a browser, write a name and press Play. The page shows `Room` and six letters.
2. Open it again in another window. Write another name and those six letters.
3. Move with the arrows in each window. Both show the two players, and who has more coins.

Use `localhost` in the address, and not `127.0.0.1` or the file itself: see [Other origins](#other-origins).

## Certificates

A page opened with `https://` can only connect with `wss://`, which needs a certificate. While developing you don't need it. To try it anyway, make one for your computer:

```bash
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=localhost \
  -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -addext 'basicConstraints=critical,CA:FALSE' \
  -keyout key.pem -out cert.pem
./coins 9443 cert.pem key.pem
```

Without `CA:FALSE` the server refuses it, with `tls.ServerConfigError`.

Change the address in `game.js` to `wss://localhost:9443`. The browser doesn't trust this certificate, and a page can't ask you about it: the status is only `lost`. Open `https://localhost:9443` once and accept the warning. You get an error 426, which is right, and from then on the game connects.

Don't put `key.pem` in Git.

## Other origins

Any page could try to play through your visitors. That is why the server only accepts pages from its own host, on any port. The others get a 403, and the page sees `lost`.

- `http://localhost:8000` can use `ws://localhost:9443`. `http://127.0.0.1:8000` can't: it is another name.
- A file opened with `file://` has no host, so it can't connect.

If the page is on another host, such as `https://example.com`, allow it in `main.blood` before `serve`. Write it without a final `/`:

```blood
config.origins = ["https://example.com"]
```

## Production

The simplest way is to put nginx in front. It has the certificate, serves the page, and passes `/play` to the game:

```nginx
server {
    listen 443 ssl;
    server_name game.example.com;
    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;
    root /path/to/coins/page;

    location /play {
        proxy_pass http://127.0.0.1:9443;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
}
```

Without the `Host` line, the server thinks that the page is from another host and answers 403. The game runs with `./coins 9443`, and only this computer reaches it. `game.js` already uses `/play` when the page is `https://`.

red-sync limits what each address can take, and behind nginx everybody comes from `127.0.0.1`. So tell it to believe what nginx says, in `main.blood` before `serve`. Then only nginx can connect:

```blood
config.proxy = "127.0.0.1"
```

Without nginx, give the certificate to the game and open it to the network, in `main.blood`:

```blood
config.public = true
```

Then the address in `game.js` is `wss://game.example.com:9443`.

Before you open it to everybody:

- **Something has to start it again if it stops.** An error in your rules ends the process, and prints `blood trap` with the line. A systemd service with `Restart=on-failure` is enough.
- **A restart ends every room.** Update when few people are playing. The certificate that the game reads is also read only at the start; with nginx, it isn't the game's business.
- **Each address has limits**: 32 connections, 8 rooms open, and 32 wrong codes per minute. Friends in the same house or school share them. To allow more, `config.limits.per_address = 128`.
- **Silent connections fill nginx, not the game.** nginx doesn't count a connection until it asks for something. [red-frog](https://github.com/DenilsonLab/red-frog/tree/main/deploy) has an example for the firewall, and for systemd.
- **Nothing here stops an attack from thousands of computers.** For that, put a service such as Cloudflare in front.
- **Each connection uses a file descriptor.** To raise `connections`, raise `ulimit -n` too.

What else can be changed is in `Config` and `Limits`, at the top of [`server.blood`](../red_sync/server.blood) and [`hub.blood`](../red_sync/hub.blood). If an AI agent is going to write your game, give it [the skill](../skills/red-sync/SKILL.md).
