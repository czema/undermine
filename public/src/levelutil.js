// Small level helpers: seeded random numbers, path distances between
// segments, powerup kinds, mm:ss and face geometry. Pure JS so it can be
// tested in node.

// The keys, and their powerup ids.
export const KEYS = [{ name: 'blue', powerup: 4 }, { name: 'red', powerup: 5 }, { name: 'gold', powerup: 6 }];

export function mulberry32(seed) {
	let a = seed >>> 0;
	return function () {
		a = (a + 0x6D2B79F5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

// What picking up a level powerup does, by powerup id (gamedata.json's
// powerups table): one of our pickup kinds, with an amount multiplier or a
// label. Ids not listed (unused slots) are left out of the level. Hostages
// are picked up as one too: 'hostage'.
const POWERUP_KINDS = {
	0: { kind: 'shield', amount: 2 },          // extra life
	1: { kind: 'energy' },
	2: { kind: 'shield' },
	3: { kind: 'laser', label: 'LASER BOOSTED' },
	...Object.fromEntries(KEYS.map(k => [k.powerup, { kind: 'key', key: k.name, label: `${k.name.toUpperCase()} KEY` }])),
	// Weapons: slot is the PRIMARIES or SECONDARIES index (weapons.js).
	10: { kind: 'secondary', slot: 0, count: 1, label: 'CONCUSSION MISSILE' },
	11: { kind: 'secondary', slot: 0, count: 4, label: '4 CONCUSSION MISSILES' },
	12: { kind: 'quad', label: 'QUAD LASERS' },
	13: { kind: 'primary', slot: 1, label: 'VULCAN CANNON' },
	14: { kind: 'primary', slot: 2, label: 'SPREADFIRE CANNON' },
	15: { kind: 'primary', slot: 3, label: 'PLASMA CANNON' },
	16: { kind: 'primary', slot: 4, label: 'FUSION CANNON' },
	17: { kind: 'secondary', slot: 2, count: 4, label: '4 PROXIMITY BOMBS' },
	18: { kind: 'secondary', slot: 1, count: 1, label: 'HOMING MISSILE' },
	19: { kind: 'secondary', slot: 1, count: 4, label: '4 HOMING MISSILES' },
	20: { kind: 'secondary', slot: 3, count: 1, label: 'SMART MISSILE' },
	21: { kind: 'secondary', slot: 4, count: 1, label: 'MEGA MISSILE' },
	22: { kind: 'vulcanAmmo', label: 'VULCAN AMMO' },
	23: { kind: 'cloak', label: 'CLOAKING DEVICE' },
	25: { kind: 'invulnerable', label: 'INVULNERABILITY' },
	hostage: { kind: 'hostage', label: 'HOSTAGE RESCUED' },
};
export function powerupKind(id) { return POWERUP_KINDS[id] || null; }

// Whole seconds `s` as mm:ss (minutes go past 59).
export const clock = s => [Math.floor(s / 60), s % 60].map(n => String(n).padStart(2, '0')).join(':');

// Path distance (in segments) from `from` (a segment, or a list of them: to
// the nearest) to every segment; -1 if unreachable. `pass(segment, side)`,
// if given, says whether a side can be crossed.
export function bfs(segments, from, pass = null) {
	const dist = new Int32Array(segments.length).fill(-1);
	const queue = [];
	for (const s of [from].flat()) if (s >= 0 && dist[s] < 0) { dist[s] = 0; queue.push(s); }
	for (let qi = 0; qi < queue.length; qi++) {
		const s = segments[queue[qi]];
		for (let k = 0; k < s.neighbors.length; k++) {
			const n = s.neighbors[k];
			if (n >= 0 && dist[n] < 0 && (!pass || pass(s.id, k))) {
				dist[n] = dist[s.id] + 1;
				queue.push(n);
			}
		}
	}
	return dist;
}
// Those to the segment with the exit side.
export const toExit = (segments, pass = null) => bfs(segments, segments.findIndex(s => s.exit >= 0), pass);

// The side of segment `seg` to take down distance field `d` (from bfs): to
// the neighbour nearest the field's start, if it's nearer than `seg` (`up`:
// the farthest, if it's farther), through a side `ok(k)` allows. -1 if none.
export function downhill(segments, d, seg, ok = () => true, up = false) {
	const sign = up ? -1 : 1;
	let best = -1, bestD = d[seg] >= 0 ? d[seg] * sign : Infinity;
	segments[seg].neighbors.forEach((n, k) => {
		if (n >= 0 && d[n] >= 0 && d[n] * sign < bestD && ok(k)) { best = k; bestD = d[n] * sign; }
	});
	return best;
}

// Unit normal of the plane through points a, b, c (arrays), wound a -> b -> c.
export function triNormal(a, b, c) {
	const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
	const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
	const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
	const l = Math.hypot(nx, ny, nz) || 1;
	return [nx / l, ny / l, nz / l];
}

// A side's (or wall's) normal, from its first three corners.
export const faceNormal = c => triNormal(c[0], c[1], c[2]);

// The mean of a list of corners.
export function centroid(c) {
	return [0, 1, 2].map(i => c.reduce((sum, p) => sum + p[i], 0) / c.length);
}
