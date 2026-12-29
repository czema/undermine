// Grows a mine out of parts, finishes it (doors, sealed ends, short cuts) and
// plans it: which doors are locked, where the keys, the start and the hostages go.
import { library, signature } from './parts.mjs';
import { Mine, plain, roleOf, quality, solid, clash, gd } from './fuse.mjs';
import { V } from './sheets.mjs';
import { objSeg, trig } from './rdl.mjs';
import { mulberry32 } from '../../public/src/levelutil.js';
const { sub, mul, dot, cross, len, norm, mean } = V;
const HIDDEN = { 0: 13, 2: 13, 13: 25, 94: 17, 120: 24, 127: 15, 135: 18, 121: 16, 153: 20, 98: 21, 42: 23, 43: 14 }; // wall texture -> the secret door that looks like it

const lib = library(mulberry32(1));
const idx = new Map();
for (const p of lib) if (!p.unit) p.ifs.forEach((f, i) => { if (f.kind === 'host') return; const s = signature(p.l, f.faces); if (!idx.has(s)) idx.set(s, []); idx.get(s).push([p, i]); });
const doorParts = lib.flatMap(p => p.ifs.filter(f => f.kind === 'door' && f.area > 300 && f.area < 520 && Math.abs(f.normal[1]) < 0.2).map(f => [p, f]))
	.filter(([p, f]) => { const w = p.l.W[p.l.segs[f.faces[0][0]].sides[f.faces[0][1]].wall]; return [3, 4, 7, 10, 12].includes(w.clip) && !(w.flags & 8) && w.trigger < 0; });

const starts = lib.filter(p => p.unit === 'start'), hosts = lib.filter(p => p.unit === 'host');
const shuffle = (a, rnd) => a.map(x => [rnd(), x]).sort((x, y) => x[0] - y[0]).map(x => x[1]);

function grow(seed, cfg) {
	const rnd = mulberry32(seed), pick = a => a[Math.floor(rnd() * a.length)], m = new Mine(rnd);
	m.used = new Set(cfg.used || []);
	const free = p => !p.segs.some(s => m.used.has(p.lv + ':' + s));
	const load = {}, count = p => { load[p.lv] = (load[p.lv] || 0) + p.segs.length; };
	// Joins the best part it can to an open interface.
	const step = (o, { big = false, max = 34, opt = {}, few = false } = {}) => {
		o.tries = 1;
		const lv = m.parts[o.part].part.lv, need = !m.parts.some(p => p.part.energy) && m.segs.length > cfg.size / 3;
		// (the same level only as a last resort, and never the cut's own other half)
		const near = new Set(); { const pt = m.parts[o.part]; if (!pt.near) { pt.near = new Set(pt.part.segs); for (let r = 0; r < 4; r++) for (const s of [...pt.near]) for (const c of pt.part.l.segs[s].children) if (c >= 0) pt.near.add(c); } pt.near.forEach(s => near.add(s)); }
		const c = (idx.get(o.sig ?? '1:0') || []).filter(([p, i]) => Math.abs(p.ifs[i].area / o.area - 1) < 0.6 && !p.reactor && !p.exit && p.segs.length < (big ? 22 : max) && !(few && p.energy)
			&& (p.lv !== lv || (o.kind === 'slice' && !p.ifs[i].faces.some(f => near.has(f[0])))) && (o.kind === 'slice' || p.ifs.some(f => f.kind === 'slice' && f.area > 1100)) && free(p));
		// Best first: few new cuts once the mine's big enough; otherwise big rooms.
		const sc = c.map(([p, i]) => { const sl = p.ifs.filter(f => f.kind === 'slice').length - (p.ifs[i].kind === 'slice' ? 1 : 0);
			return [rnd() * 2 + (big || few ? -sl * 3 - p.ifs.length * 0.3 : -Math.abs(sl - 1.3) - (o.kind === 'slice' ? 0 : 0.5 * (sl < 1))) + Math.min(1.5, p.vol / 4e5) + (need && p.energy ? 5 : 0) - (load[p.lv] || 0) / cfg.size * 6 - Math.abs(p.ifs[i].area / o.area - 1) - (p.lv === lv ? 9 : 0), p, i]; }).sort((a, b) => b[0] - a[0]);
		for (const [, p, i] of sc.slice(0, 150)) if (m.join(o, p, i, opt)) { count(p); return true; }
		return false;
	};
	const walls = R => shuffle([...m.segs.keys()].filter(s => R.has(m.segs[s].part)).flatMap(s => [0, 1, 2, 3, 4, 5].map(k => m.wallIf(s, k)).filter(Boolean)), rnd);

	// The reactor's room first, whole: halves till no cut's left open.
	const first = lib.filter(p => p.reactor && !p.exit && p.segs.length >= 6 && p.segs.length <= 40 && p.ifs.some(f => f.kind === 'slice' && f.area > 1100) && free(p));
	if (!first.length) return null;
	m.seed(pick(first)); count(m.parts[0].part);
	const R = m.reactorParts = new Set([0]);
	for (let i = 0; i < 8; i++) { const o = m.open.filter(o => o.kind === 'slice' && !o.tries).sort((a, b) => b.area - a.area)[0]; if (!o) break; if (step(o, { few: true, max: 26 })) R.add(m.parts.length - 1); }
	if (R.size < 2) return null;
	// It has two ways out: the exit's door, and the red door to the rest.
	const ends = () => shuffle(m.open.filter(o => (o.kind === 'corridor' || o.kind === 'door') && R.has(o.part)), rnd).concat(walls(R).slice(0, 30));
	const exits = shuffle(lib.filter(p => p.exit && p.ifs.length === 1 && p.ifs[0].kind === 'door' && free(p)), rnd);
	if (!ends().some(o => exits.some(e => m.join(o, e, 0, { maxErr: 9 })))) return null;
	const at = m.parts.length; let i = 0;
	for (const o of ends()) { if (i++ > 14) break; const P = m.ids(...o.faces[0]).map(q => m.verts[q]); if (Math.abs(norm(cross(sub(P[2], P[0]), sub(P[3], P[1])))[1]) > 0.35 || o.area < 250 || o.area > 700) continue; if (step(o, { opt: { want: true } })) break; }
	if (m.parts.length === at) return null;
	m.entrance = m.joints.at(-1);

	let guard = 0;
	while (guard++ < 160) {
		const big = m.segs.length >= cfg.size;
		const todo = m.open.filter(o => !o.tries && o.kind !== 'host' && !R.has(o.part) && (o.kind === 'slice' || !big));
		if (!todo.length) break;
		step(todo.find(o => o.kind === 'slice') && rnd() < 0.9 ? todo.filter(o => o.kind === 'slice').sort((a, b) => b.area - a.area)[0] : pick(todo), { big });
	}
	return m;
}

