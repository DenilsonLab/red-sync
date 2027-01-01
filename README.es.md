# red-sync

[English](README.md) · **Español**

Salas y estado en tiempo real para juegos multijugador, escrito en [Blood](https://blood-lang.org). Tú escribes las reglas de tu juego. red-sync pone el resto: salas con código, jugadores, WebSocket con o sin TLS, y volver después de un corte.

El servidor lo decide todo. Los jugadores solo mandan lo que pulsan, y el servidor manda a cada uno lo que ve.

- [Guía](docs/GUIDE.es.md): haz un juego pequeño paso a paso, y juégalo en dos navegadores.
- [Skill](skills/red-sync/SKILL.es.md) para agentes de IA: copia `skills/red-sync` en la carpeta `.claude/skills` de tu juego.

## Tu juego

Un juego son siete funciones. Este enseña a todos el último byte que mandó cada jugador ([`examples/echo`](examples/echo) es el programa entero):

| Función | Cuándo |
|---|---|
| `fresh(seed)` | Se abre una sala |
| `join(slot, name)`, `leave(slot)` | Alguien ocupa o deja un sitio |
| `online(slot, yes)` | Un jugador pierde la conexión, o vuelve |
| `input(slot, data)` | Un mensaje de un jugador. Puede ser cualquier cosa: compruébalo |
| `tick()` | 30 veces por segundo |
| `write(slot, out)` | Lo que ve este jugador, 15 veces por segundo |

```blood
impl red_sync.Game for Echo { ... }

red_sync.serve<Echo>(red_sync.Config { port: 9443, cert: move cert, key: move key })?
```

Añádelo a tu `package.blood`, y ejecuta `blood pkg lock` para ver los permisos que necesita tu `workspace.blood`:

```blood
Dep { name: "red_sync", source: .Git { url: "https://github.com/DenilsonLab/red-sync", rev: "4248875a6c9f8dd1aa40cd6667ffaf76fffc7e1e", path: "red_sync" }, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio] }
```

## Tu página

Copia [`js/red-sync.js`](js/red-sync.js):

```js
import { connect } from "./red-sync.js";

const room = connect("wss://localhost:9443", {
  onWelcome: ({ slot, code }) => {},
  onState: (bytes) => {},      // what `write` wrote
  onStatus: (status) => {},    // online, reconnecting, lost, taken
  onRefused: (reason) => {},   // no-room, full, bad-name, expired, busy
});
room.create("Ann");            // or room.join("ABCD", "Ann")
room.send(Uint8Array.of(7));   // what `input` receives
```

## Qué conviene saber

- 8 jugadores por sala. Quien pierde la conexión tiene 10 segundos para volver a su mismo sitio.
- Solo se conectan páginas del mismo dominio, en cualquier puerto. `origins` permite otras.
- Cada conexión puede mandar 200 mensajes por segundo de hasta 1 KiB. Una lenta se salta estados en vez de acumularlos. No hay límite por dirección IP.
- Un solo hilo mueve todas las salas. Con [red-frog](https://github.com/DenilsonLab/red-frog), 480 jugadores en 60 salas ocuparon el 13 % de un núcleo con TLS.
- Las salas viven en memoria: terminan con el servidor.

## Pruebas

```bash
blood test red_sync/
```

```bash
tests/net.sh
```

La segunda hace conexiones reales con y sin TLS, y necesita Node y OpenSSL.
