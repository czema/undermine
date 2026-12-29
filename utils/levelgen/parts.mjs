// The library of parts: pieces of levels 1-20 bounded by cuts, and whole
// units (start tunnels, hostage rooms, exits). A cut
// (interface) is a patch of open sides: a door, a corridor's cross-section,
// or a slice through a room.
import { readRdl, wall, objSeg, original, SIDE_VERTS } from './rdl.mjs';
import { sheets, V } from './sheets.mjs';
const { sub, add, mul, dot, cross, len, norm, mean } = V;

const levels = new Map();
export function level(lv) {
	if (levels.has(lv)) return levels.get(lv);
	const l = readRdl(original(lv));
	l.lv = lv;
	l.W = l.game.walls.map(wall);
	l.ids = (s, k) => SIDE_VERTS[k].map(j => l.segs[s].v[j]);
	l.back = (s, k) => { const n = l.segs[s].children[k]; return [n, l.segs[n].children.indexOf(s)]; };
	l.cen = l.segs.map(s => mean(s.v.map(i => l.verts[i])));
	l.key = (s, k) => { const [n, nk] = l.back(s, k); return Math.min(s * 6 + k, n * 6 + nk); };
	// Doors, and corridor cross-sections.
	l.doors = new Set(); l.corr = new Set();
	l.segs.forEach((s, si) => s.children.forEach((c, k) => { if (c >= 0 && s.sides[k].wall >= 0 && l.W[s.sides[k].wall].type === 2) l.doors.add(l.key(si, k)); }));
	// Hostage rooms: what's behind a blastable hostage door (wall type 1). Never cut, nor part of another part.
	l.host = new Set(); l.hostRooms = []; l.inHost = new Set();
	for (const o of l.game.objects) if (o.type === 3 && !l.inHost.has(objSeg(o))) {
		const S = new Set([objSeg(o)]), doors = [];
		for (const s of S) l.segs[s].children.forEach((c, k) => { if (c < 0) return; const w = l.segs[s].sides[k].wall; if (w >= 0 && [1, 2].includes(l.W[w].type)) doors.push([s, k, l.W[w].type]); else if (S.size < 40) S.add(c); });
		if (S.size <= 20) { S.forEach(s => l.inHost.add(s)); if (doors.length === 1 && doors[0][2] === 1) l.hostRooms.push({ S }); }
	}
	l.segs.forEach((s, si) => s.children.forEach((c, k) => { if (c >= 0 && s.sides[k].wall >= 0 && l.W[s.sides[k].wall].type === 1) l.host.add(l.key(si, k)); }));
	// No cut goes through a power center's side, or inside a hostage room.
	l.whole = (s, k) => { const c = l.segs[s].children[k]; return l.segs[s].special === 1 || l.segs[c].special === 1 || l.inHost.has(s) || l.inHost.has(c); };
	for (const sh of sheets(l)) if (sh.faces.length === 1 && sh.area < 700 && !l.whole(...sh.faces[0])) { const k = l.key(...sh.faces[0]); if (!l.doors.has(k)) l.corr.add(k); }
	levels.set(lv, l);
	return l;
}
export function faceInfo(l, faces) {
	let n = [0, 0, 0], area = 0; const vs = new Set();
	for (const [s, k] of faces) {
		const F = l.ids(s, k); F.forEach(i => vs.add(i));
		const P = F.map(i => l.verts[i]);
		let c = mul(cross(sub(P[2], P[0]), sub(P[3], P[1])), 0.5);
		if (dot(c, sub(l.cen[s], mean(P))) > 0) c = mul(c, -1);
		n = add(n, c); area += len(c);
	}
	return { normal: norm(n), area, flat: len(n) / area, verts: [...vs], center: mean([...vs].map(i => l.verts[i])) };
}
// Segments reached from `from` without crossing a cut side.
function flood(l, from, cut, max = 1e9) {
	const seen = new Set([from]), q = [from];
	for (let i = 0; i < q.length && q.length <= max; i++) l.segs[q[i]].children.forEach((c, k) => {
		if (c >= 0 && !seen.has(c) && !cut.has(l.key(q[i], k))) { seen.add(c); q.push(c); }
	});
	return seen;
}

