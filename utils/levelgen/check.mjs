// Reads finished files back with the game's own code: can a ship fit through, and can the mine be finished in order?
import fs from 'node:fs';
import { parseRdl, rdlToLevel, KEYS } from '../../public/src/rdl.js';
import { importLevel } from '../../public/src/levelimport.js';
import { CollisionWorld } from '../../public/src/collision.js';
export function check(f, R = 4.74) {
	const L = importLevel(rdlToLevel(parseRdl(fs.readFileSync(f)), f)), w = new CollisionWorld(10), out = {};
	for (const x of L.walls) { const c = x.corners; w.addTriangle(c[0], c[1], c[2]); w.addTriangle(c[0], c[2], c[3]); }
	w.build();
	const mid = c => [0, 1, 2].map(k => c.reduce((a, p) => a + p[k], 0) / c.length), memo = new Map();
	const hit = p => w.resolveSphere({ x: p[0], y: p[1], z: p[2] }, R, null) > 0;
	const touch = (a, b) => { for (let t = 0; t <= 1.001; t += 0.125) if (hit(a.map((v, i) => v + (b[i] - v) * t))) return true; return false; };
	// The clearest spot in a segment: its centre, or one near it.
	const spot = s => { const g = L.segments[s]; if (!hit(g.center)) return g.center; for (const c of g.sideCorners) { const p = g.center.map((v, i) => v + (mid(c)[i] - v) * 0.5); if (!hit(p)) return p; } return g.center; };
	const spots = L.segments.map((_, i) => spot(i));
	const fit = (s, k) => { const key = s * 6 + k; if (!memo.has(key)) { const c = L.segments[s].sideCorners[k], o = mid(c); const via = [o, ...c.map(p => o.map((v, i) => v + (p[i] - v) * 0.35))]; memo.set(key, via.some(v => !touch(spots[s], v))); } return memo.get(key); };
	const solidWall = d => d.type === 'closed';
	const walk = (have, opened, fits) => { const seen = new Set([L.start.segment]), q = [L.start.segment], fired = new Set();
		while (q.length) { const s = q.shift(); L.segments[s].neighbors.forEach((n, k) => { if (n < 0) return; const t = L.sideTriggers.get(s * 6 + k); const di = L.doorAt.get(s * 6 + k);
			if (di !== undefined) { const d = L.doors[di]; if (solidWall(d)) return; const keys = d.sides.reduce((a, x) => a | x.keys, 0) & 14; if (d.sides.some(x => x.flags & 8) && !d.sides.some(x => opened.has(x.segment * 6 + x.dir))) return; if (KEYS.some(q => keys & q.bit && !have.has(q.name))) return; }
			if (fits && !(fit(s, k) && fit(n, L.segments[n].neighbors.indexOf(s)))) return;
			if (t !== undefined) fired.add(t); if (!seen.has(n)) { seen.add(n); q.push(n); } }); }
		return { seen, fired }; };
	for (const fits of [false, true]) {
		const have = new Set(), opened = new Set(), log = []; let dead = false, W;
		for (let i = 0; i < 12; i++) { W = walk(have, opened, fits); for (const t of W.fired) for (const [s, k] of L.triggers[t].links) opened.add(s * 6 + k);
			const key = L.powerups.find(p => p.id >= 4 && p.id <= 6 && W.seen.has(p.segment) && !have.has(KEYS.find(k => k.powerup === p.id).name)); if (key) { const n = KEYS.find(k => k.powerup === key.id).name; have.add(n); log.push(n + '(' + W.seen.size + ')'); continue; }
			if (!dead && W.seen.has(L.reactor.segment)) { dead = true; log.push('reactor(' + W.seen.size + ')'); for (const [s, k] of L.reactorLinks) opened.add(s * 6 + k); } }
		const ex = L.segments.findIndex(s => s.exit >= 0); if (W.seen.has(ex)) log.push('exit');
		out[fits ? 'flown' : 'graph'] = log.join(' > '); out[fits ? 'tight' : 'shut'] = L.segments.map(s => s.id).filter(s => !W.seen.has(s));
	}
	out.tight = out.tight.filter(s => !out.shut.includes(s)); out.warnings = L.warnings;
	return out;
}
