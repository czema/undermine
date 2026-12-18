// Rooms running (src/room.js), one game each, for server/main.js: in a
// worker thread, or in its own thread with WORKERS=0 (the tests). main.js
// keeps the pages' connections and the lobby; it tells a host which rooms to
// open and which ships join, leave or send what (host), and the host sends
// each page its messages back (post: { to: ship id, data, close }) and says
// how its rooms are doing (info).
import './env.js';
import fs from 'node:fs';
import { parentPort, isMainThread } from 'node:worker_threads';
const { Room, TICK } = await import('../public/src/room.js');
const { readCommands, packYou, packRoom, writeSnapshot, sendArg, SNAPSHOT_EVERY, FAR, FAR_EVERY } = await import('../public/src/net/protocol.js');
const { missionData, nextLevel, sectorOf } = await import('../public/src/data.js');
const { Vector3 } = await import('three');
const { faceAlong } = await import('../public/src/player.js');
const { bfs, downhill } = await import('../public/src/levelutil.js');
const { WALL_LOCKED, KEY_BLUE, KEY_RED, KEY_GOLD } = await import('../public/src/rdl.js');

const END_HOLD = 7;       // seconds from the mission's last sector's end to the game's (the pages' ride out, or the blast)
const LOAD_WAIT = 10;     // seconds a level waits for every page to have it, at most
const GO = 5;             // then seconds to count down, before it runs
const INFO_EVERY = 30;    // ticks between reports of how a room is doing
const MAX_EVENTS = 500;   // a page's events waiting, at most
export const FIRST = (await missionData('descent')).levels[0]; // where a game starts, unless it's given another level
// Logged to the console and to server/server.log (the server's local time).
const LOG = new URL('./server.log', import.meta.url);
export const log = text => {
	const line = `${new Date().toLocaleString('sv-SE')} ${text}`; // (sv-SE: as YYYY-MM-DD HH:MM:SS)
	console.log(line);
	fs.appendFile(LOG, line + '\n', () => {});
};

// Network trouble, logged every DIAG_EVERY seconds for each ship that had
// some: stalls (no command for STALL ticks or more while its ship's in the
// mine: its page's messages held up on the way, or its tab hidden), commands
// dropped (too many waiting: room.js MAX_QUEUE), the fewest and most waiting
// at a tick (the fewest is input lag the server adds), and snapshots held
// back (its connection backed up); and this thread waking LATE ms or more
// late (busy, or the machine is) while a ship's in one of its games.
const DIAG_EVERY = 10, STALL = 12, LATE = 50;
const newDiag = () => ({ dry: 0, stalls: 0, longest: 0, dropped: 0, least: Infinity, most: 0, busy: 0 });
const ms = ticks => Math.round(ticks * TICK * 1000);
let late = { wakes: 0, worst: 0, since: performance.now() };

// What a room draws, plays and shows its pilots (room.js env), recorded as
// events for their pages: to all of them, or to one ship's (`to`, its id;
// -id: all but that one's). Sounds with no place are its own (the hurt
// sound). A ship's guns are heard and seen only by the other pages: its
// own fires them itself (net/online.js), sounds with no place included.
// What happened (room.js notice: kills, keys, exits) goes to every page in
// game `id`, by main.js (announce); what destroyed a ship, to its page.
function headless(pilots, id) {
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
		notice: text => post({ notice: { id, text } }),
		hud: { message: (...a) => send(0, 'hud', 'message', a), flash: (...a) => send(0, 'hud', 'flash', a) }, // (every page's)
		forShip: id => ({
			sfx: sounds(id), hud: { message: (...a) => send(id, 'hud', 'message', a), flash: (...a) => send(id, 'hud', 'flash', a),
				killedBy: text => post({ to: id, data: JSON.stringify({ killedBy: text }) }) },
			gunSfx: { play: (name, pos) => pos && send(-id, 'sfx', 'play', [name, pos]), playFile: (f, pos, vol) => pos && send(-id, 'sfx', 'playFile', [f, pos, vol]),
				playId: (n, pos, vol) => pos && send(-id, 'sfx', 'playId', [n, pos, vol]) },
			gunFx: { flash: (...a) => send(-id, 'fx', 'flash', a) },
			othersFx: { playClip: (...a) => send(-id, 'fx', 'playClip', a) }, // (seen by the others only)
		}),
	};
}

