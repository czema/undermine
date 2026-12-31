// The editor's operations (public/src/edit/ops.js) on a level made here:
// each leaves a level that compiles clean, and undo puts it back.
//   node test/edit.test.mjs        (also checks every level file for folded segments)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compileLevel } from '../public/src/compile.js';
import { stringify, opened, portalsBySide } from '../public/src/level.js';
import { Draft, newLevel, extrude, tunnel, room, bridge, join, joinTouching, deleteSegments, disconnect, setBarrier, setExit, paint, mapUv, UV, setLight, moveVertices, turnVertices, stretchVertices, addEntity, check, sidePoints, outward } from '../public/src/edit/ops.js';

const clean = (level, what) => {
	const c = compileLevel(opened(JSON.parse(stringify(level)))); // (as it would be read back)
	assert.deepEqual(c.warnings, [], what);
	assert.deepEqual(check(level, c).filter(p => p.segment !== undefined), [], what);
	return c;
};
const count = t => Object.keys(t).length;

const level = newLevel('Test'), d = new Draft(level), first = Number(Object.keys(level.segments)[0]);
let c = clean(level, 'a new level');
assert.equal(c.segments.length, 1);
assert.equal(c.walls.length, 6);
assert.equal(c.start.segment, 0);
const kept = () => stringify({ ...level, last: 0 }); // (ids given are never given again: `last` isn't taken back)
const empty = kept();

// A tunnel: the back wall out three times, each from the last.
let at = [first, 4];
for (let i = 0; i < 3; i++) { at = [extrude(d, at, 20), 4]; assert.ok(d.commit('extrude')); }
c = clean(level, 'three extruded');
assert.equal(c.segments.length, 4);
assert.equal(c.walls.length, 4 * 4 + 2);
assert.equal(extrude(d, [first, 4], 20), null, 'an opening is not extruded');
assert.deepEqual(outward(level, first, 4).map(x => x + 0), [0, 0, 1]); // (+ 0: no -0)
assert.deepEqual(sidePoints(level, at[0], 4).map(p => p[2]), [70, 70, 70, 70]);
// Its walls' textures run on: the top's v goes on where the last one's ended.
const top = s => level.segments[s].sides[1].layers[0].uv;
const ends = Object.keys(level.segments).map(Number);
for (let i = 1; i < ends.length; i++) assert.deepEqual(new Set(top(ends[i]).map(p => p.join())).size, 4);
assert.equal(new Set(ends.flatMap(s => top(s).map(p => p.join()))).size, 10, 'four sides in a row share their corners\' coordinates');

// A side passage and a ring: left from the second, on twice, then round to the fourth's left.
const second = ends[1], fourth = ends[3];
const side = extrude(d, [second, 0], 20), up = extrude(d, [side, 4], 20), far = extrude(d, [up, 4], 20);
d.commit('passage');
c = clean(level, 'a passage');
assert.equal(c.segments.length, 7);
// (far's right wall faces the fourth's left wall, where they touch: joined, the two are one opening.)
const before = count(level.vertices);
assert.ok(join(d, [fourth, 0], [far, 2]) !== null);
d.commit('join');
c = clean(level, 'joined');
assert.equal(count(level.vertices), before - 4, 'its corners are the other\'s now');
assert.equal(c.segments[c.segmentIndex.get(far)].neighbors.filter(n => n >= 0).length, 2);
assert.equal(join(d, [fourth, 0], [far, 2]), null, 'an opening is not joined again');

// A bridge between two walls apart: a new segment, open to both.
const island = extrude(d, [first, 3], 20); // down from the first
const below = extrude(d, [island, 3], 20);
d.commit('down');
const out = extrude(d, [below, 4], 20), out2 = extrude(d, [out, 4], 20);
d.commit('along');
const ringed = bridge(d, [out2, 1], [ends[2], 3]); // up to the third's bottom
assert.ok(ringed !== null);
d.commit('bridge');
c = clean(level, 'bridged');
assert.equal(c.segments[c.segmentIndex.get(ringed)].neighbors.filter(n => n >= 0).length, 2);

