# Haz un juego con red-sync

[English](GUIDE.md) · **Español**

Vas a hacer *Catch the coin*: hasta 8 jugadores caminan por un tablero y compiten por una moneda. Al final, dos navegadores juegan en la misma sala.

Necesitas:

- [Blood](https://github.com/anomalyco/blood/releases) 0.0.29, la versión con la que se probó esta guía, y Clang 16 o más nuevo.
- Git con acceso a este repositorio, que es privado.
- Algo que sirva archivos. Aquí es Python 3.

## 1. El proyecto

```
coins/
  workspace.blood
  server/   package.blood, game.blood, game_tests.blood, main.blood
  page/     index.html, game.js, red-sync.js
```

`workspace.blood` da los permisos que necesitan las dependencias de red-sync:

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

`server/package.blood` dice lo que usa el servidor. `ffi` y `allow_ffi` son para una llamada al sistema, la que le dice a red-sync la dirección de cada jugador:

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

Fija las versiones, desde dentro de `server`. Si falta un permiso, esto escribe la línea que hay que añadir:

```bash
cd server
blood pkg lock
cd ..
```

## 2. Las reglas

Todo esto va en `server/game.blood`, un trozo detrás de otro.

**El estado de una sala.** Cada jugador tiene un sitio, o `slot`, del 0 al 7:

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

**Quién está.** `fresh` abre la sala. La misma semilla da la misma partida, así que el azar sale de ella. Cuando alguien pierde la conexión, su sitio espera 10 segundos: `online` te avisa del corte y de la vuelta, y `leave` llega cuando se ha ido del todo.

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

**Lo que hacen los jugadores.** `input` solo recuerda qué está pulsado. `tick` se ejecuta 30 veces por segundo y es quien mueve, así nadie camina más rápido por mandar más mensajes.

Un mensaje puede ser cualquier cosa, porque cualquiera puede escribir su propia página. Si `input` leyera `data[0]` de un mensaje vacío, se pararía el servidor entero, con todas sus salas. Por eso mira primero el tamaño, y después el valor.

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

**Lo que ven los jugadores.** `write` se ejecuta 15 veces por segundo para cada jugador. El formato lo eliges tú. Manda todo cada vez: una página lenta se salta estados, y el siguiente tiene que bastar. Si un jugador no debe saber algo, no lo escribas para su `slot`.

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

## 3. Prueba las reglas

Las reglas son funciones normales, así que se prueban sin servidor. La última prueba manda mensajes al azar. Esto es `server/game_tests.blood`:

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

## 4. El servidor

`server/main.blood` lo arranca. Da TLS aunque no haya certificado, porque `serve` lo pide, y `std.os.Libc` para las direcciones:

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

Responde `red-sync: port 9443, ws`. Déjalo en marcha. Ctrl+C lo para.

## 5. La página

Copia [`js/red-sync.js`](../js/red-sync.js) en `page/`. Después escribe `page/index.html`:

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

Y `page/game.js`. Manda un byte cuando cambia una tecla, y dibuja cada estado que llega:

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

## 6. Juega

En otra terminal:

```bash
python3 -m http.server 8000 -d page
```

1. Abre `http://localhost:8000` en un navegador, escribe un nombre y pulsa Play. La página enseña `Room` y seis letras.
2. Ábrela otra vez en otra ventana. Escribe otro nombre y esas seis letras.
3. Muévete con las flechas en cada ventana. Las dos enseñan a los dos jugadores, y quién tiene más monedas.

Usa `localhost` en la dirección, y no `127.0.0.1` ni el archivo directamente: mira [Otros orígenes](#otros-orígenes).

## Certificados

Una página abierta con `https://` solo puede conectarse con `wss://`, que necesita un certificado. Mientras desarrollas no te hace falta. Si quieres probarlo, haz uno para tu ordenador:

```bash
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=localhost \
  -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -addext 'basicConstraints=critical,CA:FALSE' \
  -keyout key.pem -out cert.pem
./coins 9443 cert.pem key.pem
```

Sin `CA:FALSE` el servidor lo rechaza, con `tls.ServerConfigError`.

Cambia la dirección en `game.js` por `wss://localhost:9443`. El navegador no se fía de este certificado, y una página no puede preguntarte: el estado es solo `lost`. Abre `https://localhost:9443` una vez y acepta el aviso. Sale un error 426, que es lo correcto, y desde entonces el juego se conecta.

No metas `key.pem` en Git.

## Otros orígenes

Cualquier página podría intentar jugar a través de tus visitantes. Por eso el servidor solo acepta páginas de su mismo dominio, en cualquier puerto. Las demás reciben un 403, y la página ve `lost`.

- `http://localhost:8000` puede usar `ws://localhost:9443`. `http://127.0.0.1:8000` no: es otro nombre.
- Un archivo abierto con `file://` no tiene dominio, así que no puede conectarse.

Si la página está en otro dominio, como `https://example.com`, permítelo en `main.blood` antes de `serve`. Escríbelo sin `/` al final:

```blood
config.origins = ["https://example.com"]
```

## Producción

Lo más sencillo es poner nginx delante. Él tiene el certificado, sirve la página y pasa `/play` al juego:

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

Sin la línea de `Host`, el servidor cree que la página es de otro dominio y responde 403. El juego se ejecuta con `./coins 9443`, y solo llega a él este ordenador. `game.js` ya usa `/play` cuando la página es `https://`.

red-sync limita lo que puede ocupar cada dirección, y detrás de nginx todos vienen de `127.0.0.1`. Así que dile que se fíe de lo que dice nginx, en `main.blood` antes de `serve`. Entonces solo nginx puede conectarse:

```blood
config.proxy = "127.0.0.1"
```

Sin nginx, dale el certificado al juego y ábrelo a la red, en `main.blood`:

```blood
config.public = true
```

Entonces la dirección en `game.js` es `wss://game.example.com:9443`.

Antes de abrirlo a todo el mundo:

- **Algo tiene que arrancarlo otra vez si se para.** Un error en tus reglas termina el proceso, y escribe `blood trap` con la línea. Basta un servicio de systemd con `Restart=on-failure`.
- **Reiniciar termina todas las salas.** Actualiza cuando juegue poca gente. El certificado que lee el juego también se lee solo al arrancar; con nginx, el juego no se ocupa de él.
- **Cada dirección tiene límites**: 32 conexiones, 8 salas abiertas y 32 códigos equivocados por minuto. Los amigos de una misma casa o colegio los comparten. Para permitir más, `config.limits.per_address = 128`.
- **Las conexiones calladas llenan nginx, no el juego.** nginx no cuenta una conexión hasta que pide algo. [red-frog](https://github.com/DenilsonLab/red-frog/tree/main/deploy) tiene un ejemplo para el cortafuegos, y otro para systemd.
- **Nada de esto para un ataque desde miles de ordenadores.** Para eso, pon delante un servicio como Cloudflare.
- **Cada conexión usa un descriptor de archivo.** Para subir `connections`, sube también `ulimit -n`.

Lo demás que se puede cambiar está en `Config` y `Limits`, al principio de [`server.blood`](../red_sync/server.blood) y [`hub.blood`](../red_sync/hub.blood). Si tu juego lo va a escribir un agente de IA, dale [la skill](../skills/red-sync/SKILL.es.md).
