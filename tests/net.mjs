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
// Each one comes from its own address, unless it says which.
let last = 0;
const raw = (localAddress = `127.0.1.${++last}`, to = port) => new Promise((ok, no) => {
  const s = secure ? tls.connect({ port: to, host: "127.0.0.1", servername: "localhost", localAddress, ca }, () => ok(s)) : net.connect({ port: to, host: "127.0.0.1", localAddress }, () => ok(s));
  s.got = Buffer.alloc(0); s.over = false;
  s.on("data", (d) => { s.got = Buffer.concat([s.got, d]); });
  s.on("close", () => { s.over = true; }); s.on("error", no);
});
const HELLO = "GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";
const frame = (...b) => Buffer.from([0x82, 0x80 | b.length, 0, 0, 0, 0, ...b]);
// What the server says to the first message of a new connection: [17, ...] or [19, reason].
const ask = async (from, first, to, hello = HELLO) => {
  const s = await raw(from, to); s.on("error", () => {});
  s.write(Buffer.concat([Buffer.from(hello), frame(...first)]));
  const head = () => s.got.indexOf("\r\n\r\n") + 4;
  await until("an answer", () => s.over || (head() > 3 && s.got.length > head() + 2));
  s.answer = [...s.got.subarray(head() + 2)];
  return s;
};
const TOO_MANY = [19, 6];

const checks = {
  async "two players see each other"() {
    const a = player(); a.room.create("Ann");
    await until("a room", () => a.seat);
    const b = player(); b.room.join(a.seat.code.toLowerCase(), "Ben");
    await until("a seat", () => b.seat?.slot === 1);
    assert(b.room.send(Uint8Array.of(77)));
    await until("77", () => String(a.state) === "0,0,1,77");
    b.room.leave();
    await until("Ben leaves", () => String(a.state) === "0,0");
    a.room.leave();
  },
  async "two strangers play together"() {
    const a = player(); a.room.play("Ann");
    await until("a room", () => a.seat);
    const c = player(); c.room.create("Cleo");
    await until("a room for friends", () => c.seat);
    const b = player(); b.room.play("Ben");
    await until("the other seat", () => b.seat);
    assert.equal(b.seat.code, a.seat.code); assert.notEqual(c.seat.code, a.seat.code);
    for (const p of [a, b, c]) p.room.leave();
  },
  async "who plays with anybody has limits too"() {
    const all = []; for (let i = 0; i < 33; i++) { const s = await ask("127.0.9.1", [6, 65]); all.push(s.answer[0]); s.destroy(); await sleep(5); }
    assert.deepEqual([all[31], all[32]], [17, 19]);
  },
  async "refusals arrive"() {
    const a = player(); a.room.join("ZZZZZZ", "Ann");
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
    const a = player(); a.room.create("Ann");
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
    await until("Ann still plays", () => String(a.state) === "0,5");
    a.room.leave();
  },
  async "too many messages close the connection"() {
    const s = await raw(); s.on("error", () => {});
    s.write(Buffer.concat([Buffer.from(HELLO), frame(1, 65), ...Array(400).fill(frame(4, 1))]));
    await until("closed", () => s.over);
  },
  async "pings and pieces of messages count too"() {
    for (const kind of [0x89, 0x8a, 0x00]) {
      const s = await raw(); s.on("error", () => {});
      s.write(Buffer.concat([Buffer.from(HELLO), frame(1, 65), Buffer.from([0x02, 0x80, 0, 0, 0, 0]), ...Array(400).fill(Buffer.from([kind, 0x80, 0, 0, 0, 0]))]));
      await until(`${kind} is closed`, () => s.over, 1500);
    }
  },
  async "one address can't take every connection"() {
    const many = await Promise.allSettled(Array.from({ length: 40 }, () => raw("127.0.2.1")));
    for (const m of many) m.value?.on("error", () => {});
    await sleep(500);
    assert.equal(many.filter((m) => m.value && !m.value.over).length, 32);
    assert.equal((await ask("127.0.2.2", [1, 65])).answer[0], 17);
    for (const m of many) m.value?.destroy();
    await sleep(300);
    assert.equal((await ask("127.0.2.1", [1, 65])).answer[0], 17);
  },
  async "one address can't take every room"() {
    const mine = []; for (let i = 0; i < 9; i++) mine.push(await ask("127.0.3.1", [1, 65]));
    assert.deepEqual(mine.map((s) => s.answer[0]), [...Array(8).fill(17), 19]);
    assert.deepEqual(mine[8].answer.slice(0, 2), TOO_MANY);
    const other = await ask("127.0.3.2", [1, 65]);
    assert.equal(other.answer[0], 17);
    for (const s of [...mine, other]) s.destroy();
  },
  async "one address can't guess codes"() {
    const host = await ask("127.0.4.1", [1, 65]), code = host.answer.slice(2, 8);
    for (let i = 0; i < 32; i++) assert.deepEqual((await ask("127.0.4.2", [2, ...Buffer.from("QQQQQQ"), 66])).answer.slice(0, 2), [19, 1]);
    assert.deepEqual((await ask("127.0.4.2", [2, ...code, 66])).answer.slice(0, 2), TOO_MANY);
    assert.equal((await ask("127.0.4.3", [2, ...code, 66])).answer[0], 17);
  },
  async "behind a proxy, each visitor is who the proxy says"() {
    if (secure) return;
    const hello = (from) => HELLO.replace("\r\n\r\n", `\r\nX-Forwarded-For: ${from}\r\n\r\n`);
    const rooms = async (to, source, from) => {
      const all = []; for (let i = 0; i < 9; i++) all.push(await ask(source, [1, 65], to, hello(from(i))));
      const n = all.filter((s) => s.answer[0] === 17).length;
      for (const s of all) s.destroy();
      return n;
    };
    const proxied = Number(process.argv[4]);
    assert.equal(await rooms(proxied, "127.0.0.1", (i) => `10.0.0.${i}`), 9);
    assert.equal(await rooms(proxied, "127.0.0.1", (i) => `10.0.1.${i}, 10.0.2.1`), 8);
    // Nobody else can say who they are.
    assert.equal(await rooms(proxied, "127.0.5.1", (i) => `10.0.3.${i}`), 8);
    assert.equal(await rooms(port, "127.0.5.2", (i) => `10.0.4.${i}`), 8);
    const lost = await raw("127.0.0.1", proxied); lost.on("error", () => {}); lost.write(HELLO);
    await until("a proxy that says nothing is refused", () => lost.over);
    assert(lost.got.includes("HTTP/1.1 400 "));
    const held = []; for (let i = 0; i < 33; i++) { const s = await raw("127.0.0.1", proxied); s.on("error", () => {}); s.write(hello("10.0.9.9")); held.push(s); }
    await until("too many", () => held[32].over);
    assert(held[32].got.includes("HTTP/1.1 429 ") && !held[31].over);
    for (const s of held) s.destroy();
  },
  async "a game can send a player away"() {
    const a = player(); a.room.create("Ann");
    await until("a room", () => a.seat);
    a.room.send(Uint8Array.of(255));
    await until("idle", () => a.log.includes("idle"));
    await sleep(600);
    assert.deepEqual(a.log, ["welcome", "online", "idle"]);
  },
  async "a cut player comes back to the same seat"() {
    const real = globalThis.WebSocket; let last;
    globalThis.WebSocket = class extends real { constructor(u) { super(u); last = this; } };
    const a = player(); a.room.create("Ann");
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
    const a = player(); a.room.create("Ann"); await until("a room", () => a.seat);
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
