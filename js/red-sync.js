// The browser side of red-sync. It keeps the connection, and comes back after a cut.
//
//   const room = connect("wss://localhost:9443", { onWelcome, onState, onStatus, onRefused });
//   room.create("Ann");            // or room.join("ABCDEF", "Ann"), or room.play("Ann")
//   room.send(new Uint8Array([1]))  // what the game's `input` receives

const text = new TextEncoder();
const REASONS = ["", "no-room", "full", "bad-name", "expired", "busy", "too-many", "not-allowed"];
const CODE = 6, TAKEN = 4001, REFUSED = 4002, IDLE = 4003, RULES = 1008, DONE = 1000;
// The server keeps the seat for 10 seconds.
const GIVE_UP_MS = 10_000, SILENCE_MS = 5_000, TRY_MS = 4_000;

/**
 * `onWelcome({ slot, code, again })`: there is a seat, new or recovered (`again`).
 * `onState(bytes)`: what the game wrote for this player.
 * `onStatus("online" | "reconnecting" | "lost" | "idle")`: "lost" means that the seat is gone, and
 * "idle" that the game freed it because nobody was playing. "taken" would mean that it continues
 * in another connection, but only this one knows its token.
 * `onRefused("no-room" | "full" | "bad-name" | "busy" | "too-many" | "not-allowed")`: an expired
 * seat is "lost". "not-allowed" means that the game doesn't want that name.
 * "too-many" means that this address has to wait a minute, or leave some of its rooms.
 */
export function connect(url, on) {
  let ws = null, seat = null, cutAt = 0, retry = 0, watch = 0, heard = 0, closed = false;

  const message = (kind, ...parts) => {
    const all = [Uint8Array.of(kind), ...parts];
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of all) { out.set(p, at); at += p.length; }
    return out;
  };

  const drop = () => {
    clearTimeout(retry);
    clearInterval(watch);
    if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; ws.close(); }
    ws = null;
  };

  const end = (status) => { drop(); seat = null; on.onStatus?.(status); };

  // Called once per cut, and after each failed attempt.
  const cut = () => {
    drop();
    if (closed) return;
    if (!seat) return on.onStatus?.("lost");
    if (!cutAt) { cutAt = Date.now(); on.onStatus?.("reconnecting"); }
    if (Date.now() - cutAt > GIVE_UP_MS) return end("lost");
    retry = setTimeout(() => open(message(3, text.encode(seat.code), seat.token)), 400);
  };

  const open = (first) => {
    drop();
    closed = false;
    heard = Date.now();
    const mine = (ws = new WebSocket(url));
    mine.binaryType = "arraybuffer";
    mine.onopen = () => mine.send(first);
    mine.onclose = (e) => {
      if (e.code === TAKEN) return end("taken");
      if (e.code === IDLE) return end("idle");
      if (e.code === REFUSED || e.code === RULES || e.code === DONE) return end("lost");
      cut();
    };
    mine.onmessage = ({ data }) => {
      heard = Date.now();
      const b = new Uint8Array(data);
      if (b[0] === 18) return on.onState?.(b.subarray(1));
      if (b[0] === 17) {
        const again = seat !== null;
        seat = { slot: b[1], code: String.fromCharCode(...b.subarray(2, 2 + CODE)), token: b.slice(2 + CODE, 18 + CODE) };
        cutAt = 0;
        on.onWelcome?.({ slot: seat.slot, code: seat.code, again });
        on.onStatus?.("online");
      } else if (b[0] === 19) {
        const back = seat !== null;
        drop();
        seat = null;
        if (back) on.onStatus?.("lost"); else on.onRefused?.(REASONS[b[1]] ?? "busy");
      }
    };
    // A dead network gives no error for minutes: silence tells sooner.
    watch = setInterval(() => {
      if (Date.now() - heard > (mine.readyState === 1 && seat ? SILENCE_MS : TRY_MS)) cut();
    }, 500);
  };

  return {
    create: (name) => { seat = null; cutAt = 0; open(message(1, text.encode(name))); },
    join: (code, name) => {
      const c = text.encode(code);
      // The server would read a shorter code together with the name.
      if (c.length !== CODE) return on.onRefused?.("no-room");
      seat = null; cutAt = 0; open(message(2, c, text.encode(name)));
    },
    /** With anybody: a seat in an open room, or in a new one. */
    play: (name) => { seat = null; cutAt = 0; open(message(6, text.encode(name))); },
    /** Sends bytes to the game. Returns whether there was a connection for them. */
    send: (bytes) => {
      if (!seat || ws?.readyState !== 1 || cutAt) return false;
      ws.send(message(4, bytes));
      return true;
    },
    leave: () => {
      closed = true;
      if (ws?.readyState === 1) ws.send(message(5));
      drop();
      seat = null;
    },
  };
}