// A door, an exit, paint, light and texture coordinates.
const portal = portalsBySide(level).get(`${first}/4`);
setBarrier(d, portal, { type: 'door', clip: 1, auto: true });
setExit(d, [at[0], 4], true);
paint(d, [[first, 0], [first, 1]], 'metl001');
paint(d, [[first, 0]], 'lite01', 1);
mapUv(d, [[first, 0]], UV.turn);
mapUv(d, [[first, 1]], UV.scale(2), 0);
setLight(d, [[first, 0]], 0.9);
const robot = addEntity(d, { robot: { id: 3 } }, [0, 0, 30], second, { up: [0, 1, 0], forward: [0, 0, -1] });
d.commit('details');
c = clean(level, 'details');
assert.equal(c.doors.length, 1);
assert.equal(c.doors[0].sides.length, 2);
assert.equal(c.segments[c.segmentIndex.get(at[0])].exit, 4);
assert.equal(c.spawns.length, 1);
assert.equal(c.spawns[0].key, robot);
const painted = c.walls.find(w => w.segment === 0 && w.dir === 0);
assert.equal(painted.texture, 'metl001');
assert.equal(painted.overlay, 'lite01');
assert.deepEqual(painted.light, [0.9, 0.9, 0.9, 0.9]);
paint(d, [[first, 0]], null, 1);
setBarrier(d, portal, null);
d.commit('undone by hand');
c = clean(level, 'door and overlay off');
assert.equal(c.doors.length, 0);

// Moving a wall's corners, and a move given up.
const corners = new Map(level.segments[at[0]].v.slice(4).map(v => [v, level.vertices[v]]));
moveVertices(d, corners, [0, 0, 5]);
moveVertices(d, corners, [0, 5, 10]); // (a drag: from where they were, each time)
assert.equal(level.vertices[[...corners.keys()][0]][2], corners.values().next().value[2] + 10);
d.cancel();
assert.equal(level.vertices[[...corners.keys()][0]][2], corners.values().next().value[2]);
assert.equal(d.commit('nothing'), false);

// The wall turned a quarter round about its middle: each corner where another was. Stretched: as much wider, no taller.
const end = [at[0], 4], was = sidePoints(level, ...end), mid = was.reduce((a, p) => a.map((x, i) => x + p[i] / 4), [0, 0, 0]);
turnVertices(d, corners, mid, outward(level, ...end), 90);
assert.deepEqual(new Set(sidePoints(level, ...end).map(p => p.join())), new Set(was.map(p => p.join())));
assert.notDeepEqual(sidePoints(level, ...end)[0], was[0]);
turnVertices(d, corners, mid, [1, 0, 0], 45); // (a drag: from where they were)
assert.deepEqual(sidePoints(level, ...end).map(p => Math.round(Math.hypot(p[1] - mid[1], p[2] - mid[2]) * 100)), [1000, 1000, 1000, 1000]);
d.cancel();
stretchVertices(d, corners, mid, [1, 0, 0], 2);
assert.deepEqual(sidePoints(level, ...end).map(p => [p[0] - mid[0], p[1]]), was.map(p => [(p[0] - mid[0]) * 2, p[1]]));
d.cancel();
assert.deepEqual(sidePoints(level, ...end), was);

// Taking segments out: their neighbours get walls, what's in them goes.
disconnect(d, portalsBySide(level).get(`${first}/3`));
d.commit('disconnect');
c = clean(level, 'disconnected');
deleteSegments(d, [second]);
d.commit('delete');
c = compileLevel(level);
assert.equal(level.entities[robot], undefined, 'the robot went with its segment');
assert.ok(!Object.values(level.portals).some(p => [p.a, p.b].some(e => e?.[0] === second)));
assert.equal(c.walls.filter(w => w.segment === 0).length, 6, 'the first is closed again');