// Slices through rooms: planes through open sides, the segments sorted by
// which side of the plane their centre is on.
function slices(l) {
	const out = new Map(), base = new Set([...l.doors, ...l.corr, ...l.host]);
	l.segs.forEach((seg, s) => seg.children.forEach((c, k) => {
		if (c < 0 || base.has(l.key(s, k)) || c < s) return;
		const P = l.ids(s, k).map(i => l.verts[i]), o = mean(P), n0 = norm(cross(sub(P[2], P[0]), sub(P[3], P[1])));
		for (const n of [n0, [1, 0, 0], [0, 0, 1], norm([1, 0, 1]), norm([1, 0, -1]), [0, 1, 0]]) {
			const a = dot(sub(l.cen[s], o), n), b = dot(sub(l.cen[c], o), n);
			if (a * b >= 0 || Math.abs(dot(n0, n)) < 0.6) continue;
			const sg = Math.sign(a), sideOf = t => Math.sign(dot(sub(l.cen[t], o), n)) === sg || t === s;
			// Grow the patch of faces over shared edges.
			const faces = [[s, k]], seen = new Set([l.key(s, k)]);
			let ok = true;
			for (let i = 0; i < faces.length && ok; i++) {
				const F = l.ids(...faces[i]);
				for (let e = 0; e < 4; e++) {
					const x = F[e], y = F[(e + 1) % 4];
					for (const t of l.byVert[x]) if (sideOf(t) && t !== c) for (let m = 0; m < 6; m++) {
						const u = l.segs[t].children[m];
						if (u < 0 || sideOf(u) || base.has(l.key(t, m)) || seen.has(l.key(t, m))) continue;
						const G = l.ids(t, m);
						if (G.includes(x) && G.includes(y)) { seen.add(l.key(t, m)); faces.push([t, m]); }
					}
				}
				if (faces.length > 9) ok = false;
			}
			if (!ok || faces.some(f => l.whole(...f))) continue;
			const id = [...seen].sort((x, y) => x - y).join();
			if (out.has(id)) continue;
			// It must be a disc, fairly flat, and part the two sides.
			const edges = new Map();
			for (const f of faces) { const F = l.ids(...f); for (let e = 0; e < 4; e++) { const q = [F[e], F[(e + 1) % 4]].sort((x, y) => x - y).join(); edges.set(q, (edges.get(q) || 0) + 1); } }
			if ([...edges.values()].some(v => v > 2)) continue;
			const info = faceInfo(l, faces);
			if (info.verts.length - edges.size + faces.length !== 1 || info.flat < 0.8) continue;
			const cut = new Set([...base, ...seen]);
			const A = flood(l, s, cut);
			if (A.has(c)) continue;
			const B = flood(l, c, cut);
			if (faces.some(f => !A.has(f[0]) || !B.has(l.segs[f[0]].children[f[1]]))) continue;
			if (A.size < 2 || B.size < 2) continue;
			out.set(id, { faces, keys: seen, ...info });
		}
	}));
	return [...out.values()].filter(c => c.area >= 700);
}

const flip = (l, faces) => faces.map(f => l.back(...f));

