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
const { readCommand, packYou, packRoom, writeSnapshot, sendArg } = await import('../src/net/protocol.js');
const { levelData } = await import('../src/data.js');

const PORT = Number(process.env.PORT) || 8080, HOST = process.env.HOST || '127.0.0.1';
const SNAPSHOT_EVERY = 2; // ticks: 30 snapshots a second
const RESPAWN = 3;        // seconds before a destroyed ship is back
const END_HOLD = 7;       // seconds from the sector's end to the next (the pages' ride out, or the blast)
const FAR = 200;          // robots further than this from a ship are sent it FAR_EVERY times less often
const FAR_EVERY = 8;
const MAX_EVENTS = 500;   // a page's events waiting, at most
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

// What a room draws, plays and shows its pilots (room.js env), recorded as
// events for their pages: to all of them, or to one ship's (`to`, its id;
// -id: all but that one's). Sounds with no place are its own (the hurt
// sound). A ship's guns are heard and seen only by the other pages: its
// own fires them itself (net/online.js), sounds with no place included.
function headless(pilots) {
	const send = (to, target, method, args) => {
		for (const p of pilots.values()) if (p.ready && (!to || to === p.id || -to > 0 && -to !== p.id) && p.events.length < MAX_EVENTS) p.events.push([target, method, ...args.map(sendArg)]);
	};
	const sounds = to => ({
		play: (name, pos) => send(pos ? 0 : to, 'sfx', 'play', [name, pos]),
		playFile: (file, pos, vol) => send(pos ? 0 : to, 'sfx', 'playFile', [file, pos, vol]),
		playId: (id, pos, vol) => send(pos ? 0 : to, 'sfx', 'playId', [id, pos, vol]),
	});
	const effects = {
		clips: new Map(), // (room.js fills it: a clip it hasn't isn't played)
		playClip(id, pos, size, silent) { if (!this.clips.has(id)) return false; send(0, 'fx', 'playClip', [id, pos, size, silent]); return true; },
		flash: (...a) => send(0, 'fx', 'flash', a),
		sparks: (...a) => send(0, 'fx', 'sparks', a),
		spawn: (...a) => send(0, 'fx', 'spawn', a),
		track: () => ({}), // (shots' lights: the pages light their own)
		untrack() {},
	};
	return {
		headless: true, effects, sfx: sounds(0),
		forShip: id => ({
			sfx: sounds(id), hud: { message: (...a) => send(id, 'hud', 'message', a), flash: (...a) => send(id, 'hud', 'flash', a) },
			gunSfx: { play: (name, pos) => pos && send(-id, 'sfx', 'play', [name, pos]), playFile: (f, pos, vol) => pos && send(-id, 'sfx', 'playFile', [f, pos, vol]),
				playId: (n, pos, vol) => pos && send(-id, 'sfx', 'playId', [n, pos, vol]) },
			gunFx: { flash: (...a) => send(-id, 'fx', 'flash', a) },
		}),
	};
}

// One room for each game, opened as its first ship joins with the level it
// starts on, closed when its last leaves (a lobby comes later). rooms: that
// level -> Promise of the Room; live: the open ones.
const rooms = new Map(), live = new Set();
function roomFor(name) {
	if (!rooms.has(name)) {
		const pilots = new Map();
		rooms.set(name, Room.open(name, headless(pilots), { seed: (Math.random() * 1e9) | 0, respawn: RESPAWN }).then(
			room => { room.pilots = pilots; room.key = name; live.add(room); return room; },
			err => { rooms.delete(name); throw err; }));
	}
	return rooms.get(name);
}
function close(room) {
	rooms.delete(room.key);
	live.delete(room);
	log(`${room.key}: closed`);
}