// This host's rooms: game id -> Promise of its Room. What's done to a room
// waits for it to open, in the order asked.
export const rooms = new Map();
const live = new Set();
let post = null;
const tell = (p, m) => post({ to: p.id, data: JSON.stringify(m) });
// The level, to a page (to load), with what its ship is: its player number (its start).
const levelFor = (room, p) => ({ level: room.name, depth: room.depth, rules: room.rules, difficulty: room.difficulty, player: p.start });
// How the room is doing, for main.js: its level and sector, the level after
// (next: null, the mission's last), between levels (from the reactor's
// destruction), the sector over (ended), the game over, the countdown, and
// what each ship is doing (status), and its kills and deaths (stats: this
// level's, then the room's).
const status = (room, p) => !p.ready ? room.ended ? 'WAITING' : 'LOADING' : p.ship.exited ? 'OUT' : p.lost || room.mineBlown ? 'LOST'
	: !p.ship.alive ? 'DEAD' : room.counting ? 'ESCAPING' : 'IN MINE';
const info = room => post({ info: { id: room.key, level: room.name, depth: room.depth, next: room.next, between: room.counting || !!room.ended,
	ended: !!room.ended, over: !!room.over, countdown: room.counting && !room.ended ? Math.max(0, Math.ceil(room.countdown)) : null,
	status: Object.fromEntries([...room.pilots].map(([id, p]) => [id, status(room, p)])),
	stats: Object.fromEntries([...room.pilots].map(([id, { ship: s }]) => [id, [s.kills, s.deaths, s.totalKills, s.totalDeaths]])),
	bots: Object.fromEntries([...room.pilots].filter(([, p]) => p.bot).map(([id, p]) => [id, { name: p.name, player: p.start }])) } });

// Level `name` into `room`: held (hold) until every page has it (and none
// has yet: the last one's commands are dropped).
async function start(room, name) {
	Object.assign(room, { held: true, goAt: 0, loadBy: Infinity, endAt: null });
	for (const p of room.pilots.values()) Object.assign(p, { ready: !!p.bot, events: [], to: -1, leaving: false, field: null });
	room.next = await nextLevel(name);
	await room.load(name, await sectorOf(name));
	room.loadBy = Date.now() + LOAD_WAIT * 1000;
	info(room);
}

