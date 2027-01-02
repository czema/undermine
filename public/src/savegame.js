// Offline, the game saved (F2) and put back (F3): the room as it is, as
// JSON (main.js keeps it in localStorage). Put back, the level is loaded
// afresh (main.js loadSector), then this state laid over it. Shots in
// flight, explosions and debris aren't kept, nor where the room's random
// numbers had got to.
import * as THREE from 'three';
import { recompute } from './inventory.js';

// An object's own numbers, flags, strings and vectors (not those in `skip`).
function plain(o, skip = []) {
	const out = {};
	for (const [k, v] of Object.entries(o)) {
		if (skip.includes(k)) continue;
		if (v?.isVector3) out[k] = v.toArray();
		else if (['number', 'boolean', 'string'].includes(typeof v)) out[k] = v;
	}
	return out;
}
function unplain(o, s) {
	for (const [k, v] of Object.entries(s)) {
		if (o[k]?.isVector3) o[k].fromArray(v);
		else o[k] = v;
	}
	return o;
}

// (JSON has no Infinity: a ship out of the mine is invulnerable for good, a placed powerup stays for good.)
export const toJSON = data => JSON.stringify(data, (k, v) => v === Infinity ? 'Inf' : v === -Infinity ? '-Inf' : v);
export const fromJSON = text => JSON.parse(text, (k, v) => v === 'Inf' ? Infinity : v === '-Inf' ? -Infinity : v);

// (Ticks and times are the room's clock's, which runs on from where it is.)
const ROBOT_SKIP = ['pastFrom', 'avoidUntil'];
const SHIP_SKIP = ['pastFrom', 'id', 'predicted', 'mouseSensitivity', 'invertY', 'safeToldAt'];

export function saveRoom(room, pilot) {
	const { enemies, pickups, doors, matcens, level } = room, s = pilot.ship;
	return {
		room: { levelTime: room.levelTime, ...plain(room, ['seed', 'rules', 'mirror', 'solo', 'difficulty', 'tick', 'time', 'startedAt', 'levelTime', 'depth', 'name']) },
		gameplay: room.gameplay?.save(),
		// The level's own variables (a level snapshot puts them back without
		// touching the campaign-wide state: restoreRoom gameplay: false).
		levelShared: [...room.levelVars ?? []].map(id => [id, room.gameplay?.shared.get(id)]),
		ship: { ...plain(s, SHIP_SKIP), quaternion: s.quaternion.toArray(), inventory: [...s.inventory] },
		arsenal: { primary: pilot.arsenal.primary, secondary: pilot.arsenal.secondary },
		checkpoint: pilot.checkpoint ?? null,
		robots: enemies.list.map(e => ({
			...plain(e, ROBOT_SKIP), quaternion: e.mesh.quaternion.toArray(), contains: e.contains ?? null, on: e.on,
			after: !!e.target, boss: e.boss && { state: e.boss.state, time: e.boss.time },
			provoked: e.provoked.size ? [...e.provoked] : undefined,
		})),
		pickups: pickups.list.filter(p => !p.dead).map(p => ({ powerup: p.powerup, at: p.object.position.toArray(), size: p.size, up: p.up?.toArray() ?? null, life: p.life, vel: p.vel?.toArray() ?? null, ammo: p.ammo, entity: p.entity, on: p.on })),
		doors: doors.list.map(d => ({ net: doors.netState(d), t: d.t, wait: d.wait, hp: d.hp, from: d.from })),
		matcens: matcens.list.map(m => plain(m, ['center'])),
		objects: room.objects.list.map(o => ({ id: o.id, key: o.key, type: o.type, at: o.position.toArray(), vel: o.velocity.toArray(),
			segment: o.segment, hp: o.hp, on: o.on, contactOthers: o.contactOthers, automap: o.automap })),
		walls: level.walls.flatMap((w, i) => w.destroyed ? [i] : []),
		rocks: room.rocks?.save(),
	};
}

