// The editor's changes to a level as it's kept (level.js). A Draft holds the
// level and what's been done to it: a change puts a new record in a table or
// takes one out (a record itself is never changed in place), a step is the
// changes between two commits, and steps can be taken back and made again.
// The campaign's file (campaign.js) is changed the same way, by the same
// steps: its tables are 'c:variables' and so on.
// The operations below make their changes on a draft; the editor commits.
// Pure JS, so it's tested in node (test/edit.test.mjs).
import { SIDE_VERTS, OPPOSITE, newId, portalsBySide, emptyLevel } from '../level.js';
import { checkHandlers, checkConds } from '../gameplay.js';
import { withRegionVariables } from '../campaign.js';

export class Draft {
	constructor(level, campaign = null) {
		this.level = level;
		this.campaign = campaign;
		this.done = []; // steps: { label, changes: [[table, id, before, after]] }
		this.undone = [];
		this.open = new Map(); // this step's so far: 'table/id' -> [table, id, before]
		this.dirty = this.campaignDirty = false; // changed since it was saved (the editor's to clear)
	}

	// Record `id` of `table` is `record` from now on (undefined: gone). The
	// level's own values go the same way: table 'settings', or '' for its name ('c:' for the campaign's).
	set(table, id, record) {
		const key = `${table}/${id}`, t = this._table(table);
		if (!this.open.has(key)) this.open.set(key, [table, id, t[id]]);
		if (record === undefined) delete t[id]; else t[id] = record;
	}
	del(table, id) { this.set(table, id, undefined); }

	// The step so far is kept, as `label`. False if it changed nothing.
	commit(label) {
		const changes = [...this.open.values()].map(([t, id, before]) => [t, id, before, this._table(t)[id]]).filter(c => c[2] !== c[3]);
		this.open.clear();
		if (!changes.length) return false;
		this.done.push({ label, changes });
		this.undone.length = 0;
		this._changed(changes);
		return true;
	}
	// The step so far is dropped (a drag given up).
	cancel() {
		for (const [t, id, before] of this.open.values()) this._put(t, id, before);
		this.open.clear();
	}
	// The last step taken back, or made again: its label, or null if there's none.
	undo() { return this._move(this.done, this.undone, 2); }
	redo() { return this._move(this.undone, this.done, 3); }

	_move(from, to, which) {
		const step = from.pop();
		if (!step) return null;
		for (const c of step.changes) this._put(c[0], c[1], c[which]);
		to.push(step);
		this._changed(step.changes);
		return step.label;
	}
	_changed(changes) {
		for (const c of changes) this[c[0].startsWith('c:') ? 'campaignDirty' : 'dirty'] = true;
	}
	_table(t) {
		const doc = t.startsWith('c:') ? this.campaign : this.level, name = t.replace('c:', '');
		return name ? doc[name] ??= {} : doc;
	}
	_put(t, id, record) { if (record === undefined) delete this._table(t)[id]; else this._table(t)[id] = record; }
}

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]), unit = a => mul(a, 1 / (len(a) || 1));
const mean = list => mul(list.reduce(add, [0, 0, 0]), 1 / list.length);
const r4 = x => Math.round(x * 1e4) / 1e4; // (what's written to the file: no long tails)
const clone = x => JSON.parse(JSON.stringify(x));

const TILE = 20; // units a texture covers
// The corner at the other end of the edge that leaves side `k` at corner `i` (or comes to it): ACROSS[k][i].
const ACROSS = SIDE_VERTS.map((side, k) => {
	const sidesOf = i => SIDE_VERTS.flatMap((s, j) => s.includes(i) ? [j] : []), map = {};
	for (const i of side) {
		const j = SIDE_VERTS[OPPOSITE[k]].find(o => sidesOf(o).filter(x => sidesOf(i).includes(x)).length === 2);
		map[i] = j; map[j] = i;
	}
	return map;
});

// Side `k` of segment `seg`: its corners' vertex ids, and their places.
export const sideVerts = (level, seg, k) => SIDE_VERTS[k].map(i => level.segments[seg].v[i]);
export const sidePoints = (level, seg, k) => sideVerts(level, seg, k).map(v => level.vertices[v]);
export const segmentCenter = (level, seg) => mean(level.segments[seg].v.map(v => level.vertices[v]));
// Its normal, out of the segment.
export function outward(level, seg, k) {
	const c = sidePoints(level, seg, k), n = unit(cross(sub(c[2], c[0]), sub(c[3], c[1])));
	return dot(n, sub(mean(c), segmentCenter(level, seg))) < 0 ? mul(n, -1) : n;
}
// A texture laid flat over it, one every TILE units: u back along its 0-3
// edge, v along its 0-1 edge (as the levels made from .rdl files have them).
export function fitUv(level, seg, k) {
	const c = sidePoints(level, seg, k), U = r4(len(sub(c[3], c[0])) / TILE), V = r4(len(sub(c[1], c[0])) / TILE);
	return [[0, 0], [0, V], [-U, V], [-U, 0]];
}

