// Cross-sections ("sheets") of a level: sets of open sides that run wall to
// wall across a space, so the level can be cut there.
import { SIDE_VERTS } from './rdl.mjs';
export const V = {
	sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
	mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
	cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
	len: a => Math.hypot(a[0], a[1], a[2]), norm: a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
	mean: ps => { const s = [0, 0, 0]; for (const p of ps) { s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; } return s.map(x => x / ps.length); },
};
const { sub, add, mul, dot, cross, len, norm, mean } = V;

// All sheets: { faces: [[seg, side]...] all on one side (looking the same way) }.
export function sheets(l) {
	const segs = l.segs, out = [], done = new Set();
	const ids = (s, k) => SIDE_VERTS[k].map(j => segs[s].v[j]);
	const back = (s, k) => { const n = segs[s].children[k]; return [n, segs[n].children.indexOf(s)]; };
	for (let s0 = 0; s0 < segs.length; s0++) for (let k0 = 0; k0 < 6; k0++) {
		if (segs[s0].children[k0] < 0 || done.has(s0 * 6 + k0)) continue;
		const faces = [[s0, k0]], seen = new Set([s0 * 6 + k0]);
		let ok = true;
		for (let i = 0; i < faces.length && ok; i++) {
			const [s, k] = faces[i], F = ids(s, k);
			for (let e = 0; e < 4; e++) {
				const a = F[e], b = F[(e + 1) % 4];
				// The side of s across this edge: a wall ends the sheet; an opening carries it on.
				const m = [0, 1, 2, 3, 4, 5].find(m => m !== k && ids(s, m).includes(a) && ids(s, m).includes(b));
				if (segs[s].children[m] < 0) {
					// The far side must end there too.
					const [t, tk] = back(s, k);
					const tm = [0, 1, 2, 3, 4, 5].find(m => m !== tk && ids(t, m).includes(a) && ids(t, m).includes(b));
					if (segs[t].children[tm] >= 0) ok = false;
					continue;
				}
				const n = segs[s].children[m];
				const nk = [0, 1, 2, 3, 4, 5].find(q => segs[n].children[q] !== s && ids(n, q).includes(a) && ids(n, q).includes(b));
				if (nk === undefined || segs[n].children[nk] < 0) { ok = false; break; }
				if (!seen.has(n * 6 + nk)) { seen.add(n * 6 + nk); faces.push([n, nk]); }
			}
			if (faces.length > 16) ok = false;
		}
		if (!ok) continue;
		for (const [s, k] of faces) { done.add(s * 6 + k); const [t, tk] = back(s, k); done.add(t * 6 + tk); }
		out.push({ faces });
	}
	for (const sh of out) {
		const vs = [...new Set(sh.faces.flatMap(([s, k]) => ids(s, k)))];
		sh.verts = vs; sh.center = mean(vs.map(i => l.verts[i]));
		let n = [0, 0, 0], area = 0;
		for (const [s, k] of sh.faces) {
			const P = ids(s, k).map(i => l.verts[i]);
			let c = mul(cross(sub(P[2], P[0]), sub(P[3], P[1])), 0.5);
			const inward = sub(mean(segs[s].v.map(i => l.verts[i])), mean(P));
			if (dot(c, inward) > 0) c = mul(c, -1);
			n = add(n, c); area += len(c);
		}
		sh.normal = norm(n); sh.area = area; // out of the faces' own segments
		sh.flat = len(n) / area;
	}
	return out;
}