// `save` (saveRoom) over `room`, just loaded with the same level. A level
// snapshot (coming back through a transport) skips the ship and the
// campaign-wide gameplay state, putting back only the level's own variables.
export function restoreRoom(room, pilot, save, { ship: withShip = true, gameplay: withGameplay = true } = {}) {
	const { enemies, pickups, doors, matcens, level, wallEffects } = room, s = pilot.ship;
	unplain(room, save.room);
	room.startedAt = room.time - save.room.levelTime;
	if (withGameplay && save.gameplay) room.gameplay?.restore(save.gameplay);
	else if (room.gameplay) {
		for (const [id, v] of save.levelShared ?? save.regionShared ?? []) room.gameplay._write(id, null, v);
		room.gameplay.levelClock = save.gameplay.levelClock ?? save.gameplay.regionClock ?? save.gameplay.clock; // (its timers that ran out since have handlers to run; region...: the names in saves until 2027-01-02)
	}

	if (withShip) {
		const { quaternion, inventory, ...ship } = save.ship;
		unplain(s, ship);
		s.quaternion.fromArray(quaternion);
		if (inventory) { s.inventory = new Map(inventory); recompute(s, s.campaign); }
		Object.assign(pilot.arsenal, save.arsenal, { charge: -1 });
		s.charging = false;
		pilot.checkpoint = save.checkpoint ?? null;
	}

	room.rocks?.restore(save.rocks ?? []);

	// The objects as they were (the fresh load's are cleared; a tow isn't kept).
	pilot.tow = null;
	room.objects.clear();
	for (const o of save.objects ?? []) {
		const spawned = room.objects.spawn(o.type, new THREE.Vector3().fromArray(o.at), o.segment,
			{ key: o.key, on: o.on, contactOthers: o.contactOthers, automap: o.automap }, o.id);
		if (!spawned) continue;
		spawned.velocity.fromArray(o.vel);
		spawned.hp = o.hp;
		room.objects.lastId = Math.max(room.objects.lastId, o.id);
	}

	// The level's robots out, and the saved ones in (the reactor's kept as it
	// is, or left a wreck if it was destroyed, nothing if it was removed).
	const savedReactor = save.robots.find(r => r.reactor);
	for (const e of [...enemies.list]) {
		if (e.reactor && savedReactor) continue;
		enemies.list.splice(enemies.list.indexOf(e), 1);
		enemies.remove(e, !!e.reactor && room.reactorDown);
		if (e.reactor) enemies.reactor = null;
	}
	const v = new THREE.Vector3();
	for (const r of save.robots) {
		const e = r.reactor ? enemies.reactor : enemies.spawn(v.fromArray(r.position), r.robotId, { segment: r.segment, behavior: r.behavior, contains: r.contains, key: r.entity, on: r.on }, r.id);
		if (!e) continue;
		const { quaternion, after, boss, provoked, ...rest } = r;
		unplain(e, rest);
		e.mesh.quaternion.fromArray(quaternion);
		e.provoked = new Set(provoked ?? []);
		e.target = after ? s : null;
		e.boss = boss && { ...boss, room: null };
		enemies.lastId = Math.max(enemies.lastId, e.id);
	}

	pickups.clear();
	for (const p of save.pickups) pickups.spawn(p.powerup, v.fromArray(p.at), { size: p.size, up: p.up, life: p.life, vel: p.vel && new THREE.Vector3().fromArray(p.vel), ammo: p.ammo, entity: p.entity, on: p.on });

	save.doors.forEach((d, i) => {
		const door = doors.list[i];
		if (!door) return;
		doors.setNetState(door, d.net);
		const { net, ...rest } = d;
		Object.assign(door, rest);
	});
	save.matcens.forEach((m, i) => matcens.list[i] && unplain(matcens.list[i], m));
	for (const i of save.walls) if (level.walls[i]) wallEffects.destroy(level.walls[i]);
}