// A segment's corners, as they're numbered, on a cube 2 units across.
const CUBE = [[-1, 1, -1], [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, 1], [-1, -1, 1], [1, -1, 1], [1, 1, 1]];

const withSide = (S, k, side) => ({ ...S, sides: S.sides.map((x, j) => j === k ? side : x) });
// A wall for a side that has none (an opening's): the texture of one of its segment's walls, laid flat.
function wallFor(level, seg, k) {
	const donor = level.segments[seg].sides.find(Boolean), light = donor ? r4(donor.light.reduce((a, b) => a + b) / 4) : 0.5;
	return { layers: [{ m: donor?.layers[0].m ?? 'rock001', uv: fitUv(level, seg, k) }], light: [light, light, light, light] };
}
function ensureWall(d, seg, k) {
	const S = d.level.segments[seg];
	if (!S.sides[k]) d.set('segments', seg, withSide(S, k, wallFor(d.level, seg, k)));
}

// A new level: one segment `size` units across round the origin, with the ship's start in it.
export function newLevel(name, size = 20, texture = 'rock001') {
	const level = emptyLevel(name);
	const v = CUBE.map(p => { level.vertices[newId(level)] = mul(p, size / 2); return level.last; });
	const seg = newId(level);
	level.segments[seg] = { v, sides: Array(6).fill(null) };
	level.segments[seg].sides = SIDE_VERTS.map((_, k) => ({ layers: [{ m: texture, uv: fitUv(level, seg, k) }], light: [0.25, 0.25, 0.25, 0.25] }));
	level.entities[newId(level)] = { start: {}, at: [0, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], segment: seg };
	return level;
}

// Vertices moved: `from` (id -> where it was) by `delta`.
export function moveVertices(d, from, delta) {
	for (const [id, p] of from) d.set('vertices', id, add(p, delta).map(r4));
}

// The same vertices turned about the line through `pivot` along `axis` (a
// unit vector), by `degrees`; or (stretch) each `factor` times as far along
// `axis` from `pivot` as it was.
function turned(p, pivot, axis, degrees) {
	const t = degrees * Math.PI / 180, c = Math.cos(t), s = Math.sin(t), r = sub(p, pivot);
	return add(pivot, add(add(mul(r, c), mul(cross(axis, r), s)), mul(axis, dot(r, axis) * (1 - c))));
}
export function turnVertices(d, from, pivot, axis, degrees) {
	for (const [id, p] of from) d.set('vertices', id, turned(p, pivot, axis, degrees).map(r4));
}
export function stretchVertices(d, from, pivot, axis, factor) {
	for (const [id, p] of from) d.set('vertices', id, add(p, mul(axis, dot(sub(p, pivot), axis) * (factor - 1))).map(r4));
}

// A new segment on wall `a` ([segment, side]), out to the corners `far`
// (vertex ids, one for each of the side's): its walls carry on those of the
// segment it's on, their textures running on at the same size. `open`: its
// far end is an opening (bridge), not the wall moved out. Returns its id.
function grow(d, [seg, k], far, open = false) {
	const L = d.level, S = L.segments[seg], k2 = OPPOSITE[k], v = [];
	SIDE_VERTS[k].forEach((i, p) => { v[ACROSS[k][i]] = S.v[i]; v[i] = far[p]; });
	const at = i => L.vertices[S.v[i]], out = i => L.vertices[v[i]];
	const sides = S.sides.map((old, j) => {
		if (j === k2 || j === k && open) return null;
		const side = old ?? wallFor(L, seg, j);
		if (j === k) return clone(side);
		// Each corner's: the near ones as the wall has them there, the far
		// ones as far on again as they are out (c: the wall's corner it's at, or out from).
		const uvOf = c => side.layers[0].uv[SIDE_VERTS[j].indexOf(c)];
		const corner = SIDE_VERTS[j].map(i => SIDE_VERTS[k].includes(i) ? { c: i, by: len(sub(out(i), at(i))) / (len(sub(at(i), at(ACROSS[k][i]))) || 1) } : { c: ACROSS[k][i], by: 0 });
		const uv = corner.map(({ c, by }) => { const [u, w] = uvOf(c), [u0, w0] = uvOf(ACROSS[k][c]); return [r4(u + (u - u0) * by), r4(w + (w - w0) * by)]; });
		return { ...clone(side), layers: [{ m: side.layers[0].m, uv }], light: corner.map(({ c }) => side.light[SIDE_VERTS[j].indexOf(c)]) };
	});
	const id = newId(L);
	d.set('segments', id, S.round ? { v, sides, round: S.round } : { v, sides }); // (a rounded tunnel goes on rounded)
	d.set('portals', newId(L), { a: [seg, k], b: [id, k2] });
	return id;
}

