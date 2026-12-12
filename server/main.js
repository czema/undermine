// The game server: games (rooms: src/room.js) for pages playing online
// (src/net/online.js), over WebSockets at /play; the messages are in
// src/net/protocol.js. This thread keeps the pages' connections and the
// lobby (the games, for the foyer to list and pages to create and join); the
// rooms run in worker threads (server/rooms.js), each new game on the one
// with fewest. For local development it also serves the
// game's files, so one command runs it all:
//   npm install --prefix server     (once)
//   node --watch server/main.js     then open http://localhost:8080/
// --watch restarts it when its code or the game's changes; open pages reload
// once it's back. PORT and HOST: where it listens (8080, 127.0.0.1); WORKERS:
// threads running rooms (one per core but this one's; 0: in this one).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { WebSocketServer } from 'ws';
import { host, log } from './rooms.js'; // (here too: --watch watches what's imported here)
const { RULES } = await import('../src/room.js');

const PORT = Number(process.env.PORT) || 8080, HOST = process.env.HOST || '127.0.0.1';
const WORKERS = Math.max(0, Number(process.env.WORKERS ?? os.availableParallelism() - 1) || 0);
const BACKED_UP = 1 << 16; // bytes waiting to go to a page: no snapshots until they've gone
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
	'.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.gltf': 'model/gltf+json', '.wav': 'audio/wav' };

