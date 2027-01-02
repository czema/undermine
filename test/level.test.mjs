// Run with: node test/level.test.mjs [FILE.level.json | FILE.rdl ...]  (without files: every assets/missions/descent/*.level.json; a .rdl: the level it makes)
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { parseRdl, rdlToLevel } from '../public/src/edit/rdl.js';
import { opened, stringify, VERSION } from '../public/src/level.js';
import { compileLevel } from '../public/src/compile.js';
import { bfs, powerupKind } from '../public/src/levelutil.js';
import { CollisionWorld } from '../public/src/collision.js';

let failures = 0;
function test(name, fn) {
	try { fn(); console.log('ok   ', name); }
	catch (e) { failures++; console.log('FAIL ', name, '\n     ', e.message); }
}

const url = f => new URL(f, import.meta.url);
const assets = new Map(); // (each looked for once: the same few are asked for all the time)
const asset = f => assets.get(f) ?? assets.set(f, fs.existsSync(url(`../public/assets/${f}`))).get(f);
const gd = JSON.parse(fs.readFileSync(url('../public/assets/gamedata.json'), 'utf8'));
const nameFor = id => {
	const v = gd.textures?.[id];
	const f = v?.frames?.[0] ?? v?.file;
	return f ? f.replace(/^.*\//, '').replace(/\.[^.]*$/, '').replace(/_0$/, '') : `#${id}`;
};

test('raycast hits a single triangle at the right distance', () => {
	const w = new CollisionWorld(10);
	w.addTriangle([-50, -50, 30], [50, -50, 30], [0, 50, 30]);
	w.build();
	const h = w.raycast(0, 0, 0, 0, 0, 1, 100);
	assert.ok(h && Math.abs(h.t - 30) < 1e-9 && h.nz === -1);
	assert.equal(w.raycast(0, 0, 0, 0, 0, 1, 20), null);
	assert.equal(w.raycast(0, 0, 0, 0, 0, -1, 100), null);
});

test('collision triangles can be switched off and back on', () => {
	const w = new CollisionWorld(10);
	const t = w.addTriangle([-50, -50, 30], [50, -50, 30], [0, 50, 30]);
	w.build();
	assert.equal(w.raycast(0, 0, 0, 0, 0, 1, 100).tri, t);
	w.setEnabled(t, false);
	assert.equal(w.raycast(0, 0, 0, 0, 0, 1, 100), null);
	assert.equal(w.resolveSphere({ x: 0, y: 0, z: 29 }, 2, null), 0);
	w.setEnabled(t, true);
	assert.equal(w.resolveSphere({ x: 0, y: 0, z: 29 }, 2, null), 1);
});

const ROCKS = new Set(['rock187', 'rock177', 'rock254', 'rock131']); // (rock.js ROCK)
const files = process.argv.length > 2 ? process.argv.slice(2) : fs.readdirSync(url('../public/assets/missions/descent/')).filter(f => f.endsWith('.level.json')).sort();
for (const file of files) {
	const path = process.argv.length > 2 ? file : url(`../public/assets/missions/descent/${file}`);
	const text = /\.rdl$/i.test(file) ? stringify(rdlToLevel(parseRdl(fs.readFileSync(path)), { nameFor, rocks: ROCKS }).level) : fs.readFileSync(path, 'utf8');
	const data = opened(JSON.parse(text)), entities = Object.values(data.entities);
	const level = compileLevel(data);
	const world = new CollisionWorld(10);
	for (const w of level.walls) {
		const c = w.corners;
		world.addTriangle(c[0], c[1], c[2]);
		world.addTriangle(c[0], c[2], c[3]);
	}
	world.build();
	const tag = `${file}:`;
	console.log(`\n${file}: ${level.segments.length} segments, ${level.walls.length} walls, ${level.spawns.length} spawns`);

	// Segments with no neighbours at all (stray leftovers in the file) are
	// harmless: nothing can reach them, and nothing is placed in them.
	const isolated = new Set(level.segments.filter(s => s.neighbors.every(n => n < 0)).map(s => s.id));
	if (isolated.size) console.log(`      note: isolated segment(s) ${[...isolated].join(', ')}`);

	test(`${tag} imports with no warnings (other than isolated segments)`, () =>
		assert.deepEqual(level.warnings.filter(w => !(isolated.size && w === `${isolated.size} segment(s) unreachable from the start`)), []));

	test(`${tag} is written as it's kept (an old version: brought up to date once)`, () => {
		const now = stringify(data);
		assert.equal(stringify(opened(JSON.parse(now))), now);
		if (JSON.parse(text).version === VERSION) assert.equal(now, text);
	});

	test(`${tag} every texture and overlay id is in gamedata.json`, () => {
		const bad = Object.values(data.segments).flatMap(s => s.sides.flatMap(x => x?.layers.map(l => l.m) ?? [])).filter(n => n.startsWith('#'));
		assert.deepEqual([...new Set(bad)], []);
	});

	// (The file it was made from, if it's still beside it.)
	const rdlFile = String(path).replace(/\.level\.json$/, '.rdl').replace(/^file:\/+/, '');
	if (fs.existsSync(rdlFile)) test(`${tag} its .rdl parses, the object table to the start of the walls table, and still makes this level`, () => {
		const rdl = parseRdl(fs.readFileSync(rdlFile));
		assert.ok(rdl.objects.length > 0 && rdl.start, 'no objects or no player start');
		assert.equal(rdl.objectsEnd, rdl.wallOffset, 'object records are mis-sized');
		const again = rdlToLevel(rdl, { nameFor, rocks: ROCKS }).level;
		assert.equal(stringify({ ...again, settings: data.settings }), stringify(data));
	});

	test(`${tag} has a reactor inside a segment`, () => {
		assert.ok(level.reactor, 'a reactor');
		assert.ok(level.reactor.segment >= 0 && level.segmentAt(...level.reactor.position) >= 0, 'inside a segment');
	});

	test(`${tag} an exit crossing leads by segments to the exit side`, () => {
		const exits = level.segments.filter(s => s.exit >= 0);
		assert.equal(exits.length, 1, 'one exit side');
		const side = [...level.sides].find(([, d]) => d.exit === 'normal')?.[0];
		assert.ok(side !== undefined, 'a side marked as the exit');
		const sg = Math.floor(side / 6), sd = side % 6;
		const from = level.segments[sg].neighbors[sd];
		assert.ok(from >= 0, 'the trigger side opens onto a segment');
		const dist = bfs(level.segments, from);
		assert.ok(dist[exits[0].id] >= 0, 'the exit is reachable from beyond the door');
	});

	test(`${tag} robots spawn where the level places them, inside a segment`, () => {
		const robots = entities.filter(e => e.robot);
		assert.ok(robots.length > 0, 'level has no robots');
		assert.equal(level.spawns.length, robots.length);
		const outside = level.spawns.filter(s => level.segmentAt(...s.position) < 0);
		assert.equal(outside.length, 0, `${outside.length} outside`);
	});

	test(`${tag} powerups are placed inside a segment, with known ids and sprites`, () => {
		assert.equal(level.powerups.length, entities.filter(e => e.powerup).length);
		const outside = level.powerups.filter(p => level.segmentAt(...p.position) < 0);
		assert.equal(outside.length, 0, `${outside.length} outside`);
		const bad = level.powerups.filter(p => {
			const pu = gd.powerups[p.id];
			return !powerupKind(p.id) || !(pu?.size > 0) || !gd.vclips[pu.vclip]?.frames.every(f => asset(f));
		}).map(p => p.id);
		assert.deepEqual([...new Set(bad)], []);
	});

	test(`${tag} doors pair up across their openings and have their animation frames`, () => {
		const bad = [];
		for (const d of level.doors) {
			if (d.sides.length !== 2) bad.push(`door ${d.id}: ${d.sides.length} side(s)`);
			if (d.type !== 'door' && d.type !== 'blastable') continue;
			const anim = gd.wall_anims[d.clip];
			if (!anim?.frames?.length) bad.push(`door ${d.id}: no wall_anims ${d.clip}`);
			else for (const f of anim.frames) if (!asset(f)) bad.push(`door ${d.id}: missing ${f}`);
		}
		assert.deepEqual(bad, []);
	});

	// Matcens: robots they make are in gamedata.json, and some handler sets
	// each one's variable. One that makes nothing is noted, for the editor.
	test(`${tag} matcens make known robots and are switched on by a trigger`, () => {
		const handlers = [...Object.values(data.sides).flatMap(s => [...s.crossed ?? [], ...s.hit ?? []]), ...entities.flatMap(e => Object.values(e.on ?? {}).flat())];
		const set = new Set(handlers.flat().filter(a => a.do === 'set').map(a => a.var));
		const bad = level.matcens.flatMap(m => [
			...m.robots.filter(id => !gd.robots[id]).map(id => `segment ${m.segment}: robot ${id} not in gamedata.json`),
			...(m.active?.every?.(c => set.has(c.var)) ? [] : [`segment ${m.segment}: no matcen trigger`]),
		]);
		assert.deepEqual(bad, []);
		const empty = level.matcens.filter(m => !m.robots.length).map(m => m.segment);
		if (empty.length) console.log(`      note: matcen(s) in segment ${empty.join(', ')} make no robots (fix in the editor)`);
	});

	// The game doesn't support segments that share space (both would be
	// drawn and both would block): listed here to be fixed in the editor.
	// Found by sampling each wall for points well inside another segment.
	const over = overlaps(level);
	if (over.length) console.log(`      note: overlapping segments ${over.join(' ')} (fix in the editor)`);

	test(`${tag} every segment is reachable from the start`, () => {
		const d = bfs(level.segments, level.start.segment);
		const bad = [...d].map((x, i) => [x, i]).filter(([x, i]) => x < 0 && !isolated.has(i)).map(([, i]) => i);
		assert.equal(bad.length, 0, `unreachable: ${bad.join(',')}`);
	});

	test(`${tag} neighbour links are symmetric`, () => {
		for (const s of level.segments)
			for (const n of s.neighbors)
				if (n >= 0) assert.ok(level.segments[n].neighbors.includes(s.id), `${s.id} -> ${n}`);
	});

	// Where segments overlap (see above), segmentAt may return either one;
	// it must at least return a segment that contains the point.
	const contains = (seg, [x, y, z]) => seg.planes.every(p => p[0] * x + p[1] * y + p[2] * z + p[3] >= -0.01);
	test(`${tag} segmentAt finds a segment containing each segment's centre`, () => {
		const wrong = level.segments.filter(s => {
			const found = level.segmentAt(...s.center);
			if (found === s.id) return false;
			if (found >= 0 && contains(level.segments[found], s.center)) { console.log(`      note: segments ${s.id} and ${found} overlap`); return false; }
			return true;
		}).map(s => `${s.id}->${level.segmentAt(...s.center)}`);
		assert.equal(wrong.length, 0, wrong.slice(0, 10).join(' '));
	});

	test(`${tag} start position is inside a segment and clear of walls`, () => {
		assert.ok(level.start.segment >= 0);
		const p = { x: level.start.position[0], y: level.start.position[1], z: level.start.position[2] };
		assert.equal(world.resolveSphere(p, 2.4, null), 0);
	});

	test(`${tag} wall normals face into their segment`, () => {
		for (const w of level.walls) {
			const c = w.corners, s = level.segments[w.segment].center;
			const u = [c[1][0] - c[0][0], c[1][1] - c[0][1], c[1][2] - c[0][2]];
			const v = [c[2][0] - c[0][0], c[2][1] - c[0][1], c[2][2] - c[0][2]];
			const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
			assert.ok(n[0] * (s[0] - c[0][0]) + n[1] * (s[1] - c[0][1]) + n[2] * (s[2] - c[0][2]) > 0, `segment ${w.segment} side ${w.dir}`);
		}
	});

	test(`${tag} flying hard into walls never escapes the level`, () => {
		let escapes = 0, a = 7;
		const rnd = () => (a = (a * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
		for (let i = 0; i < 1000; i++) {
			const s = level.segments[Math.floor(rnd() * level.segments.length)];
			const p = { x: s.center[0], y: s.center[1], z: s.center[2] };
			let vx = rnd() - 0.5, vy = rnd() - 0.5, vz = rnd() - 0.5;
			for (let f = 0; f < 120; f++) {
				const m = Math.hypot(vx, vy, vz) || 1; vx /= m; vy /= m; vz /= m;
				const n = [];
				world.moveSphere(p, vx * 4, vy * 4, vz * 4, 2.4, n);
				for (let k = 0; k < n.length; k += 3) {
					const dot = vx * n[k] + vy * n[k + 1] + vz * n[k + 2];
					if (dot < 0) { vx -= n[k] * dot * 1.5; vy -= n[k + 1] * dot * 1.5; vz -= n[k + 2] * dot * 1.5; }
				}
			}
			if (level.segmentAt(p.x, p.y, p.z) < 0) {
				let enclosed = true;
				for (const d of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]])
					if (!world.raycast(p.x, p.y, p.z, d[0], d[1], d[2], 1e4)) enclosed = false;
				if (!enclosed) escapes++;
			}
		}
		assert.equal(escapes, 0, `${escapes} escapes`);
	});
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);

// Pairs of segments sharing space, as 'a~b'.
function overlaps(level) {
	const segs = level.segments, out = new Set(), grid = new Map(), C = 20;
	const key = p => p.map(v => Math.floor(v / C)).join(',');
	for (const s of segs) {
		const lo = [0, 1, 2].map(k => Math.floor(Math.min(...s.corners.map(c => c[k])) / C));
		const hi = [0, 1, 2].map(k => Math.floor(Math.max(...s.corners.map(c => c[k])) / C));
		for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
			const k = `${x},${y},${z}`;
			if (!grid.has(k)) grid.set(k, []);
			grid.get(k).push(s.id);
		}
	}
	const inside = (s, p) => s.planes.every(q => q[0] * p[0] + q[1] * p[1] + q[2] * p[2] + q[3] >= 0.3);
	for (const w of level.walls) {
		const c = w.corners;
		for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
			const a = (i + 0.5) / 6, b = (j + 0.5) / 6;
			const p = [0, 1, 2].map(k => {
				const top = c[0][k] + (c[1][k] - c[0][k]) * a, bot = c[3][k] + (c[2][k] - c[3][k]) * a;
				return top + (bot - top) * b;
			});
			for (const id of grid.get(key(p)) || [])
				if (id !== w.segment && inside(segs[id], p)) out.add(Math.min(id, w.segment) + '~' + Math.max(id, w.segment));
		}
	}
	return [...out];
}
