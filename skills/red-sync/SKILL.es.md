---
name: red-sync
description: Úsala al hacer o cambiar un juego multijugador con red-sync (salas en Blood por WebSocket), cuando un archivo menciona `red_sync.Game`, `red_sync.serve`, `red_sync.Config` o `js/red-sync.js`, o cuando su página se queda en "lost", recibe un 403 o un 1008, o su servidor se para con un trap.
---

# red-sync

[English](SKILL.md) · **Español**

El juego se ejecuta en el servidor, en un solo tipo de Blood que implementa `red_sync.Game`. Las páginas mandan lo que se pulsa y dibujan lo que reciben. red-sync hace las salas, los códigos, los sitios, el WebSocket, el TLS y volver después de un corte.

[La guía](https://github.com/DenilsonLab/red-sync/blob/main/docs/GUIDE.es.md) tiene un juego entero con su página. Para Blood: `blood guide`, `blood map --sig 'std.rand.*'`, `blood show X`. Hecho y probado con Blood 0.0.29.

## Proyecto

`workspace.blood`, en la raíz. Los permisos (`Grant`) solo funcionan aquí:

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

Ejecuta `blood pkg lock` dentro de `server/`, y guarda `package.lock` en Git. `rev` es un hash de commit completo; no hay etiquetas. `ffi` y `allow_ffi` son para una llamada al sistema, la que dice la dirección de cada conexión.

`server/main.blood`, completo. Solo `main` puede dar TLS, y hace falta también sin certificados:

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

`blood build mygame.main --release -o mygame && ./mygame` escribe `red-sync: port 9443, ws`.

## Cuándo se ejecuta cada función

| Función | Cuándo |
|---|---|
| `fresh(seed)` | Se abre una sala. `std.rand.seeded(seed)` da todo el azar que necesita un juego |
| `join(slot, name)` | Alguien ocupa un sitio. `slot` es el más bajo que esté libre, desde 0, y se vuelve a usar: reinícialo todo |
| `input(slot, data)` | En cuanto llega un mensaje, hasta 200 por segundo y jugador. Guárdalo, y mueve las cosas en `tick` |
| `tick()` | 30 veces por segundo, también mientras todos están desconectados |
| `write(slot, out)` | Después de uno de cada dos `tick`, una vez por jugador conectado. Tiene que ser el estado entero: una página lenta se salta algunos |
| `online(slot, no)` | Se cortó la conexión. El sitio se guarda 10 segundos: suelta lo que estaba pulsado |
| `online(slot, yes)` | El jugador ha vuelto. Puede llegar sin un `no` antes, y no llega después de `join` |
| `leave(slot)` | El jugador se fue, o no volvió. Una sala sin nadie se cierra, y no se llama a ninguna función por eso |
| `dismisses(slot)` | Opcional, después de cada `tick`. True deja libre el sitio, y la página recibe `idle`. Cuenta en `tick` cuánto lleva sin pulsar nada, y empieza de cero en `join` |
| `allows(name)` | Opcional, sin partida: se pregunta antes de dar un sitio. El nombre llega limpio. Con false, la página recibe `not-allowed` |
| `welcome_all()` | Opcional, una vez después de `fresh`, si la sala se abrió con `play`. Ahí nadie se conoce: empieza solo, sin esperar a un anfitrión |

## `Config`

| Campo | Por defecto | |
|---|---|---|
| `port` | 9443 | |
| `public` | false | `false`: solo 127.0.0.1. `true`: todas las interfaces IPv4 |
| `cert`, `key` | vacío | El contenido de los PEM, no las rutas. Vacío: `ws://`. Se leen una vez, al arrancar |
| `origins` | vacío | Otros orígenes cuyas páginas pueden conectarse, tal como los manda el navegador: `https://example.com`, sin `/` al final |
| `limits` | `Limits { rooms: 256, seats: 8, grace_ms: 10_000, per_address: 32 }` | Más `seats` necesitan espacio en el juego. El cliente de JS se rinde a los 10 segundos, diga lo que diga `grace_ms`. `per_address`: mira más abajo |
| `rate`, `send_every` | 30, 2 | Ticks por segundo, y ticks por estado. 0 cuenta como 1 |
| `connections` | 1000 | Las que pasen de ahí se cierran al llegar. Cada una es un descriptor de archivo: mira `ulimit -n` |
| `proxy` | vacío | La dirección IPv4 de un proxy que esté delante, como texto: `127.0.0.1`. Tiene que mandar `X-Forwarded-For`, y red-sync usa la última dirección que lleve. Sin la cabecera, 400. A los demás que la mandan no se les hace caso |

## Límites por dirección

`limits.per_address` son N conexiones a la vez. También permite N / 4 salas abiertas, y por minuto N salas creadas y N códigos equivocados. Si se pasa de conexiones, la conexión se cierra al llegar, o recibe un 429 detrás de un proxy. Si se pasa de lo demás, `too-many`. Con 0 no hay ninguno de estos límites: úsalo en pruebas de carga, que salen de una sola dirección.

Quienes comparten dirección comparten sus límites: un colegio, una oficina, algunas redes de móvil. Si ese es tu público, sube N. Un visitante con IPv6, que solo llega a través de un proxy, cuenta por la primera mitad de su dirección.

## La página

Copia `js/red-sync.js`. Funciona en navegadores y en Node 22: `const room = connect("ws://localhost:9443", { onWelcome, onState, onStatus, onRefused })`.

- `onWelcome({ slot, code, again })`: hay un sitio. `again` es true después de un corte: manda otra vez lo que está pulsado.
- `onState(bytes)`: un `Uint8Array` con lo que escribió `write`.
- `onStatus("online")`: justo después de cada `onWelcome`. `"reconnecting"`: se cortó la conexión, y está intentando volver.
- `onStatus("lost")`: se acabó. No hay servidor, un 403, una regla rota, o ningún sitio al que volver. Nada dice cuál: mira la consola del navegador.
- `onStatus("idle")`: el juego echó a este jugador, con `dismisses`. Enseña otra vez el menú.
- `onStatus("taken")`: el sitio sigue en otra conexión. Este cliente no comparte su token, así que no se espera.
- `onRefused(reason)`: `no-room`, `full` (8 jugadores), `bad-name` (de 1 a 12 caracteres, y alguno que se vea), `busy` (256 salas), `too-many` (esta dirección tiene demasiadas salas, o probó demasiado: hay que esperar un minuto), `not-allowed` (el juego rechazó el nombre, con `allows`). `expired` existe en el protocolo, pero este cliente lo convierte en `lost`.
- `room.create(name)`, `room.join(code, name)`: el código tiene 6 letras, mayúsculas o minúsculas. `room.play(name)` toma un sitio libre en una sala para cualquiera, o abre una, y nunca entra en una sala hecha con `create`. En los límites cuenta como una sala creada. Si ya hay un sitio, llama antes a `leave()`, o seguirá ocupado 10 segundos.
- `room.send(bytes)`: un `Uint8Array` de hasta 1023 bytes. Devuelve false, y no manda nada, sin sitio o sin conexión.
- `room.leave()`: deja el sitio ya. No llama a nada. Úsalo en `pagehide`. Al recargar la página se pierde el sitio.

## Reglas para que el servidor no se caiga

**Un trap en cualquier función termina el proceso, con todas las salas.** Índice fuera de rango, desbordamiento, un `u64` negativo, `to_u8()` por encima de 255, división por cero.

- En `input`, mira `data.len` antes de `data[0]`, y cada valor antes de usarlo como índice, posición o cantidad. Llegan mensajes vacíos.
- Pon un límite a todo lo que crece: puntos, `Vec`, posiciones. Comprueba antes de restar: `if x > 0 { x -= 1 }`.
- Nunca te creas una posición o una puntuación de una página. Acepta solo lo que se pulsa.
- En `write`, deja fuera lo que este `slot` no debe saber. Esconderlo en la página no esconde nada.
- Los nombres los escriben desconocidos y pueden llevar `<b>`. red-sync quita los caracteres que no se ven, y numera los que se repiten en una sala: `Ann`, `Ann 2`. Enséñalos con `textContent`.
- No bloquees ni hagas bucles largos: un solo hilo mueve todas las salas.

## Pruebas

- Llama a las funciones directamente, en `server/main_tests.blood`: `let g = Clicks.fresh(1)`, `g.join(0, "Ann")`, `g.input(0, [1])`, `g.tick()`, `assert g.count[0] == 1`. Ejecuta `blood test server/`.
- Añade siempre una que mande bytes al azar a `input`: `test "no message can break the game" (_seed: u64, mut t: std.Tape) { ... }`, con `t.pick(256)` para cada byte. La guía la tiene entera.
- Después juégalo con dos páginas, o con dos `connect` en Node. `http://localhost` y `ws://localhost` no necesitan certificados.

## Protocolo, para otros clientes

WebSocket 13, cualquier ruta, sin extensiones. Mensajes binarios, con máscara, cuyo primer byte es el tipo. Los nombres van en UTF-8.

| De | Mensaje |
|---|---|
| Cliente, el primero | `1` nombre · `2` código(6) nombre · `3` código(6) token(16), para volver · `6` nombre, para jugar con cualquiera |
| Cliente, después | `4` datos, para `input` · `5` irse |
| Servidor | `17` slot(1) código(6) token(16) · `18` estado · `19` motivo(1), y cierra |

Motivos: 1 no-room, 2 full, 3 bad-name, 4 expired, 5 busy, 6 too-many, 7 not-allowed. Códigos de cierre: 1000 después de irse, 1001 el servidor se para, 1008 una regla rota, 4001 taken, 4002 rechazado, 4003 idle. El primer mensaje tiene que llegar antes de 10 segundos desde la conexión. El servidor manda un ping cada 2 segundos, y corta a quien no dice nada en 6: contesta con pong. Sin cabecera `Origin` no se comprueba el origen. Los mensajes de texto, más de 1024 bytes contando el tipo, o más de 200 tramas por segundo cierran con 1008. Cuentan los ping, los pong y los trozos de un mensaje.

## Errores

| Lo que ves | Causa |
|---|---|
| `authority approval required`, `needs blood pkg lock` | Falta un `Dep`, un `Grant` o el lock. Copia las líneas que escribe, y ejecuta `blood pkg lock` dentro de `server/` |
| `does not resolve to a workspace member` | Una dependencia `.Path` fuera de este workspace. Usa `.Git` |
| `needs std.os.Libc`, `package does not declare capability .Ffi` | Falta `ffi: Ffi {}` en tu `package.blood`, `allow_ffi: true` en el `Dep`, o `std.os.Libc` en `provide` |
| `this call needs tls.Tls` | `serve` está fuera de `provide { ... }` |
| `blood failure: tls.ServerConfigError` | La clave no es la del certificado, o el certificado es `CA:TRUE`, como los hace `openssl req -x509`. Añade `-addext basicConstraints=critical,CA:FALSE` |
| `blood failure: std.Malformed` | `proxy` no es una dirección |
| `blood failure: std.sys.IoError` | El puerto está ocupado, o no se puede leer un archivo |
| `blood trap: ...`, salida 101 | Un error en el juego. La línea está en el mensaje |
| `lost` enseguida, 403 | El dominio de la página no es el del servidor: `127.0.0.1` no es `localhost`, y `file://` no tiene dominio. O un proxy no pasa `Host` |
| `lost` enseguida, sin 403 | No hay servidor ahí, `ws://` contra `wss://`, o un certificado del que el navegador no se fía |
| `lost` enseguida, 400 o 429 | Detrás de un proxy: no manda `X-Forwarded-For`, o este visitante tiene demasiadas conexiones. 429 para todos: falta `proxy` |
| `lost` mientras se juega | Más de 200 mensajes por segundo, o uno demasiado largo. Manda solo los cambios |

## Límites

Las salas viven en la memoria de un proceso, y terminan con él. No hay cuentas, salas públicas, chat ni espectadores. Los límites por dirección frenan a un ordenador, no a miles: para eso, pon delante un servicio como Cloudflare. El estado va entero y sin comprimir: que sea pequeño.