// Walls that touch, corner on corner, joined all at once: four segments in a square are a room.
{
	const square = newLevel('Square'), q = new Draft(square), a = Number(Object.keys(square.segments)[0]);
	const b = extrude(q, [a, 0], 20), across = extrude(q, [extrude(q, [a, 4], 20), 0], 20);
	assert.equal(joinTouching(q), 1);
	q.commit('join touching');
	const made = clean(square, 'a square');
	assert.deepEqual([b, across].map(s => made.segments[made.segmentIndex.get(s)].neighbors.filter(n => n >= 0).length), [2, 2]);
	assert.equal(made.walls.length, 4 * 4);
	assert.equal(joinTouching(q), 0);
}

// A tunnel that turns a quarter round in six segments and narrows; a room of 3 x 2 x 2 cells on its end, all open to one another.
{
	const bent = newLevel('Bent'), q = new Draft(bent), a = Number(Object.keys(bent.segments)[0]);
	const tube = tunnel(q, [a, 4], 6, 20, { yaw: 15, scale: 0.9 });
	q.commit('tunnel');
	let made = clean(bent, 'a tunnel');
	assert.equal(made.segments.length, 7);
	const ahead = outward(bent, tube.at(-1), 4);
	assert.ok(Math.abs(ahead[2]) < 1e-3 && Math.abs(Math.abs(ahead[0]) - 1) < 1e-3, 'its end faces sideways');
	const across = p => Math.hypot(...p[0].map((x, i) => x - p[3][i]));
	assert.ok(Math.abs(across(sidePoints(bent, tube.at(-1), 4)) / across(sidePoints(bent, a, 4)) - 0.9 ** 6) < 1e-3);
	assert.deepEqual(tunnel(q, [a, 4], 3, 20), [], 'not from an opening');
	moveVertices(q, new Map([bent.segments[tube.at(-1)].v[4]].map(v => [v, bent.vertices[v]])), [0, 2, 1]); // (its end no longer square, or flat)
	const cells = room(q, [tube.at(-1), 4], 3, 2, 2, 12);
	q.commit('room');
	made = clean(bent, 'a room');
	assert.equal(cells.length, 12);
	assert.equal(made.segments.length, 19);
	const open = cells.reduce((n, s) => n + made.segments[made.segmentIndex.get(s)].neighbors.filter(x => x >= 0).length, 0);
	assert.equal(open, 2 * (2 * 2 * 2 + 3 * 1 * 2 + 3 * 2 * 1) + 1, 'every two cells side by side are open to each other, and one to the tunnel');
}

// All of it taken back, then made again.
const after = kept();
let steps = 0;
while (d.undo()) steps++;
assert.equal(kept(), empty, 'undone to the start');
while (d.redo()) steps--;
assert.equal(steps, 0);
assert.equal(kept(), after, 'and made again');

// No level there is has a segment the check calls folded (levels given, or every level file).
const files = process.argv.slice(2);
const dir = new URL('../public/assets/missions/', import.meta.url);
if (!files.length) for (const m of fs.readdirSync(dir)) if (fs.statSync(new URL(m, dir)).isDirectory()) for (const f of fs.readdirSync(new URL(`${m}/`, dir))) if (f.endsWith('.level.json')) files.push(new URL(`${m}/${f}`, dir));
let folded = 0;
for (const f of files) {
	const l = opened(JSON.parse(fs.readFileSync(f, 'utf8'))), problems = check(l, compileLevel(l)).filter(p => p.segment !== undefined);
	for (const p of problems) console.log(`${String(f).replace(/^.*missions\//, '')}: ${p.text}`);
	folded += problems.length;
}
console.log(`${files.length} level files checked: ${folded} folded segment(s)`);
console.log('all passed');
