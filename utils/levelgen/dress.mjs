// Builds the level a seed gives, dresses it (keys, secrets, ambushes, robots,
// powerups, textures) and writes the .rdl.
import fs from 'node:fs';
import { assemble, HIDDEN } from './grow.mjs';
import { plain, quality, solid, clash, depth, MARK, gd } from './fuse.mjs';
import { V } from './sheets.mjs';
import { level } from './parts.mjs';
import { readRdl, writeRdl, objSeg, objPos, objOrient, setObj, setTrigLinks, trig, original } from './rdl.mjs';
import { mulberry32 } from '../../public/src/levelutil.js';
const FIX = 65536;
const { sub, add, mul, dot, cross, len, norm, mean } = V;

export function make(seed, cfg, file) {
	const r = assemble(seed, cfg); if (r.fail) throw new Error(r.fail);
	const { m, F, P, exitDoor, reactorOpens } = r, rnd = mulberry32(seed + 99), log = [];
	const at = s => mean(m.pos(s)), same = (d, s, k) => (d[0] === s && d[1] === k) || (d[2] === s && d[3] === k);
	const locks = [P.dR, P.dB, P.dG].filter(Boolean);
	const shut = (s, k) => !F.solidWall(s, k) && !(m.segs[s].sides[k].wall && (m.segs[s].sides[k].wall.raw[17] & 8)) && !locks.some(d => same(d, s, k));
	const zone = new Int32Array(4000).fill(-1);
	[P.start, P.goldAt, P.redAt, P.reactor].forEach((s, z) => { if (s != null) F.bfs(s, shut).forEach((d, i) => { if (d >= 0) zone[i] = z; }); });
	m.parts.forEach(p => { if (p.part.exit) p.sm.forEach(x => { zone[x] = -1; }); });
	const cuts = F.shortcuts(zone, 5, P.dG ? { 1: 2, 2: 8, 3: 4 } : { 2: 2, 3: 4 }); log.push(`shortcuts ${cuts}`);

	const live = () => m.segs.map((g, i) => i).filter(i => !m.segs[i].dead);
	const room = s => quality(m.pos(s)).room;
	const things = s => m.objs.filter(o => !o.gone && objSeg(o) === s);
	const tplOf = (type, id) => { for (let lv = 1; lv <= 20; lv++) { const o = level(lv).game.objects.find(o => o.type === type && o.id === id); if (o) return o; } };
	const addObj = (type, id, s, pos = at(s)) => { const t = tplOf(type, id) ?? (type === 2 ? tplOf(2, 0) ?? level(1).game.objects.find(o => o.type === 2) : tplOf(7, 2)), o = { ...t, id, raw: Buffer.from(t.raw) }; o.raw[1] = id;
		if (type === 2) { const b = gd.robots[id]; o.raw.writeInt32LE(b.model, o.raw.length - 72); o.raw.writeInt32LE(Math.round(gd.models[b.model].radius * FIX), 56); o.raw.writeInt32LE(Math.round(b.strength * FIX), 60); }
		if (type === 7) { const b = gd.powerups[id]; o.raw.writeInt32LE(b.vclip, o.raw.length - 9); o.raw.writeInt32LE(Math.round(b.size * FIX), 56); } setObj(o, s, pos, null); if (o.aiAt >= 0) { o.raw[o.aiAt] = 0x81; o.raw.writeInt16LE(-1, o.aiAt + 12); } o.raw[76] = o.raw[77] = o.raw[78] = 0; m.objs.push(o); return o; };
	// No keys but ours.
	for (const o of m.objs) { if (o.type === 7 && o.id >= 4 && o.id <= 6) o.gone = true; if (o.raw[76] === 7 && o.raw[77] >= 4 && o.raw[77] <= 6) o.raw[77] = 2; if (o.type === 4) o.gone = true; if (o.type === 3 && m.parts[o.part]?.part.unit !== 'host') o.gone = true; }
	// Robots the original levels have by now; others become one of those about their size.
	const foes = new Set(); for (let lv = 1; lv <= cfg.foes; lv++) for (const o of level(lv).game.objects) if (o.type === 2 && !gd.robots[o.id].boss_flag && gd.models[gd.robots[o.id].model].radius < 9) foes.add(o.id);
	const size = id => gd.models[gd.robots[id].model].radius; let changed = 0;
	for (const o of m.objs.slice()) if (!o.gone && o.type === 2 && !m.segs[objSeg(o)].dead && !foes.has(o.id)) { o.gone = true; const c = [...foes].filter(id => size(id) <= size(o.id) + 0.5); if (c.length) { addObj(2, c[Math.floor(rnd() * c.length)], objSeg(o), objPos(o)); changed++; } }
	for (const g of m.segs) if (g.matcen) { let b = 0; for (const id of foes) b |= 1 << id; const old = g.matcen.readInt32LE(0); g.matcen.writeInt32LE((old & b) || (1 << [...foes][Math.floor(rnd() * foes.size)]), 0); }
	log.push(`robots changed ${changed}`);

	// Secret doors that came with their rooms: matched to the walls about them now, or made plain doors.
	let swapped = 0; const isSecret = c => gd.wall_anims[c]?.flags?.includes('hidden');
	for (const [s, k, c, ck] of F.doors()) {
		const clip = m.segs[s].sides[k].wall.raw.readInt8(20); if (!isSecret(clip)) continue;
		const about = (a, b) => { const Q = m.ids(a, b), n = F.normal(a, b), cnt = new Map(); m.segs.forEach((g, t) => { if (g.dead || g.v.filter(i => Q.includes(i)).length < 2) return; g.sides.forEach((x, q) => { if (g.children[q] !== -1 || !plain(x.tmap) || m.ids(t, q).filter(i => Q.includes(i)).length < 2) return; const f = dot(F.normal(t, q), n); if (f < -0.3) return; if (Math.abs(F.normal(t, q)[1]) > 0.7) return; cnt.set(x.tmap, (cnt.get(x.tmap) || 0) + 1 + 3 * Math.max(0, f)); }); }); return [...cnt].sort((x, y) => y[1] - x[1])[0]?.[0]; };
		const A = about(s, k), B = about(c, ck), want = HIDDEN[A] ?? HIDDEN[B]; swapped++;
		if (want === undefined) { const flags = [[s, k], [c, ck]].map(([a, b]) => m.segs[a].sides[b].wall), old = flags.map(w => [w.raw[17], w.trig]); F.putDoor(s, k); [[s, k], [c, ck]].forEach(([a, b], i) => { m.segs[a].sides[b].wall.raw[17] = old[i][0]; m.segs[a].sides[b].wall.trig = old[i][1]; }); continue; }
		for (const [a, b] of [[s, k], [c, ck]]) { const x = m.segs[a].sides[b]; x.wall.raw.writeInt8(want, 20); x.tmap = gd.wall_anims[want].textures[0]; x.tmap2 = 0; }
	}
	log.push(`secret doors matched ${swapped}`);

	// Locks and keys.
	const setLock = (d, key) => { for (const [s, k] of [[d[0], d[1]], [d[2], d[3]]]) m.segs[s].sides[k].wall.raw[21] = key; };
	setLock(P.dB, 2); if (P.dG) setLock(P.dG, 8); setLock(P.dR, 4);
	// (plan(): blue opens the way to gold (or red), gold to red, red to the reactor.)
	const order = P.dG ? [[P.dG, 2], [P.dB, 8], [P.dR, 4]] : [[P.dB, 2], [P.dR, 4]];
	order.push(...F.locked);
	order.forEach(([d, k]) => setLock(d, k));
	addObj(7, 4, P.blueAt); if (P.dG) addObj(7, 6, P.goldAt); addObj(7, 5, P.redAt);

	// A side room dug out of a wall: a segment behind it.
	const near = F.bfs(P.start);
	const dig = (ok, any = false, depthOf = 22) => {
		const c = [];
		for (const s of live()) { if (zone[s] < 0 || !F.free(s) || !ok(s)) continue; for (const k of F.wallsOf(s)) { const x = m.segs[s].sides[k]; if (!plain(x.tmap) || x.tmap2 || x.wall || (!any && !(x.tmap in HIDDEN))) continue;
			const Q = m.ids(s, k), W = Q.map(i => m.verts[i]), L = W.map((p, i) => len(sub(p, W[(i + 1) % 4]))); if (Math.min(...L) < 14 || Math.max(...L) > 30) continue; const n = F.normal(s, k); if (Math.abs(n[1]) > 0.3) continue;
			// Best hidden with the same texture beside it.
			let kin = 0; for (const t of live()) if (t !== s && m.segs[t].v.filter(i => Q.includes(i)).length >= 2) kin += m.segs[t].sides.filter((y, q) => m.segs[t].children[q] === -1 && y.tmap === x.tmap && dot(F.normal(t, q), n) > 0.8).length;
			// Blends in: at least half the upright walls touching it look the same.
			let like = 0, unlike = 0; for (const t of live()) if (m.segs[t].v.filter(i => Q.includes(i)).length >= 2) m.segs[t].sides.forEach((y, q) => { if (m.segs[t].children[q] !== -1 || (t === s && q === k) || m.ids(t, q).filter(i => Q.includes(i)).length !== 2 || Math.abs(F.normal(t, q)[1]) > 0.7) return; y.tmap === x.tmap ? like++ : unlike++; });
			const blends = like > 0 && like >= unlike; if (!any && !blends) continue;
			c.push([kin + like + rnd(), s, k, Q, W, n, blends]); } }
		c.sort((a, b) => b[0] - a[0]); 
		for (const [, s, k, Q, W, n, blends] of c) {
			const dir = mul(n, -1), wound = dot(cross(sub(W[1], W[0]), sub(W[3], W[0])), dir) < 0 ? Q : [Q[0], Q[3], Q[2], Q[1]];
			const o = mean(W), far = wound.map(i => add(add(o, mul(sub(m.verts[i], o), 1.0)), mul(dir, depthOf))), PP = [...wound.map(i => m.verts[i]), ...far];
			const q = quality(PP); if (q.jac < 0.6) continue;
			const S = solid(PP); if (m.solids.some(x => x && clash(x, S))) { log.clash = (log.clash || 0) + 1; continue; }
			const id = m.segs.length, v = [...wound, ...far.map(p => { m.verts.push(p); return m.verts.length - 1; })], old = m.segs[s].sides[k];
			const seg = { v, children: [-1, -1, -1, -1, -1, s], sides: [], special: 0, light: m.segs[s].light, theme: m.segs[s].theme, part: -1, matcen: null };
			m.segs.push(seg); m.solids.push(S);
			for (let j = 0; j < 6; j++) seg.sides.push({ tmap: old.tmap, tmap2: 0, uvl: [[0, 0], [0, 2048], [2048, 2048], [2048, 0]].map(u => [...u, Math.max(9000, old.uvl[0][2])]), wall: null });
			for (let j = 0; j < 4; j++) { const e = m.ids(id, j).filter(i => Q.includes(i)); m.flow([s, k], [id, j], ...e); }
			m.segs[s].children[k] = id; zone[id] = zone[s];
			const clip = blends ? HIDDEN[old.tmap] ?? null : null, seen = old.uvl.map(u => [...u]);
			F.putDoor(s, k, clip);
			m.segs[s].sides[k].uvl.forEach((u, i) => { u[2] = seen[i][2]; });
			return { id, s, k };
		}
		return null;
	};
	// Hidden rooms, each with something worth finding.
	const loot = cfg.loot.slice(), used = new Set(), apart = s => ![...used].some(u => len(sub(at(u), at(s))) < 110);
	let hid = 0;
	for (const [t, id] of loot) { const d = dig(s => near[s] > 4 && apart(s) && ![P.blueAt, P.redAt, P.goldAt].includes(s)); if (!d) break; used.add(d.s); hid++; addObj(t, id, d.id); }
	log.push(`hidden rooms ${hid}`);

	// Ambush: closets round the way to a key burst open on the way in.
	const trapWall = (s, k, flags, links) => { const raw = Buffer.alloc(24); raw.writeInt32LE(-1, 12); raw[16] = 4; raw.writeInt8(-1, 20); raw[21] = 1; const t = Buffer.alloc(54); t.writeInt16LE(flags, 1); setTrigLinks(t, links); m.trigs.push({ raw: t }); const x = m.segs[s].sides[k]; if (x.wall) return false; x.tmap ??= 0; x.tmap2 ??= 0; x.uvl ??= [0, 1, 2, 3].map(() => [0, 0, 0]); x.wall = { raw, trig: m.trigs.length - 1 }; return true; };
	const into = s => { // the open side leading into s from the start
		const d = F.bfs(P.start); let b = null; m.segs[s].children.forEach((c, k) => { if (c >= 0 && d[c] < d[s] && !m.segs[c].sides[m.segs[c].children.indexOf(s)].wall) b = [c, m.segs[c].children.indexOf(s)]; }); return b; };
	const guards = cfg.guards; let traps = 0;
	for (const key of [P.redAt, P.goldAt, P.blueAt].filter(s => s != null).slice(0, cfg.traps)) {
		const e = into(key); if (!e) continue; const dk = F.bfs(key, shut), links = [];
		for (let i = 0; i < 3; i++) { const by = s => dk[s] >= 0 && dk[s] <= 8 && s !== key && m.segs[s].part >= 0, d = dig(by) ?? dig(by, true); if (!d) break; links.push([d.s, d.k], [d.id, 5]); for (const [s, k] of [[d.s, d.k], [d.id, 5]]) m.segs[s].sides[k].wall.raw[17] |= 8; addObj(2, guards[i % guards.length], d.id); }
		if (links.length && trapWall(...e, 1 | 32, links)) traps++; else for (const [s, k] of links) m.segs[s].sides[k].wall.raw[17] &= ~8;
	}
	log.push(`ambushes ${traps}`);
	// Robot makers that lost their trigger get one on the way to them.
	const trigSegs = () => new Set(m.trigs.flatMap(t => (t.raw.readInt16LE(1) & 64) ? trig(t.raw).links.map(l => l[0]) : []));
	let makers = 0;
	for (const s of live()) if (m.segs[s].special === 4) {
		if (!m.segs[s].matcen) { m.segs[s].special = 0; continue; }
		if (!trigSegs().has(s)) { const e = into(s); if (!e || !trapWall(...e, 64, [[s, 0]])) { m.segs[s].special = 0; m.segs[s].matcen = null; continue; } }
		makers++;
	}
	log.push(`robot makers ${makers}`);

	// Robots: none by the start, and enough elsewhere.
	const ds = F.bfs(P.start); let robots = m.objs.filter(o => !o.gone && o.type === 2 && !m.segs[objSeg(o)].dead);
	for (const o of robots) if (ds[objSeg(o)] >= 0 && ds[objSeg(o)] < 7) o.gone = true;
	robots = robots.filter(o => !o.gone);
	const plainSeg = s => m.segs[s].part >= 0 && !m.parts[m.segs[s].part].part.unit;
	const spots = live().filter(s => zone[s] >= 0 && plainSeg(s) && ds[s] > 9 && room(s) > 8.5 && !things(s).length).sort(() => rnd() - 0.5);
	const kinds = robots.map(o => o.id).filter(id => gd.models[gd.robots[id].model].radius < 7 && !gd.robots[id].boss_flag && ![10, 17, 23].includes(id));
	const placed = robots.map(o => objPos(o));
	for (const s of spots) { if (robots.length >= cfg.robots) break; if (placed.some(p => len(sub(p, at(s))) < 45)) continue; robots.push(addObj(2, kinds[Math.floor(rnd() * kinds.length)], s)); placed.push(at(s)); }
	// Shields and energy along the way.
	const count = id => m.objs.filter(o => !o.gone && o.type === 7 && o.id === id && !m.segs[objSeg(o)].dead).length;
	const spare = live().filter(s => zone[s] >= 0 && plainSeg(s) && !m.segs[s].special && ds[s] > 2 && room(s) > 7 && !things(s).length).sort(() => rnd() - 0.5);
	for (const [id, n] of cfg.supplies) while (count(id) < n && spare.length) addObj(7, id, spare.pop());
	// One powerup to a segment: the others move on to the nearest free one, not through a door.
	const holds = new Map(); let moved = 0, dropped = 0;
	for (const o of m.objs.filter(o => !o.gone && o.type === 7 && !m.segs[objSeg(o)].dead).sort((a, b) => (b.id >= 4 && b.id <= 6) - (a.id >= 4 && a.id <= 6))) {
		const s = objSeg(o); if (!holds.has(s)) { holds.set(s, o); continue; }
		const d = F.bfs(s, (a, k) => !m.segs[a].sides[k].wall), to = live().filter(t => d[t] > 0 && !holds.has(t) && !m.segs[t].special && t !== P.start && room(t) > 5).sort((a, b) => d[a] - d[b])[0];
		if (to === undefined) { o.gone = true; dropped++; continue; }
		setObj(o, to, at(to)); holds.set(to, o); moved++;
	}
	log.push(`powerups moved ${moved} dropped ${dropped}`);

	// The first start is the tunnel's own; seven more near it, each facing its longest level view.
	const view = s => { let f = [0, 0, 1], far = -1; for (let a = 0; a < 24; a++) { const d = [Math.sin(a * Math.PI / 12), 0, Math.cos(a * Math.PI / 12)]; let c = s, r = 4; for (; r < 260; r += 4) { const p = add(at(s), mul(d, r)); if (depth(m.solids[c].pl, p) > -0.1) continue; const n = m.segs[c].children.find(q => q >= 0 && depth(m.solids[q].pl, p) > -0.1); if (n === undefined) break; c = n; } if (r > far) { far = r; f = d; } } return { far, f }; };
	const st = live().filter(s => ds[s] >= 0 && s !== P.start && ds[s] <= 14 && zone[s] === 0 && room(s) > 6.5 && !m.segs[s].special).map(s => ({ s, ...view(s) })).sort((a, b) => (a.far < 60) - (b.far < 60) || ds[a.s] - ds[b.s]).slice(0, 7);
	if (st.length < 7) throw new Error('starts ' + st.length);
	const pt = level(1).game.objects.find(o => o.type === 4);
	const ship = { ...P.ship, raw: Buffer.from(P.ship.raw) }; { const f = objOrient(ship).slice(6), h = norm([f[0], 0, f[2]]); setObj(ship, P.start, at(P.start), [...cross([0, 1, 0], h), 0, 1, 0, ...h]); }
	const players = [ship, ...st.map(({ s, f }, i) => { const o = { ...pt, raw: Buffer.from(pt.raw) }; o.raw[1] = i + 1; setObj(o, s, at(s), [...cross([0, 1, 0], f), 0, 1, 0, ...f]); return o; })];
	for (const o of m.objs) if (!o.gone && o.type === 2 && st.some(t => t.s === objSeg(o))) o.gone = true;

	// Textures that belong to a robot maker, a power center or a door go when there's none about.
	const by = (f, r) => { const S = new Set(live().filter(f)); for (let i = 0; i < r; i++) for (const s of [...S]) for (const c of m.segs[s].children) if (c >= 0) S.add(c); return S; };
	const own = [[[338, 339], by(s => m.segs[s].special === 4, 2)], [[322], by(s => m.segs[s].special === 1, 1)], [[250], by(s => m.segs[s].sides.some(x => x.wall && [1, 2].includes(x.wall.raw[16])), 0)]]; let strays = 0;
	for (const s of live()) for (const k of F.wallsOf(s)) for (const [ids, ok] of own) { const x = m.segs[s].sides[k]; if (ok.has(s)) continue; if (ids.includes(x.tmap2 & 0x3fff)) { x.tmap2 = 0; strays++; } if (ids.includes(x.tmap)) { F.seal(s, k); strays++; } }
	// A door's own wall is of the walls about it.
	const byVert = new Map(); for (const s of live()) for (const i of m.segs[s].v) { if (!byVert.has(i)) byVert.set(i, []); byVert.get(i).push(s); }
	for (const s of live()) m.segs[s].sides.forEach((x, k) => { if (!x.wall || ![1, 2].includes(x.wall.raw[16]) || !plain(x.tmap) || !x.tmap2) return; const Q = m.ids(s, k), n = F.normal(s, k), cnt = new Map();
		for (const t of new Set(Q.flatMap(i => byVert.get(i)))) for (const q of F.wallsOf(t)) { const y = m.segs[t].sides[q]; if (!plain(y.tmap) || Math.abs(F.normal(t, q)[1]) > 0.7 || dot(F.normal(t, q), n) < -0.3 || m.ids(t, q).filter(i => Q.includes(i)).length < 2) continue; cnt.set(y.tmap, (cnt.get(y.tmap) || 0) + 1 + 2 * Math.max(0, dot(F.normal(t, q), n))); }
		if (cnt.size && !cnt.has(x.tmap)) { x.tmap = [...cnt].sort((a, b) => b[1] - a[1])[0][0]; strays++; } });
	log.push(`stray textures ${strays}`);

	// Key colours beside the locked doors.
	for (const [d, key] of order) for (const [s, k] of [[d[0], d[1]], [d[2], d[3]]]) {
		const Q = m.ids(s, k), n = F.normal(s, k), o = mean(Q.map(i => m.verts[i])), byE = new Map();
		for (const t of live()) { if (m.segs[t].v.filter(i => Q.includes(i)).length < 2) continue; for (const q of F.wallsOf(t)) { const G = m.ids(t, q), e = Q.filter(i => G.includes(i)); if (e.length !== 2) continue; const c = mean(G.map(i => m.verts[i])); if (dot(sub(c, o), n) < 0.5) continue; const up = Math.abs(F.normal(t, q)[1]), id = e.sort().join(); if (!byE.has(id) || up < byE.get(id).up) byE.set(id, { up, t, q, e }); } }
		for (const { t, q, e } of [...byE.values()].sort((a, b) => a.up - b.up).slice(0, 2)) {
			// The strip is the texture's left edge: that edge goes against the door.
			const x = m.segs[t].sides[q], G = m.ids(t, q), at2 = G.map(i => m.verts[i]), on = G.map(i => e.includes(i)), j = [0, 1, 2, 3].find(i => on[i] && on[(i + 1) % 4]);
			const deep = len(sub(at2[(j + 2) % 4], at2[(j + 1) % 4])), wide = len(sub(at2[j], at2[(j + 1) % 4])), U = Math.round((deep <= 32 ? 1 : deep / 20) * 2048), W = Math.max(1, Math.round(wide / 20)) * 2048;
			x.uvl[j][0] = 0; x.uvl[j][1] = W; x.uvl[(j + 1) % 4][0] = 0; x.uvl[(j + 1) % 4][1] = 0; x.uvl[(j + 2) % 4][0] = U; x.uvl[(j + 2) % 4][1] = 0; x.uvl[(j + 3) % 4][0] = U; x.uvl[(j + 3) % 4][1] = W;
			x.tmap2 = MARK[key]; }
	}

	// ---- to the file's form
	const L = live(), sid = new Map(L.map((s, i) => [s, i])), vid = new Map(), verts = [], walls = [], matcens = [], trigUse = new Map(), triggers = [];
	const V2 = i => { if (!vid.has(i)) { vid.set(i, verts.length); verts.push(m.verts[i]); } return vid.get(i); };
	let station = 0;
	const segs = L.map((s, i) => { const g = m.segs[s], sp = g.special;
		let mc = -1; if (sp === 4) { mc = matcens.length; const b = Buffer.from(g.matcen); b.writeInt16LE(i, 12); b.writeInt16LE(station, 14); matcens.push(b); }
		return { v: g.v.map(V2), children: g.children.map(c => c >= 0 ? sid.get(c) : c), special: sp, hasSpecial: false, matcen: mc, value: sp ? station++ : 0, light: g.light,
			sides: g.sides.map((x, k) => { let w = -1; if (x.wall) { const b = x.wall.raw = Buffer.from(x.wall.raw); b.writeInt32LE(i, 0); b.writeInt32LE(k, 4); b.writeInt32LE(-1, 12); let t = -1; if (x.wall.trig >= 0) { if (!trigUse.has(x.wall.trig)) { const tb = Buffer.from(m.trigs[x.wall.trig].raw); const ln = trig(tb).links.filter(([a]) => sid.has(a)).map(([a, q]) => [sid.get(a), q]); setTrigLinks(tb, ln); trigUse.set(x.wall.trig, triggers.length); triggers.push(tb); } t = trigUse.get(x.wall.trig); } b.writeInt8(t, 19); w = walls.length; walls.push(b); }
				return { wall: w, tmap: x.tmap, tmap2: x.tmap2 || 0, uvl: x.uvl }; }) }; });
	if (walls.length > 254) throw new Error('walls ' + walls.length);
	const ctrl = Buffer.alloc(42), rl = [...exitDoor, ...reactorOpens].filter(([s]) => sid.has(s)).slice(0, 10); ctrl.writeInt16LE(rl.length, 0); rl.forEach(([s, k], i) => { ctrl.writeInt16LE(sid.get(s), 2 + i * 2); ctrl.writeInt16LE(k, 22 + i * 2); });
	const objs = [...players, ...m.objs.filter(o => !o.gone && sid.has(objSeg(o)))];
	for (const o of objs) { o.raw.writeInt16LE(sid.get(objSeg(o)), 6); if (o.aiAt >= 0) { const h = o.raw.readInt16LE(o.aiAt + 12); o.raw.writeInt16LE(sid.has(h) ? sid.get(h) : -1, o.aiAt + 12); } }
	writeRdl(file, { verts, segs, game: { name: cfg.name, objects: objs, walls, triggers, control: ctrl, matcens } }, readRdl(original(1)));
	const seams = m.joints.map(j => ({ kind: j.door ? 'door' : j.slice ? 'slice' : 'corridor', area: Math.round(j.area), err: j.err, from: [m.parts[j.a].part.lv, m.parts[j.b].part.lv], faces: j.faces.filter(f => sid.has(f[0]) && sid.has(f[2])).map(f => [sid.get(f[0]), f[1], sid.get(f[2]), f[3]]) })).filter(j => j.faces.length);
	fs.writeFileSync(file.replace(/\.rdl$/, '.json'), JSON.stringify({ seams, start: sid.get(P.start), views: st.map(t => [sid.get(t.s), t.far]), blue: sid.get(P.blueAt), gold: sid.get(P.goldAt), red: sid.get(P.redAt), reactor: sid.get(P.reactor), segs: segs.map((s, i) => ({ p: m.segs[L[i]].part < 0 ? -1 : m.parts[m.segs[L[i]].part].part.lv, v: s.v.map(q => verts[q]) })), used: [...m.used], locks: order.map(([d, k]) => [d.slice(0, 2).map((x, i) => i ? x : sid.get(x)), k]) }));
	return { seed, score: Math.round(r.score), segs: segs.length, walls: walls.length, robots: objs.filter(o => o.type === 2).length, hostages: objs.filter(o => o.type === 3).length, ...r.info, clash: log.clash, notes: [...log, ...F.notes] };
}
