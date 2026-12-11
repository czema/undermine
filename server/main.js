// The game server: rooms (src/room.js) running the game for pages playing
// online (src/net/online.js), over WebSockets at /play; the messages are in
// src/net/protocol.js. For local development it also serves the game's
// files, so one command runs it all:
//   npm install --prefix server     (once)
//   node --watch server/main.js     then open http://localhost:8080/?online
// --watch restarts it when its code or the game's changes; open pages reload
// once it's back. PORT and HOST: where it listens (8080, 127.0.0.1).
import './env.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
const { Room, TICK } = await import('../src/room.js');
const { readCommand, packOwn, packOther } = await import('../src/net/protocol.js');

const PORT = Number(process.env.PORT) || 8080, HOST = process.env.HOST || '127.0.0.1';
const SNAPSHOT_EVERY = 2; // ticks: 30 snapshots a second
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
	'.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.gltf': 'model/gltf+json', '.wav': 'audio/wav' };
const log = text => console.log(new Date().toISOString().slice(11, 19), text);

// The game's files (on the web server IIS serves them and forwards only
// /play here; not server/ or .git), and /status: the rooms, as JSON.
const server = http.createServer((req, res) => {
	const reply = (code, type = 'text/plain', body = '') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache' }); res.end(body); };
	const url = new URL(req.url, 'http://localhost');
	if (url.pathname === '/status') return reply(200, 'application/json', JSON.stringify(status()));
	let file;
	try { file = path.join(ROOT, decodeURIComponent(url.pathname)); } catch { return reply(400); }
	if (!file.startsWith(ROOT) || /[\\/](server|\.git)([\\/]|$)/i.test(file.slice(ROOT.length - 1))) return reply(404);
	if (file.endsWith(path.sep)) file += 'index.html';
	fs.readFile(file, (err, body) => err ? reply(404) : reply(200, TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', body));
});

// One room for each level being played, opened as its first ship joins
// (a lobby comes later). rooms: name -> Promise of the Room; live: the open ones.
const rooms = new Map(), live = new Set();
function roomFor(name) {
	if (!rooms.has(name)) rooms.set(name, Room.open(name).then(
		room => { live.add(room); return room; },
		err => { rooms.delete(name); throw err; }));
	return rooms.get(name);
}

let nextId = 1;
const wss = new WebSocketServer({ server, path: '/play', maxPayload: 1 << 16 });
wss.on('connection', ws => {
	let room = null, pilot = null, joining = false;
	ws.on('message', async data => {
		let m;
		try { m = JSON.parse(data); } catch { ws.close(1003, 'not JSON'); return; }
		if (pilot && Array.isArray(m.c)) {
			for (const a of m.c.slice(0, 60)) {
				const c = readCommand(a);
				if (c) room.command(pilot, c);
			}
		} else if (!joining && typeof m.join === 'string') {
			joining = true;
			room = /^[\w-]{1,40}$/.test(m.join) ? await roomFor(m.join).catch(() => null) : null;
			if (ws.readyState !== ws.OPEN) return;
			pilot = room?.join(nextId++) ?? null;
			if (!pilot) { ws.send(JSON.stringify(room ? { full: true } : { error: `no level ${m.join}` })); ws.close(); return; }
			pilot.socket = ws;
			ws.send(JSON.stringify({ welcome: { id: pilot.id, tick: room.tick, you: packOwn(pilot.ship), q: pilot.ship.quaternion.toArray() } }));
			log(`${room.name}: ship ${pilot.id} joined (${room.pilots.size} in the room)`);
		}
	});
	ws.on('close', () => {
		if (!pilot) return;
		room.leave(pilot.id);
		log(`${room.name}: ship ${pilot.id} left (${room.pilots.size} in the room)`);
	});
});

// The rooms run by the clock: each wake does the ticks due by then (on
// Windows a timer may wake 15 ms or so late), and every SNAPSHOT_EVERY ticks
// each page gets a snapshot.
let next = performance.now();
(function run() {
	const now = performance.now();
	if (now - next > 1000) next = now; // (held up a second or more: don't race to catch up)
	for (; next <= now; next += TICK * 1000) for (const room of live) {
		room.step();
		if (room.tick % SNAPSHOT_EVERY === 0) snapshot(room);
	}
	setTimeout(run, Math.max(0, next - performance.now()));
})();

// A snapshot (protocol.js) to each page in `room`, except one whose
// connection is backed up: newer ones are coming.
function snapshot(room) {
	const ships = [...room.pilots.values()].map(p => packOther(p.id, p.ship));
	for (const p of room.pilots.values()) {
		if (p.socket.bufferedAmount > 1 << 16) continue;
		p.socket.send(JSON.stringify({ s: room.tick, ack: p.ack, you: packOwn(p.ship), ships: ships.filter(s => s[0] !== p.id) }));
	}
}

const status = () => ({ rooms: [...live].map(r => ({ level: r.name, tick: r.tick, ships: [...r.pilots.values()].map(p =>
	({ id: p.id, position: p.ship.position.toArray(), ack: p.ack, waiting: p.commands.length })) })) });

server.listen(PORT, HOST, () => log(`Undermine server: http://localhost:${PORT}/?online`));
