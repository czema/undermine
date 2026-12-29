// Grows a level by fusing parts (parts.mjs) at their cuts: a new part is
// turned to fit, bent so its cut's corners land on the other's, and given
// the other's textures.
import fs from 'node:fs';
import { V } from './sheets.mjs';
import { signature } from './parts.mjs';
import { objSeg, objPos, objOrient, setObj, trig, setTrigLinks, SIDE_VERTS, PUBLIC } from './rdl.mjs';
const { sub, add, mul, dot, cross, len, norm, mean } = V;
const yawRot = (q, v) => { const c = Math.cos(q), s = Math.sin(q); return [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]]; };
const gd = JSON.parse(fs.readFileSync(new URL('assets/gamedata.json', PUBLIC), 'utf8'));
export const texName = id => { const v = gd.textures[id], f = v?.frames?.[0] ?? v?.file; return f ? f.replace(/^.*\//, '').replace(/\.[^.]*$/, '') : '#' + id; };
export const MARK = { 2: 252, 4: 251, 8: 253 }, MARKS = new Set([251, 252, 253]);
const plainT = new Map();
// A plain surface texture: no light, damage or animation of its own.
const SPECIAL = new Set([322, 335, 338, 339, 250]); // power center, reactor, robot maker and door textures
export const plain = id => { if (SPECIAL.has(id)) return false; if (!plainT.has(id)) { const t = gd.textures[id]; plainT.set(id, !!t && !t.lighting && !t.damage && !t.volatile && !(t.frames?.length > 1) && /^(rock|metl|ceil|misc)/.test(texName(id))); } return plainT.get(id); };

// ---- geometry of a segment (8 corners)
export function planes(P) {
	const c = mean(P), out = [];
	for (const sv of SIDE_VERTS) for (const tri of [[0, 1, 2], [0, 2, 3]]) {
		const [a, b, d] = tri.map(i => P[sv[i]]);
		let n = norm(cross(sub(b, a), sub(d, a)));
		if (dot(n, sub(c, a)) < 0) n = mul(n, -1);
		out.push([n[0], n[1], n[2], -dot(n, a)]);
	}
	return out;
}
const depth = (pl, p) => { let m = Infinity; for (const q of pl) { const d = q[0] * p[0] + q[1] * p[1] + q[2] * p[2] + q[3]; if (d < m) m = d; } return m; };
// The worst corner of a segment (1: square, 0: flat, below: inside out), and how far any corner pokes past a side.
export function quality(P) {
	let jac = Infinity;
	for (let i = 0; i < 8; i++) {
		const r = i < 4 ? 0 : 4, n = P[r + (i + 1) % 4], p = P[r + (i + 3) % 4], o = P[(i + 4) % 8];
		const v = -dot(norm(cross(norm(sub(n, P[i])), norm(sub(p, P[i])))), norm(sub(o, P[i]))) * (r ? -1 : 1) * len(cross(norm(sub(n, P[i])), norm(sub(p, P[i]))));
		if (v < jac) jac = v;
	}
	const pl = planes(P);
	return { jac, poke: Math.min(...P.map(p => depth(pl, p))), room: depth(pl, mean(P)) };
}
function solid(P) {
	const lo = [0, 1, 2].map(i => Math.min(...P.map(p => p[i]))), hi = [0, 1, 2].map(i => Math.max(...P.map(p => p[i])));
	const pts = [mean(P)];
	for (const sv of SIDE_VERTS) for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
		const a = (i + 0.5) / 5, b = (j + 0.5) / 5, c = sv.map(q => P[q]);
		pts.push([0, 1, 2].map(k => (c[0][k] * (1 - a) + c[1][k] * a) * (1 - b) + (c[3][k] * (1 - a) + c[2][k] * a) * b));
	}
	return { pl: planes(P), lo, hi, pts };
}
function clash(a, b) {
	for (let k = 0; k < 3; k++) if (a.hi[k] < b.lo[k] + 0.2 || b.hi[k] < a.lo[k] + 0.2) return false;
	return a.pts.some(p => depth(b.pl, p) > 0.25) || b.pts.some(p => depth(a.pl, p) > 0.25);
}

// ---- matching two patches
const loopOut = (ids, pos, inside) => { const P = ids.map(pos); return dot(cross(sub(P[1], P[0]), sub(P[2], P[0])), sub(mean(P), inside)) > 0 ? ids : [ids[0], ids[3], ids[2], ids[1]]; };
// All ways face pattern `A` (loops of corner ids, wound outward) fits `B` (from the other side): maps of A's ids to B's.
function fits(A, B) {
	const ek = (x, y) => x < y ? x + ',' + y : y + ',' + x;
	const edges = L => { const m = new Map(); L.forEach((F, i) => { for (let e = 0; e < 4; e++) { const k = ek(F[e], F[(e + 1) % 4]); if (!m.has(k)) m.set(k, []); m.get(k).push(i); } }); return m; };
	const eA = edges(A), eB = edges(B), R = B.map(F => [F[3], F[2], F[1], F[0]]), out = [];
	for (let b0 = 0; b0 < B.length; b0++) for (let r = 0; r < 4; r++) {
		const m = new Map(), fm = new Map(), rev = new Map(), q = [[0, b0, r]];
		let ok = true;
		while (q.length && ok) {
			const [a, b, s] = q.pop();
			if (fm.has(a)) { if (fm.get(a) !== b) ok = false; continue; }
			fm.set(a, b);
			for (let i = 0; i < 4; i++) { const x = A[a][i], y = R[b][(i + s) % 4]; if ((m.has(x) && m.get(x) !== y) || (rev.has(y) && rev.get(y) !== x)) { ok = false; break; } m.set(x, y); rev.set(y, x); }
			if (!ok) break;
			for (let e = 0; e < 4; e++) {
				const x = A[a][e], y = A[a][(e + 1) % 4], na = eA.get(ek(x, y)).find(f => f !== a), nb = eB.get(ek(m.get(x), m.get(y))).find(f => f !== b);
				if ((na === undefined) !== (nb === undefined)) { ok = false; break; }
				if (na === undefined || fm.has(na)) continue;
				const i = A[na].indexOf(x), j = R[nb].indexOf(m.get(x));
				q.push([na, nb, (j - i + 4) % 4]);
			}
		}
		if (ok && fm.size === A.length && new Set(fm.values()).size === B.length) out.push(m);
	}
	return out;
}

export class Mine {
	constructor(rnd) { Object.assign(this, { rnd, verts: [], segs: [], objs: [], open: [], solids: [], used: new Set(), parts: [], joints: [], themes: [], trigs: [], stats: {} }); }
	pos(s) { return this.segs[s].v.map(i => this.verts[i]); }
	ids(s, k) { return SIDE_VERTS[k].map(j => this.segs[s].v[j]); }

	// The first part, as it is.
	seed(part) {
		const P = new Map(); for (const s of part.segs) for (const i of part.l.segs[s].v) P.set(i, part.l.verts[i]);
		this.emit(part, P, 0, new Map(), this.newTheme(part));
	}
	newTheme(part) { this.themes.push(this.census(part)); return this.themes.length - 1; }
	// A part's plain textures by role (floor, ceiling, wall), commonest first.
	census(part) {
		const area = { floor: new Map(), ceil: new Map(), wall: new Map() };
		for (const s of part.segs) part.l.segs[s].sides.forEach((x, k) => {
			if (part.l.segs[s].children[k] !== -1 || !plain(x.tmap)) return;
			const P = part.l.ids(s, k).map(i => part.l.verts[i]), r = roleOf(P, part.l.cen[s]);
			area[r].set(x.tmap, (area[r].get(x.tmap) || 0) + len(cross(sub(P[2], P[0]), sub(P[3], P[1]))) / 2);
		});
		const all = new Map(); for (const m of Object.values(area)) for (const [t, a] of m) all.set(t, (all.get(t) || 0) + a);
		const rank = m => { const tot = [...m.values()].reduce((a, b) => a + b, 0); return [...m].sort((a, b) => b[1] - a[1]).filter(([, a], i) => !i || a > tot * 0.08).map(([t]) => t); };
		const out = { floor: rank(area.floor), ceil: rank(area.ceil), wall: rank(area.wall) };
		for (const r of ['floor', 'ceil', 'wall']) if (!out[r].length) out[r] = rank(all);
		return out;
	}

	// Tries to fuse `part` by its interface `bi` onto open interface `o`.
	join(o, part, bi, opt = {}) {
		const st = r => { this.stats[r] = (this.stats[r] || 0) + 1; return false; };
		if (part.segs.some(s => this.used.has(part.lv + ':' + s))) return false;
		const l = part.l, B = part.ifs[bi];
		const LA = o.faces.map(([s, k]) => loopOut(this.ids(s, k), i => this.verts[i], mean(this.pos(s))));
		const LB = B.faces.map(([s, k]) => loopOut(l.ids(s, k), i => l.verts[i], l.cen[s]));
		let best = null;
		const ra = Math.sqrt(o.area);
		for (const m of fits(LA, LB)) {
			const pr = [...m].map(([a, b]) => [this.verts[a], l.verts[b]]);
			const ca = mean(pr.map(p => p[0])), cb = mean(pr.map(p => p[1]));
			let S = 0, C = 0;
			for (const [a, b] of pr) { const x = sub(a, ca), y = sub(b, cb); C += x[0] * y[0] + x[2] * y[2]; S += x[0] * y[2] - x[2] * y[0]; }
			const q = Math.atan2(S, C);
			const t = sub(ca, yawRot(q, cb));
			const e = Math.max(...pr.map(([a, b]) => len(sub(a, add(yawRot(q, b), t)))));
			if (!best || e < best.e) best = { m, q, t, e };
		}
		if (!best) return st('pattern');
		if (best.e > Math.min(opt.maxErr ?? 26, 0.42 * ra)) return st('shape');
		// Place it, then bend it: the cut's corners go to the other's, the pull
		// fading out with distance through the part.
		const { m, q, t } = best, P = new Map(), adj = new Map();
		for (const s of part.segs) { const v = l.segs[s].v; for (const i of v) if (!P.has(i)) { P.set(i, add(yawRot(q, l.verts[i]), t)); adj.set(i, new Set()); }
			for (const [a, b] of [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]) { adj.get(v[a]).add(v[b]); adj.get(v[b]).add(v[a]); } }
		const pull = [...m].map(([a, b]) => ({ b, at: P.get(b), d: sub(this.verts[a], P.get(b)) }));
		const D = new Map(pull.map(p => [p.b, 0])), Q = new Set(D.keys()), R = Math.max(70, best.e * 6);
		while (Q.size) { let u = null; for (const x of Q) if (u === null || D.get(x) < D.get(u)) u = x; Q.delete(u);
			for (const w of adj.get(u)) { const d = D.get(u) + len(sub(P.get(u), P.get(w))); if (d < R && d < (D.get(w) ?? Infinity)) { D.set(w, d); Q.add(w); } } }
		const N = new Map(P), aOf = new Map([...m].map(([a, b]) => [b, a]));
		for (const [i, d] of D) {
			if (aOf.has(i)) { N.set(i, this.verts[aOf.get(i)]); continue; }
			let w = 0, mv = [0, 0, 0];
			for (const p of pull) { const g = 1 / (1 + len(sub(P.get(i), p.at)) ** 2); w += g; mv = add(mv, mul(p.d, g)); }
			const u = 1 - d / R; N.set(i, add(P.get(i), mul(mv, u * u * (3 - 2 * u) / w)));
		}
		const sol = [];
		for (const s of part.segs) {
			const v = l.segs[s].v, np = v.map(i => N.get(i));
			if (v.some(i => D.has(i))) {
				const a = quality(v.map(i => l.verts[i])), b = quality(np);
				if (b.jac < Math.min(0.2, a.jac * 0.7) || b.poke < Math.min(-1, a.poke * 1.3 - 0.3) || b.room < Math.min(4, a.room * 0.7)) return st('bent');
			}
			sol.push(solid(np));
		}
		for (const a of sol) for (const b of this.solids) if (b && clash(a, b)) return st('overlap');
		if (opt.dry) return best.e;
		this.emit(part, N, q, aOf, o.theme, { o, B, m, opt, err: best.e, move: (s, p) => { // an object's place: bent along with its segment
			const base = add(yawRot(q, p), t); let w = 0, mv = [0, 0, 0];
			for (const i of l.segs[s].v) { const g = 1 / (1 + len(sub(base, P.get(i))) ** 2); w += g; mv = add(mv, mul(sub(N.get(i), P.get(i)), g)); }
			return add(base, mul(mv, 1 / w)); } });
		return true;
	}

	emit(part, N, q, aOf, theme, j = null) {
		const l = part.l, vm = new Map(aOf), sm = new Map(), idx = this.parts.length;
		part.segs.forEach((s, i) => { sm.set(s, this.segs.length + i); this.used.add(part.lv + ':' + s); });
		const vid = i => { if (!vm.has(i)) { vm.set(i, this.verts.length); this.verts.push(N.get(i)); } return vm.get(i); };
		const door = j && (j.o.door || j.B.kind === 'door');
		// Where two corridors meet there's often to be a door (Finish puts it in), and the look changes there.
		if (j && !door && j.o.kind === 'corridor' && j.B.kind === 'corridor' && !part.exit) {
			const [s, k] = j.o.faces[0], P = this.ids(s, k).map(i => this.verts[i]), n = norm(cross(sub(P[2], P[0]), sub(P[3], P[1])));
			j.want = Math.abs(n[1]) < 0.35 && this.rnd() < 0.85;
		}
		if (j && !door && j.opt.want) j.want = true;
		if (door || j?.want) theme = this.newTheme(part);
		// This part's triggers: links kept inside the part.
		const tm = new Map();
		const trigger = t => {
			if (t < 0) return -1;
			if (!tm.has(t)) {
				const raw = Buffer.from(l.game.triggers[t]), T = trig(raw), links = T.links.filter(([s]) => sm.has(s)).map(([s, k]) => [sm.get(s), k]);
				const exit = part.exit && (T.flags & 8);
				if (!links.length && !exit) tm.set(t, -1);
				else { setTrigLinks(raw, links); this.trigs.push({ raw, exit: !!exit }); tm.set(t, this.trigs.length - 1); }
			}
			return tm.get(t);
		};
		const record = (w, far) => { const raw = Buffer.from(l.game.walls[w]); const t = trigger(raw.readInt8(19)); raw.writeInt8(-1, 19); if (raw[16] === 2) raw[21] = 1; return { raw, trig: t, far }; };
		const inter = new Map(); for (const f of part.ifs) for (const [s, k] of f.faces) inter.set(s * 6 + k, f);
		for (const s of part.segs) {
			const src = l.segs[s], seg = { v: src.v.map(vid), children: [], sides: [], special: src.special, light: src.light, lv: part.lv, part: idx, theme, matcen: src.special === 4 && src.matcen >= 0 ? Buffer.from(l.game.matcens[src.matcen]) : null };
			src.children.forEach((c, k) => {
				const x = src.sides[k], side = { tmap: x.tmap, tmap2: x.tmap2 || 0, uvl: x.uvl?.map(u => [...u]), wall: null };
				if (MARKS.has(side.tmap2 & 0x3fff)) side.tmap2 = 0;
				seg.children.push(c >= 0 ? (sm.has(c) && !inter.has(s * 6 + k) ? sm.get(c) : -1) : c);
				if (x.wall >= 0 && !inter.has(s * 6 + k)) side.wall = record(x.wall);
				seg.sides.push(side);
			});
			this.segs.push(seg); this.solids.push(solid(seg.v.map(i => this.verts[i])));
		}
		const inst = { part, sm, q, theme, inv: new Map([...vm].map(([a, b]) => [b, a])) };
		this.parts.push(inst);
		for (const f of part.ifs) {
			if (j && f === j.B) continue;
			const o = { kind: f.kind, faces: f.faces.map(([s, k]) => [sm.get(s), k]), area: f.area, sig: signature(l, f.faces), theme, part: idx, tries: 0 };
			if (f.kind === 'door') o.door = this.doorOf(l, f.faces[0], record);
			this.open.push(o);
		}
		for (const o of l.game.objects) {
			const s = objSeg(o);
			if (!sm.has(s)) continue;
			const n = { ...o, raw: Buffer.from(o.raw), part: idx };
			const or = objOrient(o);
			setObj(n, sm.get(s), j ? j.move(s, objPos(o)) : objPos(o), [0, 3, 6].flatMap(r => yawRot(q, or.slice(r, r + 3))));
			if (o.control === 1) { const h = o.raw.readInt16LE(o.aiAt + 12); n.raw.writeInt16LE(sm.has(h) ? sm.get(h) : -1, o.aiAt + 12); }
			this.objs.push(n);
		}
		if (j) this.weld(j, inst, door, record, l);
	}
	// A door's two records and faces, from its source: near (this part's side) and far.
	doorOf(l, [s, k], record) {
		const [n, nk] = l.back(s, k), near = l.segs[s].sides[k], far = l.segs[n].sides[nk];
		const face = (x, sg, kk) => ({ tmap: x.tmap, tmap2: x.tmap2 || 0, uvl: new Map(l.ids(sg, kk).map((id, i) => [id, [...x.uvl[i]]])) });
		return { near: record(near.wall), far: far.wall >= 0 ? record(far.wall) : record(near.wall), nf: face(near, s, k), ff: far.uvl ? face(far, n, nk) : face(near, s, k), ids: l.ids(s, k) };
	}
	weld(j, inst, door, record, l) {
		const { o, B, m } = j, sm = inst.sm;
		if (this.open.includes(o)) this.open.splice(this.open.indexOf(o), 1);
		const joint = { faces: [], door, want: !!j.want, area: o.area, err: j.err, slice: o.kind === 'slice', a: o.part, b: this.parts.length - 1 };
		for (const [s, k] of o.faces) {
			const ids = this.ids(s, k), want = new Set(ids);
			const f = B.faces.find(([bs, bk]) => this.ids(sm.get(bs), bk).every(i => want.has(i)));
			const bs = sm.get(f[0]), bk = f[1];
			this.segs[s].children[k] = bs; this.segs[bs].children[bk] = s;
			joint.faces.push([s, k, bs, bk]);
			if (door) {
				const was = this.segs[s].sides[k].tmap;
				// One of the two doors, its near side on its own part.
				const own = o.door && (B.kind !== 'door' || o.door.near.trig < 0) && !inst.part.exit && !inst.part.unit ? 'a' : B.kind === 'door' ? 'b' : 'a';
				const d = own === 'a' ? o.door : this.doorOf(l, B.faces[0], record);
				const [ns, nk, fs2, fk] = own === 'a' ? [s, k, bs, bk] : [bs, bk, s, k];
				// Source corner -> ours: through the part's own placing.
				const inv = own === 'a' ? this.parts[o.part].inv : inst.inv;
				const put = (sg, kk, face, rec) => {
					const x = this.segs[sg].sides[kk], my = this.ids(sg, kk);
					x.tmap = face.tmap; x.tmap2 = face.tmap2; x.uvl = my.map(id => [...face.uvl.get(inv.get(id))]); x.wall = rec;
				};
				put(ns, nk, d.nf, d.near); put(fs2, fk, d.ff, d.far);
				if (o.kind === 'wall' && plain(was) && plain(this.segs[s].sides[k].tmap)) this.segs[s].sides[k].tmap = was;
			}
		}
		this.joints.push(joint);
		if (!door && !j.want) this.blend(j, inst);
	}

	// Hides the seam: the new part takes the theme's textures (what meets at
	// the seam decides which become which), their alignment flows on from the
	// old part's walls, and the light meets halfway.
	blend({ o, B }, inst) {
		const edges = new Map();
		for (const [s, k] of o.faces) { const F = this.ids(s, k); for (let e = 0; e < 4; e++) { const q = [F[e], F[(e + 1) % 4]].sort((a, b) => a - b).join(); edges.set(q, edges.has(q) ? null : [F[e], F[(e + 1) % 4]]); } }
		const rim = [...edges.values()].filter(Boolean), mine = new Set(inst.sm.values());
		const wallAt = (x, y, isNew) => {
			for (let s = 0; s < this.segs.length; s++) { if (mine.has(s) !== isNew || this.segs[s].dead || !this.segs[s].v.includes(x) || !this.segs[s].v.includes(y)) continue;
				for (let k = 0; k < 6; k++) if (this.segs[s].children[k] === -1 && !this.isOpen(s, k)) { const F = this.ids(s, k); if (F.includes(x) && F.includes(y)) return [s, k]; } }
			return null;
		};
		const rl = (s, k) => roleOf(this.ids(s, k).map(i => this.verts[i]), mean(this.pos(s)));
		const pairs = rim.map(([x, y]) => ({ x, y, a: wallAt(x, y, false), b: wallAt(x, y, true) })).filter(p => p.a && p.b);
		// Votes: a texture of the new part, by role, for what it meets.
		const votes = new Map(), T = this.themes[o.theme], own = this.census(inst.part);
		for (const p of pairs) {
			const ta = this.segs[p.a[0]].sides[p.a[1]].tmap, tb = this.segs[p.b[0]].sides[p.b[1]].tmap;
			if (!plain(ta) || !plain(tb)) continue;
			const key = rl(...p.b) + tb, L = len(sub(this.verts[p.x], this.verts[p.y]));
			if (!votes.has(key)) votes.set(key, new Map());
			votes.get(key).set(ta, (votes.get(key).get(ta) || 0) + L);
		}
		const become = (r, t) => {
			const v = votes.get(r + t); if (v) return [...v].sort((a, b) => b[1] - a[1])[0][0];
			const i = own[r].indexOf(t); return T[r][Math.min(i < 0 ? 0 : i, T[r].length - 1)];
		};
		for (const s of mine) this.segs[s].sides.forEach((x, k) => { if (this.segs[s].children[k] === -1 && x.tmap != null && plain(x.tmap)) { x.was = x.tmap; x.tmap = become(rl(s, k), x.tmap); } });
		// Walls that still differ across the seam take the old side's texture themselves.
		for (const p of pairs) { const a = this.segs[p.a[0]].sides[p.a[1]], b = this.segs[p.b[0]].sides[p.b[1]]; if (plain(a.tmap) && plain(b.tmap)) b.tmap = a.tmap; }
		// Alignment, from wall to wall.
		const byEdge = new Map(), ek = (x, y) => x < y ? x + ',' + y : y + ',' + x;
		for (const s of mine) this.segs[s].sides.forEach((x, k) => { if (this.segs[s].children[k] !== -1 || this.isOpen(s, k) || !plain(x.tmap) || x.tmap2) return; const F = this.ids(s, k); for (let e = 0; e < 4; e++) { const q = ek(F[e], F[(e + 1) % 4]); if (!byEdge.has(q)) byEdge.set(q, []); byEdge.get(q).push([s, k]); } });
		const done = new Set(), queue = pairs.filter(p => plain(this.segs[p.a[0]].sides[p.a[1]].tmap)).map(p => [p.a, p.x, p.y]);
		for (let i = 0; i < queue.length; i++) {
			const [from, x, y] = queue[i];
			for (const to of byEdge.get(ek(x, y)) || []) {
				const id = to[0] * 6 + to[1]; if (done.has(id) || (from[0] === to[0] && from[1] === to[1])) continue;
				done.add(id); this.flow(from, to, x, y);
				const F = this.ids(...to); for (let e = 0; e < 4; e++) queue.push([to, F[e], F[(e + 1) % 4]]);
			}
		}
		// Light: each seam corner's the mean of the two sides'.
		for (const v of new Set(rim.flat())) {
			const at = [];
			for (const p of pairs) for (const w of [p.a, p.b]) { const i = this.ids(...w).indexOf(v); if (i >= 0) at.push([this.segs[w[0]].sides[w[1]].uvl[i], w === p.a]); }
			const av = f => { const q = at.filter(a => a[1] === f); return q.reduce((t, a) => t + a[0][2], 0) / (q.length || 1); };
			const L = Math.round((av(true) + av(false)) / 2); for (const a of at) a[0][2] = L;
		}
	}
	// A plain upright wall about a door's size, as a place to join something to.
	wallIf(s, k) {
		const g = this.segs[s], x = g.sides[k]; if (g.dead || g.special || g.part < 0 || g.children[k] !== -1 || x.wall || x.tmap2 || !plain(x.tmap) || this.isOpen(s, k)) return null;
		const P = this.ids(s, k).map(i => this.verts[i]), L = P.map((p, i) => len(sub(p, P[(i + 1) % 4]))); if (Math.min(...L) < 14 || Math.max(...L) > 28) return null;
		const c = cross(sub(P[2], P[0]), sub(P[3], P[1])); if (Math.abs(norm(c)[1]) > 0.3) return null;
		return { kind: 'wall', faces: [[s, k]], area: len(c) / 2, theme: g.theme, part: g.part, tries: 0 };
	}
	// Is side k of segment s an interface nothing's been joined to yet?
	isOpen(s, k) { return this.open.some(o => o.faces.some(f => f[0] === s && f[1] === k)); }
	// Lays wall `to`'s texture out as `from`'s, unfolded over the edge x-y they share.
	flow(from, to, x, y) {
		const A = this.segs[from[0]].sides[from[1]], B = this.segs[to[0]].sides[to[1]], FA = this.ids(...from), FB = this.ids(...to);
		const uvA = i => { const u = A.uvl[FA.indexOf(i)]; return [u[0], u[1]]; };
		const X = this.verts[x], e3 = sub(this.verts[y], X), L = len(e3), ux = uvA(x), d = [uvA(y)[0] - ux[0], uvA(y)[1] - ux[1]];
		let l2 = Math.hypot(...d), scale = l2 / L;
		const dir = l2 > 1 ? [d[0] / l2, d[1] / l2] : [1, 0];
		if (scale < 40 || scale > 260) scale = 102.4; // (a tile is 20 units)
		const mid = FA.filter(i => i !== x && i !== y).map(uvA).reduce((a, b) => [a[0] + b[0] / 2, a[1] + b[1] / 2], [0, 0]);
		const side = (dir[0] * (mid[1] - ux[1]) - dir[1] * (mid[0] - ux[0])) > 0 ? -1 : 1, e = norm(e3);
		const uv = FB.map(i => { const r = sub(this.verts[i], X), a = dot(r, e), p = len(sub(r, mul(e, a))); return [ux[0] + (dir[0] * a - dir[1] * side * p) * scale, ux[1] + (dir[1] * a + dir[0] * side * p) * scale]; });
		const off = [0, 1].map(k => Math.floor(Math.min(...uv.map(u => u[k])) / 2048) * 2048);
		B.uvl.forEach((u, i) => { u[0] = Math.max(-32768, Math.min(32767, Math.round(uv[i][0] - off[0]))); u[1] = Math.max(-32768, Math.min(32767, Math.round(uv[i][1] - off[1]))); });
	}
}
export function roleOf(P, inside) {
	let n = norm(cross(sub(P[2], P[0]), sub(P[3], P[1])));
	if (dot(n, sub(inside, mean(P))) < 0) n = mul(n, -1);
	return n[1] > 0.7 ? 'floor' : n[1] < -0.7 ? 'ceil' : 'wall';
}
export { yawRot, solid, clash, depth, gd };
