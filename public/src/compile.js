// The level the game runs, made from a level as it's kept (level.js): its
// records by number in lists (a segment's `id` is its place in the list,
// `key` its id in the file), and what the game needs worked out:
//   - each segment's neighbours, from the portals
//   - its side planes, for a general point-in-segment test (segmentAt),
//     which a spatial hash of segment bounds makes quick
//   - walls to draw and hit, doors (portals with a barrier), and the sides'
//     gameplay (handlers, exits, checkpoints) keyed by side as numbered here
//
// Pure JS so it can be tested in node.
import { bfs, triNormal, centroid } from './levelutil.js';
import { SIDE_VERTS, SEG_BLAST, SEG_ROBOTMAKER, ids } from './level.js';

const cornerKey = corners => corners.map(c => c.map(v => Math.round(v * 100)).join(',')).sort().join('|');

export function compileLevel(doc) {
	const warnings = [];
	const index = new Map(ids(doc.segments).map((key, i) => [key, i])); // a segment's id in the file -> its place here
	// A side named in the file ([segment, side]) as it's numbered here; null if there's none.
	const sideAt = (end, what) => {
		const s = index.get(end?.[0]);
		if (s !== undefined && end[1] >= 0 && end[1] < 6) return [s, end[1]];
		warnings.push(`${what}: no side ${end?.join('/')}`);
		return null;
	};

	// Segment centres = mean of their unique corners.
	const segments = [...index].map(([key, id]) => {
		const s = doc.segments[key], sideCorners = SIDE_VERTS.map(vs => vs.map(i => doc.vertices[s.v[i]]));
		if (sideCorners.flat().includes(undefined)) throw new Error(`segment ${key} has a corner that's no vertex`);
		const uniq = new Map();
		for (const side of sideCorners) for (const c of side) uniq.set(c.join(','), c);
		const center = [0, 0, 0];
		for (const c of uniq.values()) { center[0] += c[0]; center[1] += c[1]; center[2] += c[2]; }
		center[0] /= uniq.size; center[1] /= uniq.size; center[2] /= uniq.size;
		return { id, key, special: s.fill ? SEG_BLAST : s.kind || 0, fill: s.fill ?? null, round: s.round > 0 ? s.round : 0, neighbors: [-1, -1, -1, -1, -1, -1], center, corners: [...uniq.values()], sideCorners,
			hazard: s.hazard ?? null, resource: s.resource ?? null, limit: s.limit ?? 0, transport: s.transport ?? null, active: s.active, // active: a matcen's condition (false: never; undefined: on)
			exit: -1 }; // exit: the side the mine's exit is on, -1 for none
	});

	// Neighbour links: the portals'. One with a barrier is a door (below).
	const taken = new Set(), exits = new Set(), barriers = [];
	for (const [key, p] of Object.entries(doc.portals)) {
		const what = `portal ${key}`, ends = [p.a, ...p.exit ? [] : [p.b]].map(e => sideAt(e, what));
		if (ends.includes(null)) continue;
		if (ends.some(([s, k]) => taken.has(s * 6 + k))) { warnings.push(`${what}: its side has a portal already; left out`); continue; }
		for (const [s, k] of ends) taken.add(s * 6 + k);
		const [[a, ka], b] = ends;
		if (p.exit) { exits.add(a * 6 + ka); if (segments[a].exit < 0) segments[a].exit = ka; continue; }
		if (cornerKey(segments[a].sideCorners[ka]) !== cornerKey(segments[b[0]].sideCorners[b[1]])) warnings.push(`${what}: sides ${p.a.join('/')} and ${p.b.join('/')} don't meet`);
		segments[a].neighbors[ka] = b[0];
		segments[b[0]].neighbors[b[1]] = a;
		if (p.barrier) barriers.push({ key: Number(key), barrier: p.barrier, ends });
	}

	// Side planes (inward facing) for point-in-segment tests, and walls.
	// Openings' sides are kept for the doors.
	const walls = [], openings = new Map(); // segment * 6 + side -> the side, as a wall is
	for (const s of segments) {
		s.planes = [];
		for (let k = 0; k < 6; k++) {
			const side = doc.segments[s.key].sides?.[k] ?? null, [base, over] = side?.layers ?? [];
			let corners = s.sideCorners[k], uvs = base?.uv, ovlUvs = over?.uv, light = side?.light;
			const n = triNormal(corners[0], corners[1], corners[2]);
			const fc = centroid(corners);
			const toC = [s.center[0] - fc[0], s.center[1] - fc[1], s.center[2] - fc[2]];
			if (n[0] * toC[0] + n[1] * toC[1] + n[2] * toC[2] < 0) {
				const flip = a => a && [a[0], a[3], a[2], a[1]];
				corners = flip(corners); uvs = flip(uvs); ovlUvs = flip(ovlUvs); light = flip(light);
			}
			// Quads are split along their 0-2 diagonal. A warped wall that would
			// bulge into the segment that way starts at the next corner, to be
			// split along the other, as in the original (tight spots stay passable).
			if (s.neighbors[k] < 0) {
				const [p, q, r, t] = corners, m = triNormal(p, q, r);
				if (m[0] * (t[0] - p[0]) + m[1] * (t[1] - p[1]) + m[2] * (t[2] - p[2]) < 0) {
					const turn = a => a && [a[1], a[2], a[3], a[0]];
					corners = turn(corners); uvs = turn(uvs); ovlUvs = turn(ovlUvs); light = turn(light);
				}
			}
			// Two triangle planes per side; a warped side is then handled exactly.
			for (const tri of [[0, 1, 2], [0, 2, 3]]) {
				const tn = triNormal(corners[tri[0]], corners[tri[1]], corners[tri[2]]);
				const p = corners[tri[0]];
				s.planes.push([tn[0], tn[1], tn[2], -(tn[0] * p[0] + tn[1] * p[1] + tn[2] * p[2])]);
			}
			const texture = base?.m ?? null, overlay = over && uvs ? { overlay: over.m, ovlUvs } : {};
			if (s.neighbors[k] >= 0) { openings.set(s.id * 6 + k, { segment: s.id, dir: k, corners, uvs, light, texture, ...overlay }); continue; }
			// Material: light panels (brig* textures) are drawn unlit.
			// A wall with an alternate texture (sides[].alt) swaps when its condition holds.
			const wall = { segment: s.id, dir: k, corners, uvs, light, material: /^brig([0-9_#]|$)/.test(texture || '') ? 'light' : 'wall', texture, noise: side?.noise, lamp: side?.lamp, alt: doc.sides?.[`${s.key}/${k}`]?.alt ?? null, ...overlay };
			// The mine's exit (the end of the exit corridor) is drawn black.
			if (exits.has(s.id * 6 + k)) Object.assign(wall, { material: 'exit', texture: null, overlay: undefined, ovlUvs: undefined });
			walls.push(wall);
		}
	}

	// Doors (and blastable, illusion and closed walls): one per portal with a
	// barrier, with a side facing into each segment it's drawn from.
	const doors = [], doorAt = new Map(), doorOf = new Map(); // segment * 6 + side -> door id; a portal's id in the file -> its door's
	for (const { key, barrier, ends } of barriers) {
		const sides = ends.map(([s, k], i) => ({ ...openings.get(s * 6 + k), ...barrier['ab'[i]] })).filter(x => x.uvs && !x.hidden)
			.map(({ hidden, ...x }) => x);
		if (!sides.length) { warnings.push(`portal ${key}: its barrier has no side to draw; left open`); continue; }
		const center = centroid(sides[0].corners);
		const radius = Math.max(...sides[0].corners.map(c => Math.hypot(c[0] - center[0], c[1] - center[1], c[2] - center[2])));
		const id = doors.length;
		doors.push({ id, key, type: barrier.type, clip: barrier.clip ?? -1, hp: barrier.hp ?? 0, auto: !!barrier.auto, off: !!barrier.off, center, radius, sides,
			access: barrier.access ?? null, hold: barrier.hold ?? null, shownWhen: barrier.shownWhen ?? null,
			mech: { bump: barrier.mech?.bump ?? true, shot: barrier.mech?.shot ?? true } });
		for (const x of sides) doorAt.set(x.segment * 6 + x.dir, id);
		doorOf.set(key, id);
	}
	// The sides' gameplay: handlers, checkpoints, exits (level.js `sides`),
	// keyed by segment * 6 + side as numbered here.
	const sideData = new Map();
	for (const [at, d] of Object.entries(doc.sides ?? {})) {
		const side = sideAt(at.split('/').map(Number), `side ${at}`);
		if (side) sideData.set(side[0] * 6 + side[1], d);
	}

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

	// Entities, by what they are, at their places. One outside every segment
	// goes to the centre of the segment the file names.
	const placed = { start: [], robot: [], powerup: [], hostage: [], reactor: [], light: [], object: [] };
	for (const [key, e] of Object.entries(doc.entities)) {
		const what = Object.keys(placed).find(k => e[k]);
		if (!what) { warnings.push(`entity ${key} is nothing known; left out`); continue; }
		const o = { key: Number(key), ...e[what], position: e.at.slice(), up: e.up ?? null, forward: e.forward ?? null,
			on: e.on ?? null, contactOthers: !!e.contactOthers, automap: e.automap };
		if (what !== 'start') {
			o.segment = segmentAt(...o.position);
			if (o.segment < 0) {
				o.segment = index.get(e.segment);
				if (o.segment === undefined) { warnings.push(`${what} in missing segment ${e.segment}; skipped`); continue; }
				o.position = segments[o.segment].center.slice();
			}
		}
		placed[what].push(o);
	}
	// Start: the first start position inside the level.
	let start = startAt(placed.start[0]?.position);
	if (!start && segments.length) {
		warnings.push('no start position inside a segment; using the first segment');
		start = { segment: 0, position: segments[0].center.slice() };
	}
	if (start) {
		const unreachable = bfs(segments, start.segment).filter(d => d < 0).length;
		if (unreachable) warnings.push(`${unreachable} segment(s) unreachable from the start`);
	}
	const facing = s => s ? { up: s.up, forward: s.forward } : null;

	return {
		title: doc.name, settings: doc.settings ?? {}, segmentIndex: index, // (name: the file's, once it's read: data.js)
		segments, walls, warnings,
		// Robots ({ id: which robot (gamedata.json), contains, behavior, station:
		// its segment }), powerups ({ id }), hostages ({ size }) and lights, each
		// with its segment, position, up and forward; the reactor, or null.
		spawns: placed.robot.map(r => ({ ...r, contains: r.contains ?? null, behavior: r.behavior ?? 'normal', station: index.get(r.station) ?? null })),
		powerups: placed.powerup, hostages: placed.hostage, lights: placed.light, reactor: placed.reactor[0] ?? null, objects: placed.object,
		doors, doorAt, sides: sideData, variables: doc.variables ?? {},
		// Materialization centres: { segment, robots: [robot ids], active: its condition }.
		matcens: segments.filter(s => s.special === SEG_ROBOTMAKER).map(s => ({ segment: s.id, robots: doc.segments[s.key].robots ?? [], active: s.active })),
		start: start && { ...start, facing: facing(placed.start[0]) },
		// Every player start inside the level (the first is `start`), for
		// more ships: segment, position and facing ({ up, forward }).
		starts: placed.start.map(s => { const at = startAt(s.position); return at && { ...at, facing: facing(s) }; }).filter(Boolean),
		segmentAt, trackSegment,
	};
}