// Wall `a` ([segment, side]) pushed out `length` units: a new segment on it. Returns its id, or null if `a` is an opening.
export function extrude(d, a, length) {
	const L = d.level;
	if (portalsBySide(L).has(a.join('/'))) return null;
	const n = mul(outward(L, ...a), length);
	return grow(d, a, sidePoints(L, ...a).map(p => { d.set('vertices', newId(L), add(p, n).map(r4)); return L.last; }));
}

// A tunnel on from wall `a`: `n` segments, each `length` long, with its far
// end turned `yaw` and `pitch` degrees (about the end's own up and across),
// rolled `roll` degrees and `scale` times the size of the one before: it
// bends, climbs, twists and narrows as it goes. Returns their ids.
export function tunnel(d, a, n, length, { yaw = 0, pitch = 0, roll = 0, scale = 1 } = {}) {
	const L = d.level, made = [];
	if (portalsBySide(L).has(a.join('/'))) return made;
	for (let i = 0; i < n; i++) {
		const c = sidePoints(L, ...a), out = outward(L, ...a), mid = add(mean(c), mul(out, length));
		let far = c.map(p => add(mid, mul(sub(add(p, mul(out, length)), mid), scale)));
		for (const [axis, by] of [[unit(sub(c[1], c[0])), yaw], [unit(sub(c[3], c[0])), pitch], [out, roll]]) if (by) far = far.map(p => turned(p, mid, axis, by));
		a = [grow(d, a, far.map(p => { d.set('vertices', newId(L), p.map(r4)); return L.last; })), a[1]];
		made.push(a[0]);
	}
	return made;
}

// A room on wall `a`: `w` by `h` cells across, each the wall's size, and
// `deep` cells out, `length` each, all open to one another. Returns their ids.
export function room(d, a, w, h, deep, length) {
	const L = d.level, k = a[1], at = new Map(); // 'across,up,out' -> the cell there
	if (portalsBySide(L).has(a.join('/'))) return [];
	const [s, t] = [0, 1, 2, 3, 4, 5].filter(j => j !== k && j !== OPPOSITE[k] && j < OPPOSITE[j]); // (one of each pair of sides across it)
	// Cells on from the one at `p`, one step along axis `x` at a time as far as `to`: each out by the width of the last that way.
	const run = (p, x, side, to, by) => {
		for (let c = at.get(`${p}`), i = Math.sign(to); i && Math.abs(i) <= Math.abs(to); i += Math.sign(to)) {
			c = extrude(d, [c, side], by ?? len(sub(mean(sidePoints(L, c, side)), mean(sidePoints(L, c, OPPOSITE[side])))));
			at.set(`${p.map((v, j) => j === x ? v + i : v)}`, c);
		}
	};
	const lo = n => -Math.floor((n - 1) / 2), hi = n => Math.ceil((n - 1) / 2);
	at.set('0,0,-1', a[0]);
	run([0, 0, -1], 2, k, deep, length);
	at.delete('0,0,-1');
	for (let n = 0; n < deep; n++) {
		for (const [side, to] of [[s, hi(w)], [OPPOSITE[s], lo(w)]]) run([0, 0, n], 0, side, to);
		for (let i = lo(w); i <= hi(w); i++) for (const [side, to] of [[t, hi(h)], [OPPOSITE[t], lo(h)]]) run([i, 0, n], 1, side, to);
	}
	// Every two side by side, not open to each other yet, are joined: their corners brought together, if the wall wasn't square.
	for (const [key, cell] of at) {
		const [i, j, n] = key.split(',').map(Number);
		for (const [side, next] of [[s, [i + 1, j, n]], [t, [i, j + 1, n]], [k, [i, j, n + 1]]]) if (at.has(`${next}`)) join(d, [cell, side], [at.get(`${next}`), OPPOSITE[side]]);
	}
	return [...at.values()];
}

