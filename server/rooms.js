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
// what each ship is doing (status), and its stats: kills and deaths (this
// level's, then the room's), score, robots destroyed and hostages rescued.
const status = (room, p) => !p.ready ? room.ended ? 'WAITING' : 'LOADING' : p.ship.exited ? 'OUT' : p.lost || room.mineBlown ? 'LOST'
	: !p.ship.alive ? 'DEAD' : room.counting ? 'ESCAPING' : 'IN MINE';
const info = room => post({ info: { id: room.key, level: room.name, depth: room.depth, next: room.next, between: room.counting || !!room.ended,
	ended: !!room.ended, over: !!room.over, countdown: room.counting && !room.ended ? Math.max(0, Math.ceil(room.countdown)) : null,
	status: Object.fromEntries([...room.pilots].map(([id, p]) => [id, status(room, p)])),
	stats: Object.fromEntries([...room.pilots].map(([id, { ship: s }]) => [id, [s.kills, s.deaths, s.totalKills, s.totalDeaths, s.score, s.robots, s.rescued]])) } });

// Level `name` into `room`: held (hold) until every page has it (and none
// has yet: the last one's commands are dropped).
async function start(room, name) {
	Object.assign(room, { held: true, goAt: 0, loadBy: Infinity, endAt: null });
	for (const p of room.pilots.values()) Object.assign(p, { ready: false, events: [], to: -1, leaving: false, field: null });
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
				if (ship > 0xFFFF) { endRoom(room, ship); return; }
				const pilot = room.join(ship, undefined, player);
				if (!pilot) { post({ to: ship, data: JSON.stringify({ full: true }), close: true }); return; }
				Object.assign(pilot, { ready: false, sent: {}, events: [], busy: false, room, name });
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
				if (room.pilots.size) return;
				rooms.delete(id);
				live.delete(room);
				log(`game ${id}: closed`);
			}, () => rooms.delete(id));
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
					room.command(pilot, c);
				}
			}
			else if (m.ready !== undefined && m.ready === room.name && room.level) {
				// The page has the room's level: from its next snapshot, all of the room;
				// once the room's counting down to run, or running, it's told when it runs.
				Object.assign(pilot, { ready: true, sent: {}, events: [] });
				if (!room.held || room.goAt) tell(pilot, { go: room.held ? (room.goAt - Date.now()) / 1000 : 0 });
			}
		} else if (msg.busy !== undefined) {
			const pilot = ships.get(msg.busy);
			if (pilot) pilot.busy = msg.v;
		}
	};
}

// Ends `room`, turning away ship `turned` if one's joining: its pages are told
// why and closed (it closes as they leave). For ship ids past 16 bits (shots
// carry one: protocol.js KINDS), which only a server up for 65,535 joins reaches.
function endRoom(room, turned = null) {
	const why = JSON.stringify({ error: 'Out of ship ids: the server needs restarting.' });
	for (const p of room.pilots.values()) post({ to: p.id, data: why, close: true });
	if (turned !== null) post({ to: turned, data: why, close: true });
	log(`game ${room.key}: out of ship ids; ended`);
}

// The rooms run by the clock: each wake does the ticks due by then (on
// Windows a timer may wake 15 ms or so late), and every SNAPSHOT_EVERY ticks
// each page gets a snapshot.
let next = performance.now();
(function run() {
	const now = performance.now();
	if (now - next > 1000) next = now; // (held up a second or more: don't race to catch up)
	for (; next <= now; next += TICK * 1000) for (const room of live) {
		if (!room.level || room.over) continue; // (loading the next level, or no more)
		if (room.held) hold(room);
		else room.step();
		if (room.tick % SNAPSHOT_EVERY === 0) snapshot(room);
		if (room.ended && !room.held) endSector(room);
		if (room.tick % INFO_EVERY === 0) info(room);
	}
	setTimeout(run, Math.max(0, next - performance.now()));
})();

// A snapshot (protocol.js) to each page in `room` that has its level, except
// one whose connection is backed up (what's changed goes in a later one).
// Robots far from a page's ship are sent it less often.
function snapshot(room) {
	const packed = packRoom(room), n = room.tick / SNAPSHOT_EVERY;
	for (const p of room.pilots.values()) {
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