const sendJSON = (p, m) => p.socket.readyState === p.socket.OPEN && p.socket.send(JSON.stringify(m));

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
		} else if (pilot && m.ready !== undefined) {
			// The page has the room's level: from its next snapshot, all of the room.
			if (m.ready === room.name && room.level) Object.assign(pilot, { ready: true, sent: {}, events: [] });
		} else if (!joining && typeof m.join === 'string') {
			joining = true;
			room = /^[\w-]{1,40}$/.test(m.join) ? await roomFor(m.join).catch(() => null) : null;
			if (ws.readyState !== ws.OPEN) return;
			pilot = room?.join(nextId++) ?? null;
			if (!pilot) { ws.send(JSON.stringify(room ? { full: true } : { error: `no level ${m.join}` })); ws.close(); return; }
			Object.assign(pilot, { socket: ws, ready: false, sent: {}, events: [] });
			sendJSON(pilot, { welcome: { id: pilot.id, level: room.name, depth: room.depth } });
			log(`${room.key}: ship ${pilot.id} joined (${room.pilots.size} in the room)`);
		}
	});
	ws.on('close', () => {
		if (!pilot) return;
		room.leave(pilot.id);
		log(`${room.key}: ship ${pilot.id} left (${room.pilots.size} in the room)`);
		if (!room.pilots.size) close(room);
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
		if (!room.level || room.over) continue; // (loading the next level, or no more)
		room.step();
		if (room.tick % SNAPSHOT_EVERY === 0) snapshot(room);
		if (room.ended) endSector(room);
	}
	setTimeout(run, Math.max(0, next - performance.now()));
})();

// A snapshot (protocol.js) to each page in `room` that has its level, except
// one whose connection is backed up (what's changed goes in a later one).
// Robots far from a page's ship are sent it less often.
function snapshot(room) {
	const packed = packRoom(room), n = room.tick / SNAPSHOT_EVERY;
	for (const p of room.pilots.values()) {
		if (!p.ready || p.socket.bufferedAmount > 1 << 16) continue;
		const at = p.ship.position;
		const hold = (kind, r) => kind === 'robots' && (r.id + n) % FAR_EVERY !== 0 && Math.hypot(r.d[0] - at.x, r.d[1] - at.y, r.d[2] - at.z) > FAR;
		p.socket.send(writeSnapshot(room.tick, p.ack, packYou(p.ship, p.arsenal, p.life), packed, p.sent, p.events, hold));
		p.events = [];
	}
}

// The sector is over (every ship still flying is out, or the mine blew):
// after the pages' ride out (or the blast), the room goes on to the next
// level, and so do the pages; with none, the game is over.
function endSector(room) {
	room.endAt ??= room.tick + END_HOLD / TICK;
	if (room.tick < room.endAt || room.going) return;
	room.going = true;
	const m = /^level(\d+)$/.exec(room.name);
	const name = m && `level${String(Number(m[1]) + 1).padStart(2, '0')}`;
	(name ? levelData(name).catch(() => null) : Promise.resolve(null)).then(async data => {
		if (!data) {
			room.over = true;
			for (const p of room.pilots.values()) sendJSON(p, { level: null, depth: room.depth });
			log(`${room.key}: all sectors clear`);
			return;
		}
		await room.load(name, room.depth + 1);
		for (const p of room.pilots.values()) {
			Object.assign(p, { ready: false, events: [] });
			sendJSON(p, { level: name, depth: room.depth });
		}
		log(`${room.key}: on to ${name}`);
	}).catch(err => { room.over = true; log(`${room.key}: ${err.message}`); }).finally(() => { room.endAt = null; room.going = false; });
}

const status = () => ({ rooms: [...live].map(r => ({ game: r.key, level: r.name, tick: r.tick, robots: r.enemies?.list.length,
	ships: [...r.pilots.values()].map(p => ({ id: p.id, position: p.ship.position.toArray(), alive: p.ship.alive, ack: p.ack, waiting: p.commands.length })) })) });

server.listen(PORT, HOST, () => log(`Undermine server: http://localhost:${PORT}/?online`));
export { rooms }; // (for test/online.test.mjs)