// ---- finishing
class Finish {
	constructor(m, cfg, rnd) { Object.assign(this, { m, cfg, rnd, notes: [] }); }
	wallsOf(s) { return [0, 1, 2, 3, 4, 5].filter(k => this.m.segs[s].children[k] === -1); }
	center(s) { return mean(this.m.pos(s)); }
	seal(s, k) {
		const m = this.m, x = m.segs[s].sides[k], F = m.ids(s, k), r = roleOf(F.map(i => m.verts[i]), this.center(s));
		// Texture and alignment from a wall next to it (one facing its way if there is one).
		const n0 = this.normal(s, k); let best = null;
		m.segs.forEach((t, si) => { if (t.dead) return; if (t.v.filter(i => F.includes(i)).length < 2) return;
			for (let q = 0; q < 6; q++) { if (t.children[q] !== -1 || (si === s && q === k) || m.isOpen(si, q) || !plain(t.sides[q].tmap)) continue; const G = m.ids(si, q), e = F.filter(i => G.includes(i)); if (e.length !== 2) continue;
				const sc = dot(this.normal(si, q), n0) + (t.sides[q].tmap2 ? -0.3 : 0); if (!best || sc > best.sc) best = { sc, si, q, e }; } });
		// (else the commonest of its kind round about)
		const cnt = new Map(); if (!(best?.sc > 0.5)) for (const t of new Set([s, ...m.segs[s].children.filter(c => c >= 0), ...m.segs[s].children.filter(c => c >= 0).flatMap(c => m.segs[c].children.filter(d => d >= 0))])) m.segs[t].sides.forEach((y, q) => { if (m.segs[t].children[q] === -1 && !(t === s && q === k) && plain(y.tmap) && roleOf(m.ids(t, q).map(i => m.verts[i]), this.center(t)) === r) cnt.set(y.tmap, (cnt.get(y.tmap) || 0) + 1); });
		x.tmap = best?.sc > 0.5 ? m.segs[best.si].sides[best.q].tmap : [...cnt].sort((a, b) => b[1] - a[1])[0]?.[0] ?? m.themes[m.segs[s].theme][r][0];
		x.tmap2 = 0; x.wall = null; m.segs[s].children[k] = -1;
		const lt = best ? m.segs[best.si].sides[best.q].uvl.reduce((a, u) => a + u[2], 0) / 4 : 12000;
		x.uvl = F.map((_, i) => [[0, 0], [0, 2048], [2048, 2048], [2048, 0]][i].concat(Math.round(lt)));
		if (best) m.flow([best.si, best.q], [s, k], ...best.e);
	}
	normal(s, k) { const m = this.m, P = m.ids(s, k).map(i => m.verts[i]); let n = norm(cross(sub(P[2], P[0]), sub(P[3], P[1]))); return dot(n, sub(this.center(s), mean(P))) < 0 ? mul(n, -1) : n; }
	// Closes the interfaces nothing was joined to; dead-end corridors go back to the room they left.
	close() {
		const m = this.m; this.sealed ??= []; this.sites ??= [];
		while (m.open.length) {
			const o = m.open.pop();
			let [s, k] = o.faces[0];
			if (o.kind === 'host') { this.seal(s, k); this.sites.push([s, k]); continue; } // (a hostage door's place)
			if (o.kind !== 'slice') {
				for (;;) {
					const g = m.segs[s], outs = [0, 1, 2, 3, 4, 5].filter(q => g.children[q] >= 0);
					const things = m.objs.filter(x => !x.gone && objSeg(x) === s);
					if (outs.length !== 1 || g.special || m.open.some(p => p.faces.some(f => f[0] === s)) || things.some(x => x.type !== 2) || g.sides.some(x => x.wall && x.wall.trig >= 0)) break;
					things.forEach(x => { x.gone = true; });
					const n = g.children[outs[0]], nk = m.segs[n].children.indexOf(s);
					g.dead = true; m.solids[s] = null; m.segs[n].children[nk] = -1; s = n; k = nk;
				}
				this.seal(s, k);
			} else { for (const [a, b] of o.faces) this.seal(a, b); this.sealed.push(o.area); }
		}
	}
	// Segment graph: neighbours over open sides; `pass(s, k)` may refuse.
	bfs(from, pass = () => true) {
		const d = new Int32Array(this.m.segs.length).fill(-1), q = [from].flat(); q.forEach(s => { d[s] = 0; });
		for (let i = 0; i < q.length; i++) this.m.segs[q[i]].children.forEach((c, k) => { if (c >= 0 && d[c] < 0 && pass(q[i], k)) { d[c] = d[q[i]] + 1; q.push(c); } });
		return d;
	}
	// May a doorway be made in this segment's walls? Not in the reactor's room, a power center, or a start, exit or hostage room.
	free(s) { const m = this.m, g = m.segs[s], p = m.parts[g.part]?.part; return !g.special && !m.reactorParts.has(g.part) && !p?.unit && !p?.exit; }
	solidWall(s, k) { const w = this.m.segs[s].sides[k].wall; return !!w && (w.raw[16] === 5 || w.raw[16] === 0); }
	doors() {
		const out = [];
		this.m.segs.forEach((g, s) => { if (!g.dead) g.children.forEach((c, k) => { if (c > s && g.sides[k].wall?.raw[16] === 2 && !(g.sides[k].wall.raw[17] & 8)) out.push([s, k, c, this.m.segs[c].children.indexOf(s)]); }); });
		return out;
	}
	putDoor(s, k, clip = null) {
		const m = this.m, c = m.segs[s].children[k], ck = m.segs[c].children.indexOf(s);
		const [p, f] = doorParts[Math.floor(this.rnd() * doorParts.length)], l = p.l, [ds, dk] = f.faces[0], w = l.segs[ds].sides[dk];
		const local = (F, pos, inside) => { const P = F.map(pos), o = mean(P); let n = norm(cross(sub(P[2], P[0]), sub(P[3], P[1]))); if (dot(n, sub(inside, o)) < 0) n = mul(n, -1); const up = norm(sub([0, 1, 0], mul(n, n[1]))), r = cross(up, n); return P.map(q => { const v = sub(q, o); return Math.atan2(dot(v, up), dot(v, r)); }); };
		const tpl = local(l.ids(ds, dk), i => l.verts[i], l.cen[ds]);
		for (const [a, b] of [[s, k], [c, ck]]) {
			const mine = local(m.ids(a, b), i => m.verts[i], this.center(a)), x = m.segs[a].sides[b];
			x.uvl = mine.map(g => { const j = tpl.map((t, i) => [Math.abs(Math.atan2(Math.sin(t - g), Math.cos(t - g))), i]).sort((u, v) => u[0] - v[0])[0][1]; return [...w.uvl[j]]; });
			const raw = Buffer.from(l.game.walls[w.wall]); raw[21] = 1; raw.writeInt8(-1, 19);
			x.tmap = w.tmap; x.tmap2 = w.tmap2; if (plain(x.tmap)) x.tmap = m.themes[m.segs[a].theme].wall[0];
			if (clip != null) { raw.writeInt8(clip, 20); x.tmap = gd.wall_anims[clip].textures[0]; x.tmap2 = 0; }
			const lt = this.wallsOf(a).map(q => m.segs[a].sides[q].uvl.reduce((t, u) => t + u[2], 0) / 4); const L = Math.round(lt.reduce((t, v) => t + v, 0) / (lt.length || 1)) || 12000;
			x.uvl.forEach(u => { u[2] = L; });
			x.wall = { raw, trig: -1 };
		}
	}
	// Doors in some of the corridors where parts of different levels meet.
	corridorDoors() {
		for (const j of this.m.joints) {
			if (!j.want) continue;
			const [s, k, a, b] = j.faces[0]; if (this.m.segs[s].dead || this.m.segs[a].dead) continue;
			this.putDoor(s, k);
		}
	}
	// Short cuts: two walls back to back, a long way apart by flying, get a doorway.
	shortcuts(zone, max, keys) {
		this.locked = [];
		const m = this.m, W = []; let made = 0;
		m.segs.forEach((g, s) => { if (g.dead || zone[s] < 0 || !this.free(s)) return; for (const k of this.wallsOf(s)) { const x = g.sides[k]; if (!plain(x.tmap) || x.tmap2 || x.wall) continue; const F = m.ids(s, k), P = F.map(i => m.verts[i]), L = P.map((p, i) => len(sub(p, P[(i + 1) % 4]))); if (Math.min(...L) < 12.5 || Math.max(...L) > 42) continue; const n = this.normal(s, k); if (Math.abs(n[1]) > 0.35) continue; W.push({ s, k, F, P, n, o: mean(P) }); } });
		const cand = [];
		for (let i = 0; i < W.length; i++) { const a = W[i]; let d = null; for (let j = i + 1; j < W.length; j++) { const b = W[j]; const g = sub(b.o, a.o), L = len(g); if (L < 5 || L > 48 || dot(a.n, b.n) > -0.5) continue; const u = norm(g); if (dot(u, a.n) > -0.7 || dot(u, b.n) < 0.7 || a.F.some(v => b.F.includes(v))) continue; d ??= this.bfs(a.s, (s, k) => !this.solidWall(s, k)); if (d[b.s] < 12) continue; cand.push({ a, b, gain: d[b.s], L }); } }
		cand.sort((x, y) => y.gain - x.gain);
		for (const { a, b, gain } of cand) {
			if (made >= max) break;
			if (m.segs[a.s].children[a.k] !== -1 || m.segs[b.s].children[b.k] !== -1) continue;
			const d = this.bfs(a.s, (s, k) => !this.solidWall(s, k)); if (d[b.s] < 12) continue;
			const wind = (F, dir) => { const P = F.map(i => m.verts[i]); return dot(cross(sub(P[1], P[0]), sub(P[3], P[0])), dir) < 0 ? F : [F[0], F[3], F[2], F[1]]; };
			const dir = sub(b.o, a.o), A = wind(a.F, dir), B0 = wind(b.F, dir); let best = null;
			for (let r = 0; r < 4; r++) { const B = [0, 1, 2, 3].map(i => B0[(i + r) % 4]), e = A.reduce((t, v, i) => t + len(sub(sub(m.verts[v], a.o), sub(m.verts[B[i]], b.o))), 0); if (!best || e < best.e) best = { e, B }; }
			const v = [...A, ...best.B], P = v.map(i => m.verts[i]), q = quality(P);
			if (q.jac < 0.4 || q.poke < -2) continue;
			const S = solid(P); if (m.solids.some(x => x && clash(x, S))) continue;
			const id = m.segs.length, th = m.segs[a.s].theme, seg = { v, children: [-1, -1, -1, -1, b.s, a.s], sides: [], special: 0, light: m.segs[a.s].light, theme: th, part: -1, matcen: null };
			m.segs.push(seg); m.solids.push(S);
			const old = m.segs[a.s].sides[a.k];
			for (let k = 0; k < 6; k++) seg.sides.push({ tmap: old.tmap, tmap2: 0, uvl: [[0, 0, 0], [0, 2048, 0], [2048, 2048, 0], [2048, 0, 0]].map(u => [u[0], u[1], old.uvl[0][2]]), wall: null });
			for (let k = 0; k < 4; k++) { const F = m.ids(id, k), e = F.filter(i => a.F.includes(i)); m.flow([a.s, a.k], [id, k], ...e); }
			m.segs[a.s].children[a.k] = id; m.segs[b.s].children[b.k] = id; zone[id] = zone[a.s];
			this.putDoor(a.s, a.k); made++;
			const hi = Math.max(zone[a.s], zone[b.s]); if (zone[a.s] !== zone[b.s]) { this.locked.push([[a.s, a.k, id, 5], keys[hi]]); zone[id] = zone[b.s]; } this.notes.push(`shortcut ${zone[a.s]}-${zone[b.s]} saves ${gain}`);
		}
		return made;
	}
}