// Side `b`'s corners (vertex ids), each matched to one of side `a`'s, as two
// sides facing each other are: the match with the least between them.
function matched(level, a, b) {
	const A = sidePoints(level, ...a), vb = sideVerts(level, ...b), B = vb.map(v => level.vertices[v]);
	let best = null, least = Infinity;
	for (let turn = 0; turn < 4; turn++) for (const way of [1, -1]) {
		const order = [0, 1, 2, 3].map(i => (turn + way * i + 4) % 4), apart = order.reduce((sum, j, i) => sum + len(sub(A[i], B[j])) ** 2, 0);
		if (apart < least) { least = apart; best = order; }
	}
	return best.map(j => vb[j]);
}
const walls = (level, a, b) => { const at = portalsBySide(level); return a[0] !== b[0] && !at.has(a.join('/')) && !at.has(b.join('/')); };

// A new segment between walls `a` and `b` (of two segments), open to both. Returns its id, or null.
export function bridge(d, a, b) {
	const L = d.level;
	if (!walls(L, a, b)) return null;
	const id = grow(d, a, matched(L, a, b), true);
	d.set('portals', newId(L), { a: [id, a[1]], b });
	return id;
}

// Walls `a` and `b` (of two segments) made one opening: b's corners are
// moved to a's, with every segment that has them. Returns the portal's id,
// or null if they can't be (one is an opening already, or they share corners that would fold).
export function join(d, a, b) {
	const L = d.level;
	if (!walls(L, a, b)) return null;
	const va = sideVerts(L, ...a), to = new Map(matched(L, a, b).map((v, i) => [v, va[i]]).filter(([from, v]) => from !== v));
	if ([...to.keys()].some(v => va.includes(v))) return null;
	for (const [id, S] of Object.entries(L.segments)) if (S.v.some(v => to.has(v))) d.set('segments', id, { ...S, v: S.v.map(v => to.get(v) ?? v) });
	for (const v of to.keys()) d.del('vertices', v);
	d.set('portals', newId(L), { a, b });
	return L.last;
}

// Every two walls (of two segments) with their corners at the same places
// (to a twentieth of a unit) made one opening: segments extruded side by
// side are a room. Returns how many.
export function joinTouching(d) {
	const L = d.level, at = portalsBySide(L), by = new Map();
	for (const id of Object.keys(L.segments)) for (let k = 0; k < 6; k++) {
		if (at.has(`${id}/${k}`)) continue;
		const key = sidePoints(L, id, k).map(p => p.map(x => Math.round(x * 20)).join()).sort().join(';');
		by.set(key, [...by.get(key) ?? [], [Number(id), k]]);
	}
	let made = 0;
	for (const pair of by.values()) if (pair.length === 2 && join(d, ...pair) !== null) made++;
	return made;
}

// What's left pointing at segments that are gone: their scripted sides, and
// the fog's entrances. (A variable nothing references any more is harmless.)
function dropRefs(d, segs, portals) {
	const L = d.level;
	for (const at of Object.keys(L.sides)) if (segs.has(Number(at.split('/')[0]))) d.del('sides', at);
	const fog = L.settings.fog;
	if (fog?.regions?.some(r => r.entrances.some(e => segs.has(e[0])))) d.set('settings', 'fog', { ...fog, regions: fog.regions.map(r => ({ ...r, entrances: r.entrances.filter(e => !segs.has(e[0])) })).filter(r => r.entrances.length) });
}

// Segments (ids) taken out, with what's in them and the corners only they had; their neighbours get walls there.
export function deleteSegments(d, segs) {
	const L = d.level, gone = new Set(segs.map(Number)), portals = new Set();
	for (const [id, p] of Object.entries(L.portals)) {
		const ends = [p.a, p.b].filter(Boolean);
		if (!ends.some(e => gone.has(e[0]))) continue;
		for (const [s, k] of ends) if (!gone.has(s)) ensureWall(d, s, k);
		d.del('portals', id);
		portals.add(Number(id));
	}
	const corners = new Set([...gone].flatMap(s => L.segments[s].v));
	for (const s of gone) d.del('segments', s);
	for (const S of Object.values(L.segments)) for (const v of S.v) corners.delete(v);
	for (const v of corners) d.del('vertices', v);
	for (const [id, e] of Object.entries(L.entities)) if (gone.has(e.segment)) d.del('entities', id);
	dropRefs(d, gone, portals);
}