// What main.js asks: { open: { id, rules, debug, level, opts } } (the game's started),
// { load: { id, rules, debug, level, opts } } (the next level, once a sector's over;
// opts: the room's difficulty and anarchy's rules, room.js),
// { join: { id, ship, player } }, { leave: { id, ship } }, { from: ship, m } (a
// page's message) or { from: ship, commands } (its commands, packed),
// { busy: ship, v }.
const ships = new Map(); // ship id -> its pilot, in a room here
export function host(send) {
	post = send;
	return msg => {
		if (msg.open) {
			const { id, rules, debug, level, opts } = msg.open, pilots = new Map();
			const room = Object.assign(new Room(headless(pilots, id), { seed: (Math.random() * 1e9) | 0, rules, ...opts }), { pilots, key: id, debug });
			rooms.set(id, start(room, level).then(() => {
				live.add(room);
				log(`game ${id}: ${rules}, ${room.name}`);
				return room;
			}));
			rooms.get(id).catch(err => { log(`game ${id}: ${err.message}`); post({ info: { id, error: err.message } }); });
		} else if (msg.load) {
			const { id, rules, debug, level, opts } = msg.load;
			rooms.get(id).then(async room => {
				if (!room.ended || room.held || room.over) return;
				Object.assign(room, { rules, debug, ...opts });
				await start(room, level);
				for (const p of room.pilots.values()) tell(p, levelFor(room, p));
				log(`game ${id}: on to ${room.name}`);
			}).catch(err => {
				log(`game ${id}: ${err.message}`);
				post({ info: { id, error: err.message } });
			});
		} else if (msg.join) {
			const { id, ship, player, name } = msg.join;
			rooms.get(id).then(room => {
				const pilot = room.join(ship, undefined, player);
				if (!pilot) { post({ to: ship, data: JSON.stringify({ full: true }), close: true }); return; }
				Object.assign(pilot, { ready: false, sent: {}, events: [], busy: false, room, name, diag: newDiag() });
				ships.set(ship, pilot);
				// (Between levels, it waits for the next: out of this one.)
				if (room.ended) pilot.ship.exited = true;
				else tell(pilot, levelFor(room, pilot));
				log(`game ${id}: ship ${ship} (${name}) joined (${room.pilots.size} in it)`);
			}, err => post({ to: ship, data: JSON.stringify({ error: err.message }), close: true }));
		} else if (msg.leave) {
			const { id, ship } = msg.leave;
			rooms.get(id).then(room => {
				room.leave(ship);
				ships.delete(ship);
				log(`game ${id}: ship ${ship} left (${room.pilots.size} in it)`);
				if ([...room.pilots.values()].some(p => !p.bot)) return; // (dummies don't keep it open)
				for (const [bot, p] of room.pilots) if (p.bot) ships.delete(bot);
				rooms.delete(id);
				live.delete(room);
				log(`game ${id}: closed`);
			}, () => rooms.delete(id));
		} else if (msg.kickBot) { // (TEMPORARY: a dummy ship, its host's KICK)
			const { id, ship } = msg.kickBot;
			rooms.get(id).then(room => {
				const p = room.pilots.get(ship);
				if (!p?.bot) return;
				room.leave(ship);
				ships.delete(ship);
				room.env.notice?.(`${p.name} was kicked.`);
				info(room);
			}, () => {});
		} else if (msg.endLevel) {
			rooms.get(msg.endLevel).then(room => {
				if (room.byHost) return;
				room.endLevel();
				if (room.byHost) post({ notice: { id: msg.endLevel, text: `${msg.by} remotely destroyed the reactor.` } });
			}, () => {});
		} else if (msg.from !== undefined) {
			const pilot = ships.get(msg.from), m = msg.m;
			if (!pilot) return;
			const room = pilot.room;
			// Commands only once the page has the room's level: until then they're
			// for its last ship (the ride out), and would turn the new one.
			// (No-clip and full loadout only in a debug game.)
			if (msg.commands) {
				if (pilot.ready) for (const c of readCommands(msg.commands)) {
					if (!room.debug) c.noclip = c.loadout = false;
					const n = pilot.commands.length, last = pilot.last;
					room.command(pilot, c);
					if (pilot.last !== last && pilot.commands.length === n) pilot.diag.dropped++; // (taken, but the oldest dropped)
				}
			}
			else if (m.bot && room.debug && room.level) addBot(room);
			else if (m.ready !== undefined && m.ready === room.name && room.level) {
				// The page has the room's level: from its next snapshot, all of the room;
				// once the room's counting down to run, or running, it's told when it runs.
				Object.assign(pilot, { ready: true, sent: {}, events: [] });
				if (!room.held || room.goAt) tell(pilot, { go: room.held ? (room.goAt - Date.now()) / 1000 : 0 });
			}
		} else if (msg.busy !== undefined) {
			const pilot = ships.get(msg.busy);
			if (pilot) { pilot.busy = msg.v; if (msg.v) pilot.diag.busy++; }
		}
	};
}

// The rooms run by the clock: each wake does the ticks due by then (on
// Windows a timer may wake 15 ms or so late), and every SNAPSHOT_EVERY ticks
// each page gets a snapshot.
let next = performance.now();
(function run() {
	const now = performance.now();
	const playing = [...live].some(r => [...r.pilots.values()].some(p => !p.bot && p.ready)); // (only late wakes someone could feel)
	if (now - next > LATE && playing) { late.wakes++; late.worst = Math.max(late.worst, now - next); }
	if (now - late.since > DIAG_EVERY * 1000) {
		if (late.wakes) log(`rooms thread: woke late ${late.wakes} times in ${DIAG_EVERY} s (by up to ${Math.round(late.worst)} ms)`);
		late = { wakes: 0, worst: 0, since: now };
	}
	if (now - next > 1000) next = now; // (held up a second or more: don't race to catch up)
	for (; next <= now; next += TICK * 1000) for (const room of live) {
		if (!room.level || room.over) continue; // (loading the next level, or no more)
		if (room.held) hold(room);
		else { watch(room); flyBots(room); room.step(); }
		if (room.tick % SNAPSHOT_EVERY === 0) snapshot(room);
		if (room.ended && !room.held) endSector(room);
		if (room.tick % INFO_EVERY === 0) info(room);
		if (room.tick % Math.round(DIAG_EVERY / TICK) === 0) report(room);
	}
	setTimeout(run, Math.max(0, next - performance.now()));
})();