// Locks: for each lock a door that alone parts the mine; its key behind the one before.
function plan(F, nLocks) {
	const m = F.m, reactor = objSeg(m.objs.find(o => !o.gone && o.type === 9)), live = m.segs.map((g, i) => i).filter(i => !m.segs[i].dead);
	const exitDoorSeg = m.segs.findIndex(g => !g.dead && g.sides.some(x => x.wall && x.wall.trig >= 0 && m.trigs[x.wall.trig].exit));
	const no = (doors) => (s, k) => !F.solidWall(s, k) && !(m.segs[s].sides[k].wall && (m.segs[s].sides[k].wall.raw[17] & 8)) && !doors.some(d => (d[0] === s && d[1] === k) || (d[2] === s && d[3] === k));
	const all = F.bfs(reactor, no([]));
	const doors = F.doors(); let best = null;
	const roomy = s => { const g = quality(m.pos(s)); return g.room; };
	const inExit = new Set(); m.parts.forEach(p => { if (p.part.exit) p.sm.forEach(x => inExit.add(x)); });
	const spots = live.filter(s => all[s] >= 0 && !inExit.has(s) && roomy(s) > 8);
	const size = d => live.reduce((n, s) => n + (d[s] >= 0), 0);
	const ent = m.entrance.faces[0], dR0 = doors.find(d => (d[0] === ent[0] && d[1] === ent[1]) || (d[2] === ent[0] && d[3] === ent[1])); if (!dR0) return null;
	for (const dR of [dR0]) {
		const sideR = F.bfs(reactor, no([dR])); const e = sideR[dR[0]] >= 0 ? [dR[2], dR[0]] : [dR[0], dR[2]];
		if (sideR[e[0]] >= 0 || sideR[e[1]] < 0) continue;
		const S0 = F.bfs(e[0], no([dR])); if (size(S0) < live.length * 0.5) continue;
		for (const dB of doors) { if (dB === dR || S0[dB[0]] < 0) continue;
			const X = F.bfs(dB[0], no([dR, dB])), Y = F.bfs(dB[2], no([dR, dB])); if (X[dB[2]] >= 0) continue;
			for (const [N, K, kd, nd] of [[X, Y, dB[2], dB[0]], [Y, X, dB[0], dB[2]]]) { // N: open to the last-but-one stage, K: behind lock B, holds red
				const nK = size(K), nN = size(N); if (nK < 14 || nN < live.length * 0.25) continue;
				const kk = spots.filter(s => K[s] >= 0 && F.free(s)); if (!kk.length) continue;
				const dk = F.bfs(kd, no([dR, dB])); const redAt = kk.reduce((a, s) => dk[s] > dk[a] ? s : a); if (dk[redAt] < 3) continue;
				const mid = nLocks === 2 ? [null] : doors.filter(d => d !== dR && d !== dB && N[d[0]] >= 0);
				for (const dG of mid) {
					let near = N, gold = null, entry = nd;
					if (dG) { const X2 = F.bfs(dG[0], no([dR, dB, dG])), Y2 = F.bfs(dG[2], no([dR, dB, dG])); if (X2[dG[2]] >= 0) continue;
						const o = size(X2) >= size(Y2) ? [X2, Y2, dG[2], dG[0]] : [Y2, X2, dG[0], dG[2]]; if (size(o[1]) < 12 || size(o[0]) < live.length * 0.2) continue;
						near = o[0]; entry = o[3]; const g2 = spots.filter(s => o[1][s] >= 0 && F.free(s)); if (!g2.length) continue; const dg = F.bfs(o[2], no([dR, dB, dG])); const at = g2.reduce((a, s) => dg[s] > dg[a] ? s : a); if (dg[at] < 3) continue; gold = { at, d: dg[at] }; }
					const ns = spots.filter(s => near[s] >= 0); if (ns.length < 8) continue;
					const de = F.bfs(entry, no([dR, dB, dG].filter(Boolean))); const blueAt = ns.reduce((a, s) => de[s] > de[a] ? s : a);
					const db = F.bfs(blueAt, no([dR, dB, dG].filter(Boolean)));
					const st = ns.filter(s => db[s] >= 5 && F.free(s)); if (!st.length) continue; const start = st.reduce((a, s) => db[s] + de[s] * 0.6 > db[a] + de[a] * 0.6 ? s : a);
					const sc = db[start] + db[entry] + dk[redAt] * 1.5 + (gold ? gold.d * 1.5 : 0) + sideR[e[1]] * 1 + Math.min(nK, 60) * 0.3 + Math.min(size(sideR), 60) * 0.3;
					if (!best || sc > best.sc) best = { sc, far: live.filter(s => near[s] >= 0 && db[s] >= 5 && F.free(s)).sort((a, b) => db[b] + de[b] * 0.6 - db[a] - de[a] * 0.6), dR, dB, dG, start, blueAt, redAt, goldAt: gold?.at, reactor, sizes: [size(near), dG ? nN - size(near) : 0, nK, size(sideR)], exitDoorSeg };
				}
			}
		}
	}
	return best;
}