// Portal `id` closed up: a wall on each side.
export function disconnect(d, id) {
	const p = d.level.portals[id];
	for (const end of [p.a, p.b].filter(Boolean)) ensureWall(d, ...end);
	d.del('portals', id);
	dropRefs(d, new Set(), new Set([Number(id)]));
}

// Portal `id`'s barrier is `barrier` from now on (level.js; null: none, it's
// open). It's drawn with its sides' textures: a side with none gets a wall's.
export function setBarrier(d, id, barrier) {
	const { barrier: old, ...open } = d.level.portals[id];
	if (barrier) for (const end of [open.a, open.b]) ensureWall(d, ...end);
	d.set('portals', id, barrier ? { ...open, barrier } : open);
}

// Wall `a` is the mine's exit (or, `on` false, no longer).
export function setExit(d, a, on) {
	const L = d.level, id = portalsBySide(L).get(a.join('/'));
	if (on && id === undefined) d.set('portals', newId(L), { a, exit: true });
	else if (!on && L.portals[id]?.exit) d.del('portals', id);
}

// Sides ([segment, side]) given texture `m`: as their own (layer 0), or laid over it (layer 1; null takes that off).
export function paint(d, sides, m, layer = 0) {
	for (const [seg, k] of sides) {
		const S = d.level.segments[seg], side = S.sides[k] ?? wallFor(d.level, seg, k), layers = side.layers.slice();
		if (layer === 0) layers[0] = { ...layers[0], m };
		else if (m === null) layers.length = 1;
		else layers[1] = { m, uv: layers[1]?.uv ?? layers[0].uv };
		d.set('segments', seg, withSide(S, k, { ...side, layers }));
	}
}

// Sides' texture coordinates changed: `how` (one of UV, or what it makes)
// gives a side's four from those it has. `layer`: 0 the texture's, 1 the overlay's, null both.
export function mapUv(d, sides, how, layer = null) {
	for (const [seg, k] of sides) {
		const S = d.level.segments[seg], side = S.sides[k];
		if (!side) continue;
		const layers = side.layers.map((l, i) => layer === null || layer === i ? { ...l, uv: how(l.uv, d.level, seg, k).map(p => p.map(r4)) } : l);
		d.set('segments', seg, withSide(S, k, { ...side, layers }));
	}
}
export const UV = {
	fit: (uv, level, seg, k) => fitUv(level, seg, k), // a texture every TILE units
	whole: () => [[0, 0], [0, 1], [-1, 1], [-1, 0]], // one, whatever the side's size
	turn: uv => uv.map(([u, v]) => [v, -u]), // a quarter turn
	flip: uv => uv.map(([u, v]) => [-u, v]),
	scale: f => uv => uv.map(([u, v]) => [uv[0][0] + (u - uv[0][0]) * f, uv[0][1] + (v - uv[0][1]) * f]), // (from its first corner)
	shift: (du, dv) => uv => uv.map(([u, v]) => [u + du, v + dv]),
};

// Sides' own light (the level's, at each corner) is `light`, 0 to 1.
export function setLight(d, sides, light) {
	for (const [seg, k] of sides) {
		const S = d.level.segments[seg];
		if (S.sides[k]) d.set('segments', seg, withSide(S, k, { ...S.sides[k], light: [light, light, light, light] }));
	}
}

// Sides' glowing textures give `lamp` times their light (1: as the texture says).
export function setLamp(d, sides, lamp) {
	for (const [seg, k] of sides) {
		const S = d.level.segments[seg], { lamp: was, ...side } = S.sides[k] ?? {};
		if (S.sides[k]) d.set('segments', seg, withSide(S, k, lamp === 1 ? side : { ...side, lamp }));
	}
}

// A new entity (level.js): `what` ({ robot: { id: 3 } }, say) at `at`, in `segment`. Returns its id.
export function addEntity(d, what, at, segment, facing = {}) {
	d.set('entities', newId(d.level), { ...what, at: at.map(r4), ...facing, segment });
	return d.level.last;
}

// Whether an entity is a thing in the level as it's played, for actions to mark and remove (a start is a place, and lights are worked out as the level loads).
export const inPlay = e => !e.start && !e.light;

