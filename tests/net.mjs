// Real connections against the echo example. Run with tests/net.sh.
import net from "node:net";
import tls from "node:tls";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { connect } from "../js/red-sync.js";

const [port, secure] = [Number(process.argv[2]), process.argv[3] === "wss"];
const url = `${secure ? "wss" : "ws"}://localhost:${port}`;
const ca = secure ? readFileSync(process.env.NODE_EXTRA_CA_CERTS) : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, f, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (f()) return;
  assert.fail(`never happened: ${what}`);
};

const player = () => {
  const p = { log: [], state: [], codes: [] };
  p.room = connect(url, {
    onWelcome: (w) => { p.seat = w; p.log.push(w.again ? "again" : "welcome"); },
    onState: (b) => { p.state = [...b]; },
    onStatus: (s) => p.log.push(s),
    onRefused: (r) => p.log.push(r),
  });
  return p;
};
const raw = () => new Promise((ok, no) => {
  const s = secure ? tls.connect({ port, host: "localhost", ca }, () => ok(s)) : net.connect({ port, host: "127.0.0.1" }, () => ok(s));
  s.got = Buffer.alloc(0); s.over = false;
  s.on("data", (d) => { s.got = Buffer.concat([s.got, d]); });
  s.on("close", () => { s.over = true; }); s.on("error", no);
});
const HELLO = "GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";
const frame = (...b) => Buffer.from([0x82, 0x80 | b.length, 0, 0, 0, 0, ...b]);

const checks = {
  async "two players see each other"() {
    const a = player(); a.room.create("Ana");
    await until("a room", () => a.seat);
    const b = player(); b.room.join(a.seat.code.toLowerCase(), "Beto");
    await until("a seat", () => b.seat?.slot === 1);
    assert(b.room.send(Uint8Array.of(77)));
    await until("77", () => String(a.state) === "0,0,1,77");
    b.room.leave();
    await until("Beto leaves", () => String(a.state) === "0,0");
    a.room.leave();
  },
  async "refusals arrive"() {
    const a = player(); a.room.join("ZZZZ", "Ana");
    await until("no-room", () => a.log.includes("no-room"));
    const b = player(); b.room.create("   ");
    await until("bad-name", () => b.log.includes("bad-name"));
  },
  async "everything in one packet, or byte by byte"() {
    const s = await raw();
    s.write(Buffer.concat([Buffer.from(HELLO), frame(1, 65, 110, 97)]));
    await until("a welcome", () => s.got.includes("\r\n\r\n") && s.got.length > 155);
    s.destroy();
    const t = await raw();
    for (const c of Buffer.concat([Buffer.from(HELLO), frame(1, 65)])) { t.write(Buffer.of(c)); await sleep(1); }
    await until("a welcome", () => t.got.length > 155);
    t.destroy();
  },
  async "hostile bytes only close their own connection"() {
    const a = player(); a.room.create("Ana");
    await until("a room", () => a.seat);
    const big = Buffer.concat([Buffer.from([0x82, 0xfe, 0xff, 0xff, 0, 0, 0, 0]), Buffer.alloc(3000)]);
    const bad = [Buffer.from("\0\x01\x02garbage\r\n\r\n"), Buffer.alloc(40000, 65), Buffer.from("GET / HTTP/1.1\r\nHost: x\r\n\r\n"),
      ...[big, Buffer.from([0x82, 1, 7]), Buffer.from([0xff, 0xff, 0xff]), frame(), frame(9), frame(3), frame(2, 65), frame(4, 1), frame(3, ...Array(20).fill(65))]
        .map((f) => Buffer.concat([Buffer.from(HELLO), f]))];
    await Promise.all(bad.map(async (b, i) => {
      const s = await raw(); s.on("error", () => {});
      s.write(b);
      await until(`hostile ${i} is closed`, () => s.over);
    }));
    a.room.send(Uint8Array.of(5));
    await until("Ana still plays", () => String(a.state) === "0,5");
    a.room.leave();
  },
  async "too many messages close the connection"() {
    const s = await raw(); s.on("error", () => {});
    s.write(Buffer.concat([Buffer.from(HELLO), frame(1, 65), ...Array(400).fill(frame(4, 1))]));
    await until("closed", () => s.over);
  },
  async "a cut player comes back to the same seat"() {
    const real = globalThis.WebSocket; let last;
    globalThis.WebSocket = class extends real { constructor(u) { super(u); last = this; } };
    const a = player(); a.room.create("Ana");
    await until("a room", () => a.seat);
    a.room.send(Uint8Array.of(42));
    await until("42", () => String(a.state) === "0,42");
    a.state = [];
    last.close();
    await until("again", () => a.log.includes("again"));
    await until("the same state", () => String(a.state) === "0,42");
    assert.deepEqual(a.log, ["welcome", "online", "reconnecting", "again", "online"]);
    globalThis.WebSocket = real;
    a.room.leave();
  },
  async "a slow reader doesn't delay the others"() {
    const s = await raw(); s.write(Buffer.concat([Buffer.from(HELLO), frame(1, 65)])); s.pause();
    const a = player(); a.room.create("Ana"); await until("a room", () => a.seat);
    for (let n = 1; n < 20; n++) { a.room.send(Uint8Array.of(n)); const t = Date.now(); await until("echo", () => a.state[1] === n); assert(Date.now() - t < 200); }
    s.destroy(); a.room.leave();
  },
  async "someone who never speaks is closed"() {
    const s = await raw(); s.on("error", () => {});
    await until("closed", () => s.over, 12_000);
  },
  async "a silent player is cut after six seconds"() {
    const s = await raw(); s.on("error", () => {});
    s.write(Buffer.concat([Buffer.from(HELLO), frame(1, 65)]));
    const t = Date.now();
    await until("closed", () => s.over, 9_000);
    assert(Date.now() - t > 5_000);
  },
};

// Independent of each other, so they share the time.
const results = await Promise.allSettled(Object.entries(checks).map(async ([name, f]) => {
  if (name.startsWith("a cut")) await sleep(3000); // it replaces the global WebSocket
  await f();
}));
Object.keys(checks).forEach((name, i) => console.log(results[i].status === "fulfilled" ? "pass" : "FAIL", name, results[i].reason?.message ?? ""));
process.exit(results.some((r) => r.status === "rejected") ? 1 : 0);