export function assemble(seed, cfg) {
	const m = grow(seed, cfg); if (!m) return { fail: 'grow' };
	const rnd = mulberry32(seed * 7 + 3), F = new Finish(m, cfg, rnd);
	F.close(); F.corridorDoors();
	// A pocket shut off by walls nothing opens any more is opened up (a cell of a few segments stays: robots behind grates).
	for (let go = true; go;) { go = false; const d = F.bfs(objSeg(m.objs.find(o => !o.gone && o.type === 9)), (s, k) => !F.solidWall(s, k));
		m.segs.forEach((g, s) => { if (go || g.dead || d[s] < 0) return; g.children.forEach((c, k) => { if (go || c < 0 || d[c] >= 0) return; const in_ = F.bfs(c, (a, b) => !F.solidWall(a, b)), sz = in_.reduce((n, v) => n + (v >= 0), 0); if (sz < 4 && !m.objs.some(o => !o.gone && (o.type === 3 || o.type === 7) && in_[objSeg(o)] >= 0)) return; g.sides[k].wall = null; m.segs[c].sides[m.segs[c].children.indexOf(s)].wall = null; go = true; }); }); }
	// Locked doors stay locked only if something in the mine opens them.
	const opens = new Set(m.trigs.flatMap(t => trig(t.raw).links.map(([s, k]) => s * 6 + k)));
	const reactorOpens = [];
	m.parts.forEach(p => { const c = p.part.l.game.control; if (!c || !p.part.reactor) return; for (let i = 0; i < c.readInt16LE(0); i++) { const s = c.readInt16LE(2 + i * 2), k = c.readInt16LE(22 + i * 2); if (p.sm.has(s) && !m.segs[p.sm.get(s)].dead) { reactorOpens.push([p.sm.get(s), k]); opens.add(p.sm.get(s) * 6 + k); } } });
	const exitDoor = [];
	m.segs.forEach((g, s) => { if (!g.dead) g.sides.forEach((x, k) => { if (x.wall && x.wall.trig >= 0 && m.trigs[x.wall.trig].exit) { const c = g.children[k]; exitDoor.push([s, k], [c, m.segs[c].children.indexOf(s)]); } }); });
	if (exitDoor.length !== 2) return { fail: 'exit door ' + exitDoor.length };
	for (const [s, k] of exitDoor) m.segs[s].sides[k].wall.raw[17] |= 8;
	m.segs.forEach((g, s) => { if (!g.dead) g.sides.forEach((x, k) => { if (!x.wall || x.wall.raw[16] !== 2 || !(x.wall.raw[17] & 8) || exitDoor.some(e => e[0] === s && e[1] === k)) return; const c = g.children[k], ck = m.segs[c].children.indexOf(s); if (!opens.has(s * 6 + k) && !opens.has(c * 6 + ck)) x.wall.raw[17] &= ~8; }); });
	const P = plan(F, cfg.locks); if (!P) return { fail: 'plan' };
	// The start tunnel, as far from the keys as it'll go, and the hostage rooms.
	const put = (faces, parts, opt, max = 400) => { let n = 0; for (const [s, k] of faces) { const o = m.wallIf(s, k); if (!o || n++ > max) continue; for (const p of shuffle(parts, rnd)) if (m.join(o, p, 0, opt)) return m.parts.length - 1; } return -1; };
	const sides = s => [0, 1, 2, 3, 4, 5].map(k => [s, k]);
	const si = put(P.far.flatMap(sides), starts, { maxErr: 8 }); if (si < 0) return { fail: 'start' };
	{ const pt = m.parts[si]; m.objs.forEach(o => { if (o.part === si && o.type === 4 && o.id === 0) P.ship = o; }); P.start = objSeg(P.ship); P.closet = pt.sm.get(pt.part.segs.closet); }
	const ds = F.bfs(P.start), zs = shuffle([...m.segs.keys()].filter(s => !m.segs[s].dead && ds[s] > 9 && F.free(s)), rnd), hostAt = [];
	for (let i = 0; i < cfg.hosts; i++) { const ok = ([s]) => ds[s] > 9 && F.free(s) && !hostAt.some(h => len(sub(F.center(h), F.center(s))) < 150); const h = put([...shuffle(F.sites, rnd), ...zs.flatMap(sides)].filter(ok), hosts, { maxErr: 8 }); if (h < 0) return { fail: 'hostages' }; hostAt.push(m.joints.at(-1).faces[0][0]); }
	F.close();
	const slices = m.joints.filter(j => j.slice), live = m.segs.filter(g => !g.dead).length;
	const objs = m.objs.filter(o => !o.gone && !m.segs[objSeg(o)].dead);
	const robots = objs.filter(o => o.type === 2).length, energy = m.segs.some(g => !g.dead && g.special === 1), lv = new Set(m.parts.map(p => p.part.lv)).size;
	const looks = new Set(m.segs.filter(g => !g.dead).map(g => g.theme)).size, bigJ = slices.filter(j => j.area > 1100);
	const hostages = objs.filter(o => o.type === 3 && m.parts[o.part].part.unit === 'host').length;
	// (power centers with one way in are rare)
	let dead = 0; { const seen = new Set(); m.segs.forEach((g, s) => { if (g.dead || g.special !== 1 || seen.has(s)) return; const S = new Set([s]); let out = 0; for (const t of S) for (const c of m.segs[t].children) if (c >= 0) m.segs[c].special === 1 ? S.add(c) : out++; S.forEach(t => seen.add(t)); if (out < 2) dead++; }); }
	const rs = [...m.segs.keys()].filter(s => !m.segs[s].dead && m.reactorParts.has(m.segs[s].part)).length;
	const score = Math.min(5, hostages) * 6 - dead * 15 + Math.min(20, rs) * 2 + P.sc + slices.length * 5 + bigJ.length * 12 - F.sealed.reduce((a, b) => a + b / 500, 0) + (energy ? 30 : -200) + Math.min(lv, 12) * 4 + Math.min(10, F.doors().length) * 7 + Math.min(7, looks) * 8 - Math.abs(live - cfg.size) * 0.15 - Math.max(0, 30 - robots) * 2 - slices.reduce((a, j) => a + j.err, 0) * 0.5;
	return { m, F, P, exitDoor, reactorOpens, score, info: { live, rs, dead, hostages, robots, energy, lv, slices: slices.length, big: bigJ.length, sealed: F.sealed.length, looks, sizes: P.sizes, plan: Math.round(P.sc), doors: F.doors().length } };
}
export { HIDDEN };