// What's wrong with a level, for its designer: `compiled` is compile.js's of it.
// [{ text, segment (its id) }]: the warnings the game gives, and segments
// folded over or inside out (at a corner, its three edges turn the other way round
// from what they do at another).
const NEAR = CUBE.map((_, i) => [0, 1, 4].map(k => ACROSS[k][i])); // each corner's three neighbours: across, up or down, along
const turn = (p, [a, b, c]) => dot(sub(a, p), cross(sub(b, p), sub(c, p)));
const SQUARE = NEAR.map((n, i) => Math.sign(turn(CUBE[i], n.map(j => CUBE[j]))));
export function check(level, compiled, campaign = null) {
	const out = compiled.warnings.map(text => ({ text }));
	for (const [id, S] of Object.entries(level.segments)) {
		const p = S.v.map(v => level.vertices[v]), vol = NEAR.map((n, i) => turn(p[i], n.map(j => p[j])) * SQUARE[i]), most = Math.max(...vol.map(Math.abs));
		if (vol.some(x => x < -0.02 * most)) out.push({ text: `segment ${id} is ${vol.some(x => x > 0.02 * most) ? 'folded over' : 'inside out'}`, segment: Number(id) });
	}
	if (!Object.values(level.entities).some(e => e.start)) out.push({ text: 'no start for the ship' });
	if (!compiled.segments.some(s => s.exit >= 0)) out.push({ text: 'no exit yet (a wall marked as the mine\'s exit)' });
	// The gameplay bindings, validated against the campaign and the level's
	// own variables (gameplay.js): unknown variables, types, endings...
	if (campaign) {
		const merged = [];
		const c = withRegionVariables(campaign, level.variables, merged);
		// (What an action names in the level itself.)
		const names = (list, where) => (Array.isArray(list) ? list.flat() : []).flatMap(a =>
			typeof a.object === 'number' && !level.entities[a.object] ? [`${where}: no entity ${a.object} in this level`]
				: typeof a.object === 'number' && !inPlay(level.entities[a.object]) ? [`${where}: entity ${a.object} is a place, not a thing in the level`]
				: a.do === 'create' && !level.segments[a.segment] ? [`${where}: no segment ${a.segment} to create it in`] : []);
		const handlers = (list, c, where) => [...checkHandlers(list, c, where), ...names(list, where)];
		const warn = (texts, segment) => { for (const text of texts) out.push(segment === undefined ? { text } : { text, segment }); };
		warn(merged); // (its timers' handlers too)
		for (const [id, v] of Object.entries(level.variables)) warn(names(v.expired, `timer ${id}`));
		for (const [at, s] of Object.entries(level.sides ?? {})) {
			const segment = Number(at.split('/')[0]);
			for (const slot of ['crossed', 'hit']) if (s[slot]) warn(handlers(s[slot], c, `side ${at} ${slot}`), segment);
			if (s.alt?.when) warn(checkConds(s.alt.when, c, 'shared', `side ${at} alt`), segment);
		}
		for (const p of Object.values(level.portals ?? {})) {
			const b = p.barrier;
			if (!b) continue;
			if (b.hold) warn(checkConds(b.hold, c, 'shared', 'portal hold'), p.a[0]);
			if (b.access) warn(checkConds(b.access, c, 'interaction', 'portal access'), p.a[0]);
			if (b.shownWhen) warn(checkConds(b.shownWhen, c, 'shared', 'portal shownWhen'), p.a[0]);
		}
		for (const [id, S] of Object.entries(level.segments)) {
			if (S.active && S.active !== true) warn(checkConds(S.active, c, 'shared', `matcen ${id}`), Number(id));
			if (S.hazard && !c.damageTypes.includes(S.hazard.type)) warn([`segment ${id}: damage type ${S.hazard.type} isn't declared`], Number(id));
			if (S.hazard?.when) warn(checkConds(S.hazard.when, c, 'shared', `segment ${id} hazard`), Number(id));
			if (S.transport && !S.transport.to) warn([`segment ${id}: a transport with nowhere to go`], Number(id));
		}
		for (const [id, e] of Object.entries(level.entities)) {
			if (e.object && !c.objects?.[e.object.id]) warn([`entity ${id}: no object type ${e.object.id} in the campaign`], e.segment);
			for (const [slot, hs] of Object.entries(e.on ?? {})) warn(handlers(hs, c, `entity ${id} ${slot}`), e.segment);
		}
		if (level.settings.onReactorDown) warn(handlers(level.settings.onReactorDown, c, 'onReactorDown'));
	}
	return out;
}
