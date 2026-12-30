// Builds a playable level from level data (see rdlToLevel() in rdl.js).
//
// Segments are arbitrary six-sided cells (not grid cubes), so this module
// derives:
//   - neighbour links, by matching the corner sets of open sides
//   - a general point-in-segment test (segmentAt) using each segment's side
//     planes, accelerated with a spatial hash of segment bounds
//
// Pure JS so it can be tested in node.
import { bfs, triNormal, centroid } from './levelutil.js';
import { SEG_BLAST } from './rdl.js';

// Wall types drawn and handled by doors.js rather than as static walls.
const SPECIAL_WALLS = new Set(['door', 'blastable', 'illusion', 'closed']);
const DOOR_PRIORITY = ['door', 'blastable', 'closed', 'illusion'];

const cornerKey = corners => corners
	.map(c => c.map(v => Math.round(v * 100)).join(','))
	.sort()
	.join('|');

export function importLevel(data) {
	const segs = data.segments;
	const warnings = [];

	// Segment centres = mean of their unique corners.
	const segments = segs.map((s, id) => {
		const uniq = new Map();
		for (const side of s.sides) for (const c of side.corners) uniq.set(c.join(','), c);
		const center = [0, 0, 0];
		for (const c of uniq.values()) { center[0] += c[0]; center[1] += c[1]; center[2] += c[2]; }
		center[0] /= uniq.size; center[1] /= uniq.size; center[2] /= uniq.size;
		return { id, special: s.special || 0, neighbors: [-1, -1, -1, -1, -1, -1], center, corners: [...uniq.values()], sideCorners: s.sides.map(x => x.corners),
			exit: s.sides.findIndex(x => x.exit) }; // exit: the side the mine's exit is on, -1 for none
	});

	// Neighbour links: an open side pairs with the open side of another
	// segment that has the same four corners.
	const byKey = new Map();
	const partner = new Map(); // 'seg:side' -> 'seg:side' across the opening
	segs.forEach((s, si) => s.sides.forEach((side, k) => {
		if (!side.open) return;
		const key = cornerKey(side.corners);
		if (!byKey.has(key)) byKey.set(key, []);
		byKey.get(key).push([si, k]);
	}));
	for (const [, list] of byKey) {
		if (list.length === 2) {
			const [[a, ka], [b, kb]] = list;
			segments[a].neighbors[ka] = b;
			segments[b].neighbors[kb] = a;
			partner.set(`${a}:${ka}`, `${b}:${kb}`);
			partner.set(`${b}:${kb}`, `${a}:${ka}`);
		} else {
			warnings.push(`open side(s) ${list.map(([s, k]) => `${s}:${k}`).join(' ')} matched ${list.length - 1} partner(s); treated as wall`);
		}
	}

	// Side planes (inward facing) for point-in-segment tests, and walls.
	// Open sides with a door-like wall record are collected for doors.
	const walls = [];
	// A "none" (normal) record on an open side is solid and drawn, as in the
	// original (minerva's floors): a closed wall.
	const recs = new Map((data.wallInfo || []).map(w => [`${w.segment}:${w.side}`, w.type === 'none' ? { ...w, type: 'closed' } : w]));
	const doorSides = new Map();
	for (const s of segments) {
		s.planes = [];
		segs[s.id].sides.forEach((side, k) => {
			let corners = side.corners, uvs = side.uvs, light = side.light;
			const n = triNormal(corners[0], corners[1], corners[2]);
			const fc = centroid(corners);
			const toC = [s.center[0] - fc[0], s.center[1] - fc[1], s.center[2] - fc[2]];
			if (n[0] * toC[0] + n[1] * toC[1] + n[2] * toC[2] < 0) {
				const flip = a => a && [a[0], a[3], a[2], a[1]];
				corners = flip(corners); uvs = flip(uvs); light = flip(light);
			}
			// Quads are split along their 0-2 diagonal. A warped wall that would
			// bulge into the segment that way starts at the next corner, to be
			// split along the other, as in the original (tight spots stay passable).
			if (s.neighbors[k] < 0) {
				const [p, q, r, t] = corners, m = triNormal(p, q, r);
				if (m[0] * (t[0] - p[0]) + m[1] * (t[1] - p[1]) + m[2] * (t[2] - p[2]) < 0) {
					const turn = a => a && [a[1], a[2], a[3], a[0]];
					corners = turn(corners); uvs = turn(uvs); light = turn(light);
				}
			}
			// Two triangle planes per side; a warped side is then handled exactly.
			for (const tri of [[0, 1, 2], [0, 2, 3]]) {
				const tn = triNormal(corners[tri[0]], corners[tri[1]], corners[tri[2]]);
				const p = corners[tri[0]];
				s.planes.push([tn[0], tn[1], tn[2], -(tn[0] * p[0] + tn[1] * p[1] + tn[2] * p[2])]);
			}
			if (s.neighbors[k] >= 0) {
				const rec = recs.get(`${s.id}:${k}`);
				// On a blastable segment's openings an illusion (or an invisible wall) is only a mark: its texture says what opens it (rock.js).
				const blast = [s, segments[s.neighbors[k]]].filter(x => x.special === SEG_BLAST);
				if (blast.length && ['illusion', 'open'].includes(rec?.type)) { for (const x of blast) (x.marks ??= []).push(side.texture); return; }
				if (rec && SPECIAL_WALLS.has(rec.type) && uvs) doorSides.set(`${s.id}:${k}`, {
					segment: s.id, dir: k, corners, uvs, light, texture: side.texture,
					overlay: side.overlay, overlayRot: side.overlayRot || 0,
					flags: rec.flags, keys: rec.keys, rec,
				});
				return;
			}
			// Material: light panels (brig* textures) are drawn unlit.
			const wall = { segment: s.id, dir: k, corners, uvs, light, material: /^brig([0-9_#]|$)/.test(side.texture || '') ? 'light' : 'wall', texture: side.texture, noise: side.noise };
			// The mine's exit (the end of the exit corridor) is drawn black.
			if (side.exit) { wall.material = 'exit'; wall.texture = null; walls.push(wall); return; }
			if (side.overlay && uvs) { wall.overlay = side.overlay; wall.overlayRot = side.overlayRot || 0; }
			walls.push(wall);
		});
	}

	// Doors (and blastable, illusion and closed walls): one per opening,
	// with a side facing into each segment.
	const doors = [], doorAt = new Map(); // segment * 6 + side -> door id
	for (const [key, a] of doorSides) {
		if (doorAt.has(a.segment * 6 + a.dir)) continue;
		const b = doorSides.get(partner.get(key));
		const sides = b ? [a, b] : [a];
		const types = sides.map(x => x.rec.type);
		const type = DOOR_PRIORITY.find(t => types.includes(t));
		const clip = sides.map(x => x.rec.clip).find(c => c >= 0) ?? -1;
		const center = centroid(a.corners);
		const radius = Math.max(...a.corners.map(c => Math.hypot(c[0] - center[0], c[1] - center[1], c[2] - center[2])));
		const id = doors.length;
		doors.push({ id, type, clip, hp: Math.max(...sides.map(x => x.rec.hp)), center, radius, sides: sides.map(({ rec, ...x }) => x) });
		for (const x of sides) doorAt.set(x.segment * 6 + x.dir, id);
	}
	const triggers = data.triggers || [];
	// Triggers by the side they sit on (segment * 6 + side; fired by flying
	// through it, or by shooting it).
	const sideTriggers = new Map();
	for (const w of data.wallInfo || []) if (w.trigger >= 0 && triggers[w.trigger]) sideTriggers.set(w.segment * 6 + w.side, w.trigger);

	// Spatial hash of segment bounds for segmentAt.
	const CELL = 40;
	const grid = new Map();
	const gk = (x, y, z) => x + ',' + y + ',' + z;
	for (const s of segments) {
		const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
		for (const c of s.corners) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], c[i]); hi[i] = Math.max(hi[i], c[i]); }
		for (let x = Math.floor(lo[0] / CELL); x <= Math.floor(hi[0] / CELL); x++)
			for (let y = Math.floor(lo[1] / CELL); y <= Math.floor(hi[1] / CELL); y++)
				for (let z = Math.floor(lo[2] / CELL); z <= Math.floor(hi[2] / CELL); z++) {
					const key = gk(x, y, z);
					if (!grid.has(key)) grid.set(key, []);
					grid.get(key).push(s.id);
				}
	}
	const inside = (s, x, y, z, tol) => {
		for (const p of s.planes) if (p[0] * x + p[1] * y + p[2] * z + p[3] < -tol) return false;
		return true;
	};
	const segmentAt = (x, y, z) => {
		const list = grid.get(gk(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL)));
		if (!list) return -1;
		for (const id of list) if (inside(segments[id], x, y, z, 0.05)) return id;
		// Slightly non-convex segments: accept a near miss.
		for (const id of list) if (inside(segments[id], x, y, z, 1.5)) return id;
		return -1;
	};

	// The segment a moving thing is in, given the one it was in (-1 if
	// unknown): most frames it is still there or has just crossed into a
	// neighbour, and near a boundary it stays where it was.
	const trackSegment = (prev, x, y, z) => {
		const s = segments[prev];
		if (s) {
			if (inside(s, x, y, z, 0.05)) return prev;
			for (const n of s.neighbors) if (n >= 0 && inside(segments[n], x, y, z, 0.05)) return n;
			if (inside(s, x, y, z, 1.5)) return prev;
		}
		const found = segmentAt(x, y, z);
		return found >= 0 ? found : prev;
	};

	// A start position `pos` in the level: its segment, and the position,
	// moved to the segment's centre if it's on (or near) the segment's
	// boundary, which would put the ship in a wall. Null if it's outside
	// every segment.
	const startAt = pos => {
		const seg = pos ? segmentAt(pos[0], pos[1], pos[2]) : -1;
		if (seg < 0) return null;
		const s = segments[seg];
		const clearance = Math.min(...s.planes.map(p => p[0] * pos[0] + p[1] * pos[1] + p[2] * pos[2] + p[3]));
		return { segment: seg, position: clearance < 3 ? s.center.slice() : pos.slice() };
	};
	// Start: the authored start position, if there's one inside the level.
	let start = startAt(data.start);
	if (!start) {
		warnings.push('no start position inside a segment; using segment 0');
		start = { segment: 0, position: segments[0].center.slice() };
	}

	const dist = bfs(segments, start.segment);
	const unreachable = dist.filter(d => d < 0).length;
	if (unreachable) warnings.push(`${unreachable} segment(s) unreachable from the start`);

	// Objects placed in the level, at their positions. One outside every
	// segment goes to the centre of the segment the file names.
	const place = (list, what) => {
		const out = [];
		for (const o of list || []) {
			let segment = segmentAt(o.position[0], o.position[1], o.position[2]);
			let position = o.position.slice();
			if (segment < 0) {
				segment = o.segment;
				if (!segments[segment]) { warnings.push(`${what} in missing segment ${o.segment}; skipped`); continue; }
				position = segments[segment].center.slice();
			}
			out.push({ id: o.id, segment, position, up: o.up ?? null, forward: o.forward ?? null, contains: o.contains ?? null,
				behavior: o.behavior ?? 'normal', station: o.station ?? null, size: o.size ?? null });
		}
		return out;
	};

	const powerups = place(data.powerups, 'powerup');
	const hostages = place(data.hostages, 'hostage'); // (with their size)
	const spawns = place(data.robots, 'robot');

	const reactor = data.reactor ? place([data.reactor], 'reactor').map(r => ({ ...data.reactor, ...r }))[0] || null : null;

	return {
		name: data.name, reactor,
		segments, walls, spawns, powerups, hostages, warnings,
		doors, doorAt, triggers, sideTriggers, reactorLinks: data.reactorLinks || [],
		// Materialization centres: { segment, robots: [robot ids] } (rdl.js).
		matcens: (data.matcens || []).filter(m => segments[m.segment]),
		start: { ...start, facing: data.startFacing ?? null },
		// Every player start inside the level (the first is `start`), for
		// more ships: segment, position and facing ({ up, forward }).
		starts: (data.starts || []).map(s => {
			const at = startAt(s.position);
			return at && { ...at, facing: { up: s.up, forward: s.forward } };
		}).filter(Boolean),
		segmentAt, trackSegment,
	};
}