// Before a tick: how many commands each ship in the mine has waiting (newDiag).
function watch(room) {
	for (const p of room.pilots.values()) {
		const d = p.diag, n = p.commands.length;
		if (!p.ready || p.ship.exited) { d.dry = 0; continue; }
		if (!n) d.dry++;
		else {
			if (d.dry >= STALL) { d.stalls++; d.longest = Math.max(d.longest, d.dry); }
			d.dry = 0;
		}
		d.least = Math.min(d.least, n);
		d.most = Math.max(d.most, n);
	}
}
function report(room) {
	for (const p of room.pilots.values()) {
		const d = p.diag;
		if (d.stalls || d.dropped || d.busy || d.least >= 3 && d.least !== Infinity) log(`game ${room.key}: ship ${p.id} (${p.name}): `
			+ `${d.stalls} stalls (longest ${ms(d.longest)} ms), ${d.dropped} commands dropped, ${d.least === Infinity ? 0 : d.least}-${d.most} waiting, ${d.busy} times backed up`);
		p.diag = { ...newDiag(), dry: d.dry }; // (a stall still going counts when it ends)
	}
}

// TEMPORARY: dummy ships, for something to look at. In a debug game, B
// (main.js) adds one, with a made-up name: it picks a segment anywhere in
// the mine that it can reach (through doors a ship can open), flies there
// the shortest way, segment centre to segment centre, then picks another;
// never
// shooting but for a flare at a closed door in its way (to open it), and asks
// for a new ship when it's destroyed; once the reactor's
// destroyed, it heads for the exit (the shortest way). The sector doesn't
// wait for dummies: they're out once every real ship is out (or lost, or
// destroyed). Main.js lists them with the players (tellRoom, from info's
// bots), and its host may kick one (kickBot); the room closes when only
// dummies are left.
const BOT_NAMES = ['Zork', 'Mungo', 'Pixel', 'Grub', 'Blip', 'Nox', 'Quark', 'Fizz', 'Dingo', 'Rook'];
let nextBot = 1_000_000;
function addBot(room) {
	const id = nextBot++, p = room.join(id);
	if (!p) return;
	const name = `${BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)]}-${Math.floor(Math.random() * 100)}`;
	Object.assign(p, { bot: true, name, ready: true, sent: {}, events: [], busy: false, room, diag: newDiag(), seq: 0, to: -1, stuck: 0, leaving: false, field: null });
	ships.set(id, p);
	room.env.notice?.(`${name} joined.`);
}
const _go = new Vector3(), _up = new Vector3(), STUCK = 600;
// A new goal for dummy `p` in segment `here`: any segment it can reach, and the way there (bfs from it).
function newGoal(room, p, here) {
	const segs = room.level.segments, pass = (seg, k) => shipPass(room, seg, k), reach = bfs(segs, here, pass);
	const far = [...reach.keys()].filter(i => reach[i] > 0);
	p.goal = far.length ? far[Math.floor(Math.random() * far.length)] : here;
	p.field = bfs(segs, p.goal, pass);
}
// Whether a ship can get through side k of segment `seg`: no door, or one
// that's open or opening, or opens to a bump (not locked, and no key the room's ships
// haven't got), or a blasted wall.
function shipPass(room, seg, k) {
	const d = room.doors._at(seg, k);
	if (d?.def.type !== 'door') return !room.doors.blocksPassage(seg, k);
	const held = [[KEY_BLUE, 'blue'], [KEY_RED, 'red'], [KEY_GOLD, 'gold']].reduce((b, [bit, key]) => room.keys?.has(key) ? b | bit : b, 0);
	return d.state === 'open' || d.state === 'opening' || d.sides.every(x => !(x.def.flags & WALL_LOCKED && !d.unlocked) && !(x.def.keys & ~held));
}
// How far each segment is from the exit's (bfs), worked out once the reactor's destroyed (its doors open).
const toExit = room => room.botExit?.level === room.level ? room.botExit.d : (room.botExit = { level: room.level,
	d: bfs(room.level.segments, room.level.segments.findIndex(s => s.exit >= 0), (seg, k) => shipPass(room, seg, k)) }).d;
