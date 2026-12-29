// What the original levels do and a made one must too, checked on the finished file.
import { readRdl, wall, objSeg, objPos, objOrient, SIDE_VERTS } from './rdl.mjs'; import { V } from './sheets.mjs';
const { sub, dot, cross, norm, mean } = V;
export function rules(f) {
	const l = readRdl(f), W = l.game.walls.map(wall), O = l.game.objects, G = l.segs, bad = [];
	const w = (s, k) => G[s].sides[k].wall >= 0 ? W[G[s].sides[k].wall] : null, back = (s, k) => G[G[s].children[k]].children.indexOf(s), P = (s, k) => SIDE_VERTS[k].map(j => l.verts[G[s].v[j]]), cen = s => mean(G[s].v.map(i => l.verts[i]));
	const flood = (s0, stop) => { const S = new Set([s0]), out = []; for (const s of S) G[s].children.forEach((c, k) => { if (c < 0) return; if (stop(s, k)) out.push([s, k]); else S.add(c); }); return { S, out: out.filter(([s, k]) => !S.has(G[s].children[k])) }; };
	// 1 the start: a locked round door at the ship's back, a closet behind it
	const p = O.find(o => o.type === 4 && o.id === 0), s = objSeg(p), fw = objOrient(p).slice(6), bk = [0, 1, 2, 3, 4, 5].sort((a, b) => dot(norm(sub(mean(P(s, a)), cen(s))), fw) - dot(norm(sub(mean(P(s, b)), cen(s))), fw))[0], d = w(s, bk), c = G[s].children[bk];
	if (!(d?.type === 2 && d.clip === 4 && d.flags & 8 && (G[s].sides[bk].tmap2 & 0x3fff) === 399 && c >= 0 && G[c].children.filter(x => x >= 0).length === 1)) bad.push(`start ${s}: no round door behind`);
	// 2 one powerup to a segment
	const n = {}; for (const o of O) if (o.type === 7) n[objSeg(o)] = (n[objSeg(o)] || 0) + 1; for (const [a, b] of Object.entries(n)) if (b > 1) bad.push(`segment ${a}: ${b} powerups`);
	// 3 hostages in a room right behind a hostage door, on its floor; every such door has some
	const doorish = (s, k) => [1, 2].includes(w(s, k)?.type), withH = new Set(O.filter(o => o.type === 3).map(objSeg)); let rooms = new Set();
	for (const h of withH) { const r = flood(h, doorish); if (!(r.S.size <= 20 && r.out.length === 1 && w(...r.out[0]).type === 1)) bad.push(`hostages in ${h}: room of ${r.S.size}, doors ${r.out.map(x => w(...x).type)}`); rooms.add(Math.min(...r.S)); }
	const hs = []; for (const o of O.filter(o => o.type === 3)) { const s = objSeg(o), q = objPos(o); let h = 1e9; for (let k = 0; k < 6; k++) if (G[s].children[k] === -1) { const F = P(s, k); for (const T of [[0, 1, 2], [0, 2, 3]]) { const [a, b, e] = T.map(i => F[i]), m = norm(cross(sub(b, a), sub(e, a))); if (Math.abs(m[1]) < 0.6) continue; const y = a[1] - (m[0] * (q[0] - a[0]) + m[2] * (q[2] - a[2])) / m[1]; if (q[1] > y) h = Math.min(h, q[1] - y); } } hs.push(+h.toFixed(1)); if (h > 8) bad.push(`hostage in ${s}: ${h.toFixed(1)} off the floor`); }
	G.forEach((g, s) => g.children.forEach((c, k) => { if (c > s && w(s, k)?.type === 1) { const A = flood(s, doorish), B = flood(c, doorish); if (![A, B].some(r => r.S.size <= 20 && [...r.S].some(x => withH.has(x)))) bad.push(`hostage door ${s}/${c}: no hostages behind`); } }));
	// 4 power centers whole: no doors, no odd segment between, at most two ways in
	const seen = new Set(); let centers = 0; G.forEach((g, i) => { if (g.special !== 1 || seen.has(i)) return; centers++; const r = flood(i, (s, k) => G[G[s].children[k]].special !== 1); r.S.forEach(x => seen.add(x)); if (r.out.some(([s, k]) => w(s, k)?.type === 2)) bad.push(`power center ${i}: a door on it`); if (r.out.length > 2) bad.push(`power center ${i}: ${r.out.length} ways in`); });
	G.forEach((g, i) => { if (g.special !== 1 && g.children.filter(c => c >= 0).length && g.children.filter(c => c >= 0).every(c => G[c].special === 1)) bad.push(`segment ${i} between power centers`); });
	// 5 textures of robot makers, power centers, doors: only there
	const by = (f, r) => { const S = new Set(G.map((_, i) => i).filter(i => f(G[i]))); for (let i = 0; i < r; i++) for (const s of [...S]) for (const c of G[s].children) if (c >= 0) S.add(c); return S; };
	for (const [name, ids, ok] of [['robot maker', [338, 339], by(g => g.special === 4, 2)], ['power center', [322], by(g => g.special === 1, 1)], ['door strip', [250], by(g => g.sides.some(x => x.wall >= 0 && [1, 2].includes(W[x.wall].type)), 0)], ['key strip', [251, 252, 253], by(g => g.sides.some(x => x.wall >= 0 && W[x.wall].type === 2 && W[x.wall].keys & 14), 1)]]) G.forEach((g, s) => g.sides.forEach((x, k) => { if (g.children[k] === -1 && !ok.has(s) && (ids.includes(x.tmap) || ids.includes(x.tmap2 & 0x3fff))) bad.push(`segment ${s}: ${name} texture`); }));
	// 6 a key's colour strip (the texture's left edge) against its door
	const turn = ([u, v], r) => [u, -v, -u, v][r], K = { 2: 252, 4: 251, 8: 253 };
	W.forEach(d => { if (d.type !== 2 || !(d.keys & 14)) return; const g = G[d.seg], D = SIDE_VERTS[d.side].map(j => g.v[j]);
		g.sides.forEach((x, k) => { if (g.children[k] !== -1 || (x.tmap2 & 0x3fff) !== K[d.keys & 14]) return; const at = [[], []]; SIDE_VERTS[k].forEach((j, i) => at[+D.includes(g.v[j])].push(turn([x.uvl[i][0] / 2048, x.uvl[i][1] / 2048], x.tmap2 >> 14)));
			const a = mean(at[1].map(u => [u, 0, 0]))[0], b = mean(at[0].map(u => [u, 0, 0]))[0], fr = ((a % 1) + 1) % 1; if (!(b > a && (fr < 0.12 || fr > 0.88))) bad.push(`segment ${d.seg}: key strip away from the door`); }); });
	// 7 the reactor's room: one red door, and the exit's door the reactor opens
	const ro = O.find(o => o.type === 9); let reactor = 'none'; if (ro) { const r = flood(objSeg(ro), (s, k) => w(s, k)?.type === 2), k = r.out.map(([s, k]) => { const a = w(s, k), b = w(G[s].children[k], back(s, k)); return (a.flags | (b?.flags ?? 0)) & 8 ? 'exit' : (a.keys | (b?.keys ?? 0)) & 4 ? 'red' : 'plain'; }).sort(); reactor = `${r.S.size} segments, doors ${k}`; if (k.join() !== 'exit,red') bad.push(`reactor room: doors ${k.join()}`); }
	return { bad, info: { segments: G.length, hostageRooms: rooms.size, hostages: hs.length, heights: [Math.min(...hs), Math.max(...hs)], centers, makers: G.filter(g => g.special === 4).length, robots: O.filter(o => o.type === 2).length, powerups: O.filter(o => o.type === 7).length, reactor } };
}
