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
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { WebSocketServer } from 'ws';
import { host, log, FIRST } from './rooms.js'; // (here too: --watch watches what's imported here)
import { files, FILES } from './files.js';
import { levels, LEVELS } from './levels.js';
const { RULES } = await import('../public/src/room.js');
const { cleanName, cleanText, CHAT_MAX } = await import('../public/src/net/protocol.js');
const { DIFFICULTIES } = await import('../public/src/robots.js');

const PORT = Number(process.env.PORT) || 8080, HOST = process.env.HOST || '127.0.0.1';
const WORKERS = Math.max(0, Number(process.env.WORKERS ?? os.availableParallelism() - 1) || 0);
const BACKED_UP = 1 << 16; // bytes waiting to go to a page: no snapshots until they've gone
const ROOT = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
	'.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.gltf': 'model/gltf+json', '.wav': 'audio/wav', '.ogg': 'audio/ogg' };

// The game's files (public/: on the web server IIS serves them and forwards
// only /play, the music's files and the editor's here), /status: the games,
// as JSON, the music's file manager (files.js) and the editor's file store
// (levels.js).
const server = http.createServer((req, res) => {
	const reply = (code, type = 'text/plain', body = '') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache' }); res.end(body); };
	const url = new URL(req.url, 'http://localhost');
	if (url.pathname === '/status') return reply(200, 'application/json', JSON.stringify(lobby()));
	if (url.pathname === `/${FILES}` || url.pathname.startsWith(`/${FILES}/`)) return files(req, res, url, reply); // (the music's files: files.js)
	if (url.pathname.startsWith(`/${LEVELS}/`)) return levels(req, res, url, reply); // (the editor's: levels.js)
	let file;
	try { file = path.join(ROOT, decodeURIComponent(url.pathname)); } catch { return reply(400); }
	if (!file.startsWith(ROOT)) return reply(404);
	if (file.endsWith(path.sep)) file += 'index.html';
	fs.readFile(file, (err, body) => err ? reply(404) : reply(200, TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', body));
});

// The threads running rooms: { send, games: how many }. A thread that fails
// ends its games (their pages reload, back to the foyer) and is replaced.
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

// The games: id -> { id, rules, debug (no-clip and full loadout for all: its
// host's pick, from the next level it starts), debugNow (the level playing's),
// next (the level its host starts next),
// policy (JOIN), password, max (ships), difficulty (co-op's), reactorSafe,
// timeLimit, killLimit (anarchy's: room.js), started (its room open), and as its
// room has them: level, depth, between (levels: from the reactor's
// destruction), endedAt (when the sector was over), over, countdown, status
// (ship id -> what it's doing); ships: their ids, in the order they joined
// (the first is the game's host: when it leaves, the next), played: every
// ship it has had, gone or not (id -> { name, guid, stats }), members: every
// player it has had (guid -> name: they may come back even once it's
// closed), kicked: players its host removed (guids: never back), host: the
// thread running it }; the pages in them: ship id -> { id, ws, game, busy,
// name, guid, player (its number) }. A game with no ships left is gone.
// A game forms in its waiting room (main.js showRoom), where its host picks
// its mode, mission and level, who may join and how many (the mode and how
// many are fixed once it starts), and starts it;
// between levels it's back there, and its host starts the next once the
// sector has been over NEXT_AFTER seconds (it may pick another level).
// JOIN: who may join a game: anyone (open), only its members once it's
// started (closed), or anyone with its password (restricted: a new game,
// with a made-up one).
// A player's guid (kept in its browser) says it's the same player again;
// it's made by the page, so a player can always come back as a new one.
const games = new Map(), pages = new Map();
let nextShip = 1;
// A game's id: at random, so an invite (its address) from before the server
// restarted names no game, not another one.
const newId = () => { let id; do id = randomInt(100000, 1000000); while (games.has(id)); return id; };
const JOIN = ['open', 'closed', 'restricted'], LEVEL = /^[\w-]{1,40}\/[\w-]{1,40}$/, NEXT_AFTER = 7;
// The rules a game's host may change between levels (room.js): their choices (killLimit: any count up to 9999).
const CHOICES = { difficulty: DIFFICULTIES.map((_, i) => i), reactorSafe: [0, 1, 5, 10, -1], timeLimit: [0, 5, 10, 15, 20, 30] };
const optsOf = g => ({ difficulty: g.difficulty, reactorSafe: g.reactorSafe, timeLimit: g.timeLimit, killLimit: g.killLimit });
const PASSWORD = () => Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('');
const hostOf = g => pages.get(g.ships.values().next().value);
const lobby = () => [...games.values()].map(g => ({ id: g.id, rules: g.rules, level: g.level ?? g.next, forming: !g.started, between: !!g.between, over: g.over,
	ships: g.ships.size, max: g.max, policy: g.policy, host: hostOf(g)?.name ?? '' }));

// The game's waiting room, to each of its pages, when it's changed.
const startable = g => !g.over && (!g.started || g.endedAt > 0 && Date.now() - g.endedAt >= NEXT_AFTER * 1000);
function tellRoom(g) {
	const text = JSON.stringify({ room: { host: hostOf(g)?.id, rules: g.rules, next: g.next, policy: g.policy, password: g.password, max: g.max,
		debug: !!g.debug, debugNow: !!g.debugNow, ...optsOf(g), killLimit: g.killLimit || '', forming: !g.started, ready: startable(g), countdown: g.countdown ?? null,
		players: [...g.ships].map(id => ({ id, name: pages.get(id).name, player: pages.get(id).player, status: g.status?.[id] ?? '', stats: g.stats?.[id] ?? null })),
		final: g.over ? final(g) : null } });
	if (text === g.told) return;
	g.told = text;
	for (const id of g.ships) pages.get(id).ws.send(text);
}

// Once the game's over: everyone who played in it, those who left too, with
// their overall stats (rooms.js info, from totalKills on); a player who came
// back (same guid) is one row, its ships' stats added up.
function final(g) {
	const rows = new Map();
	for (const [id, { name, guid, stats }] of g.played) {
		const row = rows.get(guid || id), add = (stats ?? [0, 0, 0, 0, 0, 0, 0]).slice(2);
		if (!row) rows.set(guid || id, { name, stats: add });
		else Object.assign(row, { name, stats: row.stats.map((v, i) => v + add[i]) });
	}
	return [...rows.values()];
}
// Then it stays open CLOSE_AFTER seconds for chat, with warnings in the feed,
// and its pages are turned out.
const CLOSE_AFTER = 300;
function closing(g) {
	const at = (secs, act) => setTimeout(() => games.get(g.id) === g && act(), secs * 1000);
	at(CLOSE_AFTER - 60, () => announce(g, 'This game closes in 1 minute.'));
	at(CLOSE_AFTER - 10, () => announce(g, 'Disconnection in 10 seconds.'));
	at(CLOSE_AFTER, () => { for (const id of g.ships) pages.get(id).ws.close(); });
}

// A line for every page in game `g`'s feed (protocol.js say: chat, and what
// happened), logged too.
function announce(g, text) {
	log(`game ${g.id}: ${text}`);
	const data = JSON.stringify({ say: text });
	for (const id of g.ships) pages.get(id).ws.send(data);
}
// A player's chat: at most CHAT_EVERY lines in CHAT_SECONDS (more are dropped).
const CHAT_EVERY = 5, CHAT_SECONDS = 5;
function chat(page, text) {
	text = cleanText(text, CHAT_MAX);
	const now = Date.now(), said = page.said = (page.said ?? []).filter(t => now - t < CHAT_SECONDS * 1000);
	if (!text || said.length >= CHAT_EVERY) return;
	said.push(now);
	announce(page.game, `${page.name}: ${text}`);
}

// What a game's host asks: { set: { rules, debug, level, policy, password,
// max, difficulty, reactorSafe, timeLimit, killLimit } } (its mode and
// most players only while it forms: they're the game's; the rest go
// with each level it starts),
// { kick: ship id }, { start: true } (the next level), { endLevel: true }
// (the level running: its reactor destroyed now, Room.endLevel).
function hosting(g, m) {
	if (m.set) {
		const s = m.set;
		if (!g.started && Object.hasOwn(RULES, s.rules) && g.ships.size <= RULES[s.rules].ships) Object.assign(g, { rules: s.rules, max: RULES[s.rules].ships }); // (as many as it takes)
		if (LEVEL.test(s.level)) g.next = s.level;
		if (typeof s.debug === 'boolean') g.debug = s.debug;
		if (JOIN.includes(s.policy)) g.policy = s.policy;
		if (typeof s.password === 'string' && s.password.trim().slice(0, 40) !== g.password) {
			g.password = s.password.trim().slice(0, 40);
			log(`game ${g.id}: password ${g.password}`);
		}
		for (const [k, list] of Object.entries(CHOICES)) if (s[k] !== undefined && list.includes(Number(s[k]))) g[k] = Number(s[k]);
		if (s.killLimit !== undefined) g.killLimit = Math.max(0, Math.min(9999, Math.floor(Number(s.killLimit)) || 0));
		if (!g.started) g.max = Math.max(1, Math.min(Math.floor(Number(s.max ?? g.max)) || g.max, RULES[g.rules].ships));
	} else if (m.kick !== undefined) {
		const p = pages.get(m.kick);
		if (!p || p.game !== g || p.id === hostOf(g).id) return;
		if (p.guid) { g.kicked.add(p.guid); g.members.delete(p.guid); }
		p.kicked = true; // (announced as it goes)
		p.ws.send(JSON.stringify({ error: 'you were removed from that game' }));
		p.ws.close();
	} else if (m.start && startable(g)) {
		g.endedAt = 0;
		g.debugNow = !!g.debug;
		if (g.started) g.host.send({ load: { id: g.id, rules: g.rules, debug: g.debugNow, level: g.next, opts: optsOf(g) } });
		else {
			g.started = true;
			g.host.send({ open: { id: g.id, rules: g.rules, debug: !!g.debug, level: g.next, opts: optsOf(g) } });
			for (const id of g.ships) g.host.send({ join: { id: g.id, ship: id, player: pages.get(id).player, name: pages.get(id).name } });
		}
	} else if (m.endLevel && g.started) g.host.send({ endLevel: g.id, by: hostOf(g).name });
	tellRoom(g);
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
	} else if (m.notice) {
		const g = games.get(m.notice.id);
		if (g) announce(g, m.notice.text);
	} else if (m.info) {
		const { id, next, ended, ...i } = m.info, g = games.get(id);
		if (!g) return;
		for (const [id, stats] of Object.entries(i.stats ?? {})) { const p = g.played.get(Number(id)); if (p) p.stats = stats; }
		if (i.over && !g.over) closing(g);
		if (i.level && i.level !== g.level) g.next = next ?? i.level; // (a new level: next, the one after it)
		Object.assign(g, i, { over: !!(i.over || i.error) });
		if (ended && !g.endedAt) setTimeout(() => tellRoom(g), NEXT_AFTER * 1000);
		g.endedAt = ended ? g.endedAt || Date.now() : 0;
		tellRoom(g);
	}
}
setInterval(() => {
	for (const p of pages.values()) if (p.busy && p.ws.bufferedAmount < BACKED_UP / 2) { p.busy = false; p.game.host.send({ busy: p.id, v: false }); }
}, 100);

// A page: { list: true } for the lobby; { join: { game, password } } into
// that one, or { join: { new: true, rules, level, policy, password } } into a
// new one (its first level `level`, if given; restricted, with a made-up
// password, unless it's given another policy); either with the player's
// { name, guid }. It's told { joined: { id: its ship's, game } } and the
// waiting room (tellRoom); then its host's asks are the lobby's (hosting),
// and its commands (binary) and the rest go to its room.
const wss = new WebSocketServer({ server, path: '/play', maxPayload: 1 << 16 });
wss.on('connection', ws => {
	let page = null;
	const refuse = m => { ws.send(JSON.stringify(m)); ws.close(); };
	ws.on('message', (data, binary) => {
		if (binary) { if (page) page.game.host.send({ from: page.id, commands: new Uint8Array(data) }); return; } // (a copy)
		let m;
		try { m = JSON.parse(data); } catch { ws.close(1003, 'not JSON'); return; }
		if (!m || typeof m !== 'object') return; // (null would throw in the room's thread, ending its games)
		if (page) {
			if (m.say !== undefined) chat(page, m.say);
			else if (m.set || m.kick !== undefined || m.start || m.endLevel) { if (hostOf(page.game) === page) hosting(page.game, m); }
			else page.game.host.send({ from: page.id, m });
			return;
		}
		if (m.list) { ws.send(JSON.stringify({ games: lobby() })); return; }
		const j = m.join;
		if (!j) return;
		const text = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
		const name = cleanName(j.name) || 'Material Defender', guid = text(j.guid, 64), password = text(j.password, 40);
		let g;
		if (!j.new) {
			g = games.get(j.game);
			if (!g || g.over) return refuse({ error: 'that game is over' });
			if (g.ships.size >= g.max) return refuse({ full: true });
			if (g.kicked.has(guid)) return refuse({ error: 'you were removed from that game' });
			const member = !!guid && g.members.has(guid);
			if (g.policy === 'closed' && g.started && !member) return refuse({ error: 'that game is closed' });
			if (g.policy === 'restricted' && !member && password !== g.password) return refuse({ error: 'wrong password' });
		} else {
			const h = hosts.reduce((a, b) => b.games < a.games ? b : a), rules = Object.hasOwn(RULES, j.rules) ? j.rules : 'anarchy';
			g = { id: newId(), rules, next: LEVEL.test(j.level) ? j.level : FIRST, policy: JOIN.includes(j.policy) ? j.policy : 'restricted',
				password: password || PASSWORD(), max: RULES[rules].ships, difficulty: 1, reactorSafe: 5, timeLimit: 0, killLimit: 0, started: false, endedAt: 0, over: false,
				ships: new Set(), played: new Map(), members: new Map(), kicked: new Set(), host: h };
			games.set(g.id, g);
			log(`game ${g.id}: new, ${g.policy}, password ${g.password}`);
			h.games++;
		}
		// Its player number (its colour, and its start): the first free in the game.
		let player = 0;
		while ([...g.ships].some(id => pages.get(id).player === player)) player++;
		page = { id: nextShip++, ws, game: g, busy: false, name, guid, player };
		pages.set(page.id, page);
		g.ships.add(page.id);
		g.played.set(page.id, { name, guid, stats: null });
		if (guid) g.members.set(guid, name);
		ws.send(JSON.stringify({ joined: { id: page.id, game: g.id } }));
		if (g.started) g.host.send({ join: { id: g.id, ship: page.id, player, name } });
		tellRoom(g);
		announce(g, `${name} joined.`);
	});
	ws.on('close', () => {
		if (!page) return;
		const g = page.game, hosted = hostOf(g) === page;
		pages.delete(page.id);
		if (games.get(g.id) !== g) return; // (its thread failed)
		g.ships.delete(page.id);
		if (g.started) g.host.send({ leave: { id: g.id, ship: page.id } });
		if (!g.ships.size) { games.delete(g.id); g.host.games--; return; }
		tellRoom(g);
		announce(g, page.kicked ? `${page.name} was kicked.` : `${page.name} left.`);
		if (hosted) announce(g, `${hostOf(g).name} is now the host.`);
	});
});

server.listen(PORT, HOST, () => log(`Undermine server: http://localhost:${PORT}/ (${WORKERS || 'no'} room threads)`));
