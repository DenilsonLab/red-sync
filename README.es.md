# red-sync

[English](README.md) · **Español**

Salas y estado en tiempo real para juegos multijugador, escrito en [Blood](https://blood-lang.org). Tú escribes las reglas de tu juego. red-sync pone el resto: salas con código, jugadores, WebSocket con o sin TLS, y volver después de un corte.

El servidor lo decide todo. Los jugadores solo mandan lo que pulsan, y el servidor manda a cada uno lo que ve.

- [Guía](docs/GUIDE.es.md): haz un juego pequeño paso a paso, y juégalo en dos navegadores.
- [Skill](skills/red-sync/SKILL.es.md) para agentes de IA: copia `skills/red-sync` en la carpeta `.claude/skills` de tu juego.

## Tu juego

Un juego son siete funciones, y tres opcionales. Este enseña a todos el último byte que mandó cada jugador ([`examples/echo`](examples/echo) es el programa entero):

| Función | Cuándo |
|---|---|
| `fresh(seed)` | Se abre una sala |
| `join(slot, name)`, `leave(slot)` | Alguien ocupa o deja un sitio |
| `online(slot, yes)` | Un jugador pierde la conexión, o vuelve |
| `input(slot, data)` | Un mensaje de un jugador. Puede ser cualquier cosa: compruébalo |
| `tick()` | 30 veces por segundo |
| `write(slot, out)` | Lo que ve este jugador, 15 veces por segundo |
| `dismisses(slot)` | Opcional: true echa al jugador, por ejemplo cuando no juega |
| `allows(name)` | Opcional: false rechaza un nombre |
| `welcome_all()` | Opcional: la sala que se acaba de abrir es para cualquiera, y no para quien tenga el código |

```blood
impl red_sync.Game for Echo { ... }

red_sync.serve<Echo>(red_sync.Config { port: 9443, cert: move cert, key: move key })?
```

Añádelo a tu `package.blood`, y ejecuta `blood pkg lock` para ver los permisos que necesita tu `workspace.blood`. `allow_ffi` es para una llamada al sistema, la que dice la dirección de cada conexión:

```blood
Dep { name: "red_sync", source: .Git { url: "https://github.com/DenilsonLab/red-sync", rev: "a2aae1603fe248c0355374caaeb340ecf1f175b6", path: "red_sync" }, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio], allow_ffi: true }
```

## Tu página

Copia [`js/red-sync.js`](js/red-sync.js):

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

## Qué conviene saber

- 8 jugadores por sala. Quien pierde la conexión tiene 10 segundos para volver a su mismo sitio.
- Solo se conectan páginas del mismo dominio, en cualquier puerto. `origins` permite otras.
- Cada conexión puede mandar 200 mensajes por segundo de hasta 1 KiB, contando los ping. Una lenta se salta estados en vez de acumularlos.
- Cada dirección IP puede tener 32 conexiones y 8 salas abiertas, y en un minuto puede abrir 32 salas y probar 32 códigos equivocados. `Limits.per_address` cambia todo eso. Detrás de un proxy, pon `Config.proxy`, o todos comparten los límites de una sola dirección.
- Esto frena a un ordenador, no un ataque desde miles. Para eso, pon delante un servicio como Cloudflare.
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

## Licencia

[MIT](LICENSE).