function flyBots(room) {
	const real = [...room.pilots.values()].filter(o => !o.bot), out = o => o.ship.exited || o.lost;
	const done = real.length && real.some(out) && real.every(o => out(o) || !o.ship.alive);
	for (const p of room.pilots.values()) {
		if (!p.bot) continue;
		const s = p.ship, segs = room.level.segments;
		if (done) s.exited = true;
		if (s.exited) continue;
		if (room.counting && !p.leaving) Object.assign(p, { leaving: true, to: -1 }); // (for the exit now)
		// The next segment on the way to its goal (the exit, once it's leaving);
		// at the goal, or stuck for STUCK ticks, another goal.
		if (p.to < 0 || s.position.distanceTo(_go.fromArray(segs[p.to].center)) < 4 || ++p.stuck > STUCK) {
			const here = s.segment >= 0 ? s.segment : 0, pass = k => shipPass(room, here, k);
			if (p.leaving) p.field = toExit(room);
			else if (!p.field || here === p.goal || p.stuck > STUCK) newGoal(room, p, here);
			let k = downhill(segs, p.field, here, pass);
			if (k < 0 && !p.leaving) { newGoal(room, p, here); k = downhill(segs, p.field, here, pass); } // (the way's shut: elsewhere)
			p.to = k >= 0 ? segs[here].neighbors[k] : here;
			p.stuck = 0;
		}
		// A closed door between it and the next segment: a flare at it, once a second at most (a hit opens it).
		const at = s.segment >= 0 ? segs[s.segment].neighbors.indexOf(p.to) : -1, door = at >= 0 ? room.doors._at(s.segment, at) : null;
		const flare = door?.def.type === 'door' && door.state === 'closed' && !(room.tick - p.flaredAt < 60) ? 1 : 0;
		if (flare) p.flaredAt = room.tick;
		_go.fromArray(segs[p.to].center).sub(s.position);
		const q = s.quaternion.clone();
		if (_go.lengthSq() > 1e-6) faceAlong(q, _go.negate(), _up.set(0, 1, 0).applyQuaternion(s.quaternion)); // (its nose, -z, at the centre)
		room.command(p, { seq: ++p.seq, view: 0, q: q.toArray(), thrust: [0, 0, p.leaving ? -1 : -0.6], boost: false, fire: false, firePress: false, missile: false, missilePress: false,
			bomb: false, flare, select: -1, noclip: false, loadout: false, waiting: false, respawn: !s.alive });
	}
}

// A snapshot (protocol.js) to each page in `room` that has its level, except
// one whose connection is backed up (what's changed goes in a later one).
// Robots far from a page's ship are sent it less often.
function snapshot(room) {
	const packed = packRoom(room), n = room.tick / SNAPSHOT_EVERY;
	for (const p of room.pilots.values()) {
		if (p.bot) { p.events = []; continue; }
		if (!p.ready || p.busy) continue;
		const at = p.ship.position;
		const hold = (kind, r) => kind === 'robots' && (r.id + n) % FAR_EVERY !== 0 && Math.hypot(r.d[0] - at.x, r.d[1] - at.y, r.d[2] - at.z) > FAR;
		const data = writeSnapshot(room.tick, p.ack, packYou(p.ship, p.arsenal, p.life), packed, p.sent, p.events, hold).slice();
		post({ to: p.id, data }, [data.buffer]);
		p.events = [];
	}
}

// A level just loaded: nothing moves and the pages' commands are dropped
// (its clock runs, and the pages that have it get snapshots) until every
// page has it (or LOAD_WAIT is up); then they're all told to count down GO
// seconds, and then it runs.
function hold(room) {
	room.tick++;
	for (const p of room.pilots.values()) { p.ack = p.last; p.commands.length = 0; }
	const now = Date.now();
	if (!room.goAt && (now >= room.loadBy || [...room.pilots.values()].every(p => p.ready))) {
		room.goAt = now + GO * 1000;
		for (const p of room.pilots.values()) if (p.ready) tell(p, { go: GO });
	}
	if (room.goAt && now >= room.goAt) room.held = false;
}

// The sector is over (every ship still flying is out, or the mine blew):
// the room waits for its host to start the next level (main.js); after the
// mission's last, once the pages' ride out (or the blast) is over, the game is.
function endSector(room) {
	if (room.endAt == null) { room.endAt = room.tick + END_HOLD / TICK; info(room); } // (between levels)
	if (room.next !== null || room.over || room.tick < room.endAt) return;
	room.over = true;
	for (const p of room.pilots.values()) tell(p, { level: null, depth: room.depth });
	log(`game ${room.key}: all sectors clear`);
	info(room);
}

// In a worker thread: main.js's messages.
if (!isMainThread) parentPort.on('message', host((m, transfer) => parentPort.postMessage(m, transfer)));