export function library(rnd) {
	const parts = [];
	for (let lv = 1; lv <= 20; lv++) {
		const l = level(lv);
		l.byVert = l.verts.map(() => []);
		l.segs.forEach((s, i) => s.v.forEach(v => l.byVert[v].push(i)));
		const cuts = slices(l); l.cuts = cuts;
		const base = new Set([...l.doors, ...l.corr, ...l.host]);
		// Grows a part from segment `s0`, not over the cuts in `own`: cells between doors and corridor sections, nearest first.
		const grow = (s0, own, target) => {
			const cutKeys = new Set(own.flatMap(c => [...c.keys]));
			const cut = new Set([...base, ...cutKeys]);
			const S = flood(l, s0, cut, 70);
			if (S.size > 60) return null;
			const q = [...S];
			for (let i = 0; i < q.length && S.size < target; i++) for (let k = 0; k < 6; k++) {
				const c = l.segs[q[i]].children[k];
				if (c < 0 || S.has(c) || cutKeys.has(l.key(q[i], k)) || l.doors.has(l.key(q[i], k)) || l.host.has(l.key(q[i], k))) continue;
				const cell = flood(l, c, cut, 40);
				if (S.size + cell.size > target + 14) continue;
				for (const t of cell) if (!S.has(t)) { S.add(t); q.push(t); }
			}
			return S;
		};
		const finish = (S, own) => {
			// Both sides of a cut in one part: no good. Others' faces inside are just open.
			const ifs = [], used = new Set();
			for (const c of own) {
				const inA = c.faces.filter(f => S.has(f[0])).length, F2 = flip(l, c.faces), inB = F2.filter(f => S.has(f[0])).length;
				if (inA && inB) return null;
				if (!inA && !inB) continue;
				const faces = inA ? c.faces : F2;
				if (Math.max(inA, inB) !== faces.length) return null;
				ifs.push({ kind: 'slice', faces, ...faceInfo(l, faces) }); c.keys.forEach(k => used.add(k));
			}
			for (const s of S) for (let k = 0; k < 6; k++) {
				const c = l.segs[s].children[k];
				if (c < 0 || S.has(c) || used.has(l.key(s, k))) continue;
				const kind = l.doors.has(l.key(s, k)) ? 'door' : l.host.has(l.key(s, k)) ? 'host' : 'corridor';
				ifs.push({ kind, faces: [[s, k]], ...faceInfo(l, [[s, k]]) });
			}
			const segs = [...S];
			const objs = l.game.objects.filter(o => S.has(objSeg(o)));
			let vol = 0; for (const s of segs) { const P = l.segs[s].v.map(i => l.verts[i]); const c = [0, 1, 2].map(i => Math.max(...P.map(p => p[i])) - Math.min(...P.map(p => p[i]))); vol += c[0] * c[1] * c[2]; }
			return { lv, l, segs, set: S, ifs, vol, robots: objs.filter(o => o.type === 2).length, reactor: objs.some(o => o.type === 9), hostages: objs.filter(o => o.type === 3).length,
				exit: segs.some(s => l.segs[s].children.includes(-2)), energy: segs.some(s => l.segs[s].special === 1), id: lv + ':' + segs.slice().sort((a, b) => a - b).join() };
		};
		const seen = new Set();
		const push = p => { if (p && !p.segs.some(s => l.inHost.has(s)) && !seen.has(p.id + p.ifs.length)) { seen.add(p.id + p.ifs.length); parts.push(p); } };
		for (const c of cuts) for (const F of [c.faces, flip(l, c.faces)]) for (const target of [6, 16, 30]) {
			const S = grow(F[0][0], [c], target);
			if (S) push(finish(S, [c]));
			// Middle pieces: a second slice as well.
			for (let t = 0; t < 4 && S; t++) {
				rnd(); // (not used, but without it every seed gives another level)
				const near = cuts.filter(d => d !== c && d.faces.every(f => S.has(f[0]) || S.has(l.back(...f)[0])) && ![...d.keys].some(k => c.keys.has(k)));
				if (!near.length) break;
				const e = near[Math.floor(rnd() * near.length)];
				const S2 = grow(F[0][0], [c, e], target);
				if (S2) push(finish(S2, [c, e]));
			}
		}
		// Whole door rooms that end the mine, for the exit.
		const ex = l.segs.findIndex(s => s.children.includes(-2));
		const E = ex < 0 ? new Set() : flood(l, ex, l.doors); if (E.size && E.size <= 40) push(finish(E, []));
		// Hostage rooms, by their door.
		for (const { S } of l.hostRooms) { const p = finish(S, []); if (p.ifs.length !== 1) continue; p.ifs[0].kind = 'door'; p.unit = 'host'; parts.push(p); }
		// The start: a tunnel with a locked round door at the ship's back, and the closet behind it.
		const me = l.game.objects.find(o => o.type === 4 && o.id === 0), s0 = objSeg(me), dk = [0, 1, 2, 3, 4, 5].find(k => { const w = l.segs[s0].sides[k].wall; return w >= 0 && l.W[w].type === 2 && l.W[w].clip === 4 && (l.W[w].flags & 8); });
		if (dk !== undefined) {
			const closet = l.segs[s0].children[dk], S = new Set([closet, ...flood(l, s0, base, 30)]); let best = null;
			for (let i = 0; i < 12 && S.size <= 14; i++) { const p = finish(new Set(S), []); p.ifs.sort((a, b) => (a.kind === 'corridor' ? 0 : a.kind === 'door' ? 1 : 2) - (b.kind === 'corridor' ? 0 : b.kind === 'door' ? 1 : 2)); if (p.ifs.length && S.size >= 4 && ['door', 'corridor'].includes(p.ifs[0].kind) && (!best || p.ifs.length < best.ifs.length)) { best = p; if (S.size >= 6 && p.ifs.length === 1) break; } const f = p.ifs.find(f => f.kind === 'corridor'); if (!f) break; for (const t of flood(l, l.segs[f.faces[0][0]].children[f.faces[0][1]], base, 40)) S.add(t); }
			if (best) { best.unit = 'start'; best.segs.closet = closet; parts.push(best); }
		}
	}
	return parts;
}

// How a patch's faces fit together, for matching: number of faces and the
// sorted counts of inner edges a face has.
export function signature(l, faces) {
	const e = new Map();
	faces.forEach((f, i) => { const F = l.ids(...f); for (let q = 0; q < 4; q++) { const k = [F[q], F[(q + 1) % 4]].sort((a, b) => a - b).join(); if (!e.has(k)) e.set(k, []); e.get(k).push(i); } });
	const deg = faces.map(() => 0);
	for (const v of e.values()) if (v.length === 2) v.forEach(i => deg[i]++);
	return faces.length + ':' + deg.sort().join('');
}