// The game's files (on the web server IIS serves them and forwards only
// /play here; not server/ or .git), and /status: the games, as JSON.
const server = http.createServer((req, res) => {
	const reply = (code, type = 'text/plain', body = '') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache' }); res.end(body); };
	const url = new URL(req.url, 'http://localhost');
	if (url.pathname === '/status') return reply(200, 'application/json', JSON.stringify(lobby()));
	let file;
	try { file = path.join(ROOT, decodeURIComponent(url.pathname)); } catch { return reply(400); }
	if (!file.startsWith(ROOT) || /[\\/](server|\.git)([\\/]|$)/i.test(file.slice(ROOT.length - 1))) return reply(404);
	if (file.endsWith(path.sep)) file += 'index.html';
	fs.readFile(file, (err, body) => err ? reply(404) : reply(200, TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', body));
});

// The threads running rooms: { send, games: how many }. A thread that fails
// ends its games (their pages reload, back to the lobby) and is replaced.
const hosts = WORKERS ? Array.from({ length: WORKERS }, worker) : [{ send: host(fromHost), games: 0 }];
function worker() {
	const w = new Worker(new URL('./rooms.js', import.meta.url));
	const h = { send: m => w.postMessage(m), games: 0 };
	w.on('message', fromHost);
	w.on('error', err => {
		log(`rooms thread: ${err.stack ?? err}`);
		for (const g of games.values()) if (g.host === h) { games.delete(g.id); for (const id of g.ships) pages.get(id)?.ws.close(); }
		hosts[hosts.indexOf(h)] = worker();
	});
	return h;
}

// The games: id -> { id, rules, level, depth, between (levels), over,
// ships: their ids, in the order they joined (the first is the game's host:
// when it leaves, the next), members: every player it has had (guid ->
// name: they may come back even once it's closed), policy (JOIN), password,
// host: the thread running it }; the pages in them: ship id -> { id, ws,
// game, busy, name, guid }. A game with no ships left is gone.
// JOIN: who may join a game: anyone (open), only its members (closed: and
// anyone before its first level, once games wait for their host), or anyone
// with its password (restricted).
// A player's guid (kept in its browser) says it's the same player again;
// it's made by the page, so a player can always come back as a new one.
const games = new Map(), pages = new Map();
let nextGame = 1, nextShip = 1;
const JOIN = ['open', 'closed', 'restricted'];
const hostOf = g => pages.get(g.ships.values().next().value);
const lobby = () => [...games.values()].map(g => ({ id: g.id, rules: g.rules, level: g.level, depth: g.depth, between: !!g.between, over: g.over,
	ships: g.ships.size, max: RULES[g.rules].ships, policy: g.policy, host: hostOf(g)?.name ?? '' }));
function open(rules, level, policy, password) {
	const h = hosts.reduce((a, b) => b.games < a.games ? b : a);
	const g = { id: nextGame++, rules, level: null, depth: 1, between: false, over: false, ships: new Set(), members: new Map(), policy, password, host: h };
	games.set(g.id, g);
	h.games++;
	h.send({ open: { id: g.id, rules, level } });
	return g;
}

// From a room thread: a message for a page (and whether to close it), or
// how a game is doing (an error: it couldn't open).
function fromHost(m) {
	if (m.to !== undefined) {
		const p = pages.get(m.to);
		if (!p || p.ws.readyState !== p.ws.OPEN) return;
		p.ws.send(m.data);
		if (m.close) p.ws.close();
		else if (!p.busy && p.ws.bufferedAmount > BACKED_UP) { p.busy = true; p.game.host.send({ busy: p.id, v: true }); }
	} else if (m.info) {
		const g = games.get(m.info.id);
		if (g) Object.assign(g, m.info, { over: !!(m.info.over || m.info.error) });
	}
}
setInterval(() => {
	for (const p of pages.values()) if (p.busy && p.ws.bufferedAmount < BACKED_UP / 2) { p.busy = false; p.game.host.send({ busy: p.id, v: false }); }
}, 100);

// A page: { list: true } for the lobby; { join: { game, password } } into
// that one, or { join: { new: true, rules, level, policy, password } } into a
// new one (starting on `level`, if given); either with the player's { name,
// guid }. Then its commands (binary) and the rest go to its room.
const wss = new WebSocketServer({ server, path: '/play', maxPayload: 1 << 16 });
wss.on('connection', ws => {
	let page = null;
	const refuse = m => { ws.send(JSON.stringify(m)); ws.close(); };
	ws.on('message', (data, binary) => {
		if (binary) { if (page) page.game.host.send({ from: page.id, commands: new Uint8Array(data) }); return; } // (a copy)
		let m;
		try { m = JSON.parse(data); } catch { ws.close(1003, 'not JSON'); return; }
		if (page) { page.game.host.send({ from: page.id, m }); return; }
		if (m?.list) { ws.send(JSON.stringify({ games: lobby() })); return; }
		const j = m?.join;
		if (!j) return;
		const text = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
		const name = text(j.name, 24) || 'Anonymous', guid = text(j.guid, 64), password = text(j.password, 40);
		let g;
		if (!j.new) {
			g = games.get(j.game);
			if (!g || g.over) return refuse({ error: 'that game is over' });
			if (g.ships.size >= RULES[g.rules].ships) return refuse({ full: true });
			const member = !!guid && g.members.has(guid);
			if (g.policy === 'closed' && !member) return refuse({ error: 'that game is closed' });
			if (g.policy === 'restricted' && !member && password !== g.password) return refuse({ error: 'wrong password' });
		} else {
			const rules = Object.hasOwn(RULES, j.rules) ? j.rules : 'coop', policy = JOIN.includes(j.policy) ? j.policy : 'open';
			g = open(rules, /^[\w-]{1,40}\/[\w-]{1,40}$/.test(j.level) ? j.level : undefined, policy, password);
		}
		page = { id: nextShip++, ws, game: g, busy: false, name, guid };
		pages.set(page.id, page);
		g.ships.add(page.id);
		if (guid) g.members.set(guid, name);
		g.host.send({ join: { id: g.id, ship: page.id } });
	});
	ws.on('close', () => {
		if (!page) return;
		const g = page.game;
		pages.delete(page.id);
		if (games.get(g.id) !== g) return; // (its thread failed)
		g.ships.delete(page.id);
		g.host.send({ leave: { id: g.id, ship: page.id } });
		if (!g.ships.size) { games.delete(g.id); g.host.games--; }
	});
});

server.listen(PORT, HOST, () => log(`Undermine server: http://localhost:${PORT}/ (${WORKERS || 'no'} room threads)`));
