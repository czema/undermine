// Collision against static level geometry.
//
// Triangles are stored in flat typed arrays and bucketed into a uniform
// spatial hash. Two queries are provided:
//   - moveSphere: move a sphere by a delta, sliding along walls (ships, robots)
//   - raycast:    nearest wall hit along a ray (projectiles, line of sight)
//
// Triangles can be switched off and on after building (doors), and the
// queries skip ones that are off. Spheres also skip passable ones
// (setPassable: a door far enough open), which rays still hit.
//
// Triangles can also be marked as having holes (setHoled; doors and grates
// with see-through texels). For those, rays ask a hook set by whoever owns
// the textures, holeAt(t, x, y, z): true if the point on t is a hole, which
// rays pass. Without it, holed triangles are solid.
//
// Pure JS so it can be unit tested in node. Positions are any {x,y,z}.

const OFF = 512;
const gkey = (ix, iy, iz) => ((ix + OFF) * 1024 + (iy + OFF)) * 1024 + (iz + OFF);

export class CollisionWorld {
	constructor(cellSize = 10) {
		this.cs = cellSize;
		this.verts = [];   // 9 floats per triangle, while building
		this.grid = new Map();
		this.count = 0;
		this.stamp = null;
		this.stampId = 0;
		this._cp = [0, 0, 0];
		this.holeAt = null;
	}

	// Returns the triangle's index.
	addTriangle(a, b, c) {
		this.verts.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
		return this.verts.length / 9 - 1;
	}

	setEnabled(t, on) { this.off[t] = on ? 0 : 1; }
	setHoled(t, on) { this.holed[t] = on ? 1 : 0; }
	setPassable(t, on) { this.pass[t] = on ? 1 : 0; }

	// Distance from a point to triangle t.
	distanceToTriangle(x, y, z, t) {
		const cp = this._cp;
		closestPointOnTriangle(x, y, z, this.tv, t * 9, cp);
		return Math.hypot(x - cp[0], y - cp[1], z - cp[2]);
	}

	build() {
		const v = this.tv = Float64Array.from(this.verts);
		this.verts = null;
		const n = this.count = v.length / 9;
		this.tn = new Float64Array(n * 3);
		this.stamp = new Uint32Array(n);
		this.off = new Uint8Array(n);
		this.holed = new Uint8Array(n);
		this.pass = new Uint8Array(n);
		for (let t = 0; t < n; t++) { this._normal(t); this._bucket(t, v.subarray(t * 9, t * 9 + 9)); }
	}

	_normal(t) {
		const v = this.tv, o = t * 9;
		const ux = v[o + 3] - v[o], uy = v[o + 4] - v[o + 1], uz = v[o + 5] - v[o + 2];
		const wx = v[o + 6] - v[o], wy = v[o + 7] - v[o + 1], wz = v[o + 8] - v[o + 2];
		const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
		const l = Math.hypot(nx, ny, nz) || 1;
		this.tn[t * 3] = nx / l; this.tn[t * 3 + 1] = ny / l; this.tn[t * 3 + 2] = nz / l;
	}

	// Puts triangle t in the grid cells around `pts` (flat x, y, z).
	_bucket(t, pts) {
		const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
		pts.forEach((c, i) => { const g = Math.floor(c / this.cs); lo[i % 3] = Math.min(lo[i % 3], g); hi[i % 3] = Math.max(hi[i % 3], g); });
		for (let x = lo[0]; x <= hi[0]; x++)
			for (let y = lo[1]; y <= hi[1]; y++)
				for (let z = lo[2]; z <= hi[2]; z++) {
					const k = gkey(x, y, z);
					let list = this.grid.get(k);
					if (!list) this.grid.set(k, list = []);
					list.push(t);
				}
	}

	// Once built: one more triangle for each of `reach` (flat x, y, z:
	// everywhere it will ever be), off until moveTriangle places it. Returns
	// the first one's index. (rock.js)
	grow(reach) {
		const first = this.count, n = this.count += reach.length;
		for (const [k, size] of [['tv', 9], ['tn', 3], ['stamp', 1], ['off', 1], ['holed', 1], ['pass', 1]]) {
			const a = new this[k].constructor(n * size);
			a.set(this[k]);
			this[k] = a;
		}
		reach.forEach((pts, i) => { this.off[first + i] = 1; this._bucket(first + i, pts); });
		return first;
	}

	moveTriangle(t, a, b, c) {
		this.tv.set([...a, ...b, ...c], t * 9);
		this.off[t] = 0;
		this._normal(t);
	}

	_nextStamp() {
		if (++this.stampId === 0xffffffff) { this.stamp.fill(0); this.stampId = 1; }
		return this.stampId;
	}

	// Push a sphere out of any walls it overlaps. Returns contact count and
	// appends contact normals (pointing away from the wall) to `normals`,
	// and the triangles touched to `tris`.
	resolveSphere(p, r, normals, tris) {
		const cs = this.cs, v = this.tv, cp = this._cp;
		let contacts = 0;
		for (let iter = 0; iter < 4; iter++) {
			let pushed = false;
			const id = this._nextStamp();
			const x0 = Math.floor((p.x - r) / cs), x1 = Math.floor((p.x + r) / cs);
			const y0 = Math.floor((p.y - r) / cs), y1 = Math.floor((p.y + r) / cs);
			const z0 = Math.floor((p.z - r) / cs), z1 = Math.floor((p.z + r) / cs);
			for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
				const list = this.grid.get(gkey(x, y, z));
				if (!list) continue;
				for (let li = 0; li < list.length; li++) {
					const t = list[li];
					if (this.stamp[t] === id || this.off[t] || this.pass[t]) continue;
					this.stamp[t] = id;
					closestPointOnTriangle(p.x, p.y, p.z, v, t * 9, cp);
					const dx = p.x - cp[0], dy = p.y - cp[1], dz = p.z - cp[2];
					const d2 = dx * dx + dy * dy + dz * dz;
					if (d2 >= r * r) continue;
					let d = Math.sqrt(d2), nx, ny, nz;
					if (d > 1e-6) { nx = dx / d; ny = dy / d; nz = dz / d; }
					else { nx = this.tn[t * 3]; ny = this.tn[t * 3 + 1]; nz = this.tn[t * 3 + 2]; d = 0; }
					const push = r - d + 1e-4;
					p.x += nx * push; p.y += ny * push; p.z += nz * push;
					if (normals) normals.push(nx, ny, nz);
					if (tris) tris.push(t);
					contacts++;
					pushed = true;
				}
			}
			if (!pushed) break;
		}
		return contacts;
	}

	// Move a sphere at p by (dx,dy,dz), sub-stepping so it cannot tunnel
	// through walls. Mutates p. Contact normals are appended to `normals`
	// as flat triples, and the triangles touched to `tris`.
	moveSphere(p, dx, dy, dz, r, normals, tris) {
		const len = Math.hypot(dx, dy, dz);
		const steps = Math.max(1, Math.ceil(len / (r * 0.5)));
		let contacts = 0;
		for (let s = 0; s < steps; s++) {
			p.x += dx / steps; p.y += dy / steps; p.z += dz / steps;
			contacts += this.resolveSphere(p, r, normals, tris);
		}
		return contacts;
	}

	// Nearest wall along a ray. (dx,dy,dz) must be normalised.
	// Returns {t, nx, ny, nz, tri} or null. Uses a 3D DDA through the hash grid.
	raycast(ox, oy, oz, dx, dy, dz, maxDist) {
		const cs = this.cs, v = this.tv;
		const id = this._nextStamp();
		let ix = Math.floor(ox / cs), iy = Math.floor(oy / cs), iz = Math.floor(oz / cs);
		const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
		const tdx = dx !== 0 ? Math.abs(cs / dx) : Infinity;
		const tdy = dy !== 0 ? Math.abs(cs / dy) : Infinity;
		const tdz = dz !== 0 ? Math.abs(cs / dz) : Infinity;
		let tmx = dx !== 0 ? ((dx > 0 ? (ix + 1) * cs - ox : ox - ix * cs) / Math.abs(dx)) : Infinity;
		let tmy = dy !== 0 ? ((dy > 0 ? (iy + 1) * cs - oy : oy - iy * cs) / Math.abs(dy)) : Infinity;
		let tmz = dz !== 0 ? ((dz > 0 ? (iz + 1) * cs - oz : oz - iz * cs) / Math.abs(dz)) : Infinity;

		let best = Infinity, bestT = -1;
		for (let guard = 0; guard < 4096; guard++) {
			const list = this.grid.get(gkey(ix, iy, iz));
			if (list) {
				for (let li = 0; li < list.length; li++) {
					const t = list[li];
					if (this.stamp[t] === id || this.off[t]) continue;
					this.stamp[t] = id;
					const h = rayTriangle(ox, oy, oz, dx, dy, dz, v, t * 9);
					if (h >= 0 && h < best && h <= maxDist) {
						if (this.holed[t] && this.holeAt?.(t, ox + dx * h, oy + dy * h, oz + dz * h)) continue;
						best = h; bestT = t;
					}
				}
			}
			const tExit = Math.min(tmx, tmy, tmz);
			if (best <= tExit || tExit > maxDist) break;
			if (tmx <= tmy && tmx <= tmz) { ix += sx; tmx += tdx; }
			else if (tmy <= tmz) { iy += sy; tmy += tdy; }
			else { iz += sz; tmz += tdz; }
		}
		if (bestT < 0) return null;
		let nx = this.tn[bestT * 3], ny = this.tn[bestT * 3 + 1], nz = this.tn[bestT * 3 + 2];
		// Report the normal facing back toward the ray origin.
		if (nx * dx + ny * dy + nz * dz > 0) { nx = -nx; ny = -ny; nz = -nz; }
		return { t: best, nx, ny, nz, tri: bestT };
	}

	// True if nothing blocks the straight line between a and b.
	lineClear(a, b) {
		const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
		const d = Math.hypot(dx, dy, dz);
		if (d < 1e-6) return true;
		return this.raycast(a.x, a.y, a.z, dx / d, dy / d, dz / d, d) === null;
	}
}

// A level's collision (levelimport.js's level, its walls given their
// textures' data: data.js playableLevel). The walls' triangles are first (two
// each, or two for each quad of a deformed one's patch: noise.js); door
// triangles follow, and doors.js switches them on and
// off (door.tris). wallOfTri(t): the wall triangle t is part of;
// damageOf(tris): the worst damage of the walls among triangles `tris`, per
// second of contact (lava).
export function levelCollision(level) {
	const collision = new CollisionWorld(10), walls = []; // (each triangle's)
	for (const w of level.walls) for (const { corners: c } of w.patch ?? [w]) {
		collision.addTriangle(c[0], c[1], c[2]);
		collision.addTriangle(c[0], c[2], c[3]);
		walls.push(w, w);
	}
	for (const d of level.doors || []) {
		const c = d.sides[0].corners;
		d.tris = [collision.addTriangle(c[0], c[1], c[2]), collision.addTriangle(c[0], c[2], c[3])];
	}
	collision.build();
	collision.wallOfTri = t => walls[t] ?? null;
	collision.damageOf = tris => tris.reduce((worst, t) => Math.max(worst, collision.wallOfTri(t)?.damage || 0), 0);
	return collision;
}

// Takes the into-wall part of velocity `v` ({x,y,z}) off it for each contact
// normal in `n` (flat triples, from moveSphere), times `bounce` (over 1: a
// little bounce back). Returns the fastest it was going into a wall.
export function slide(v, n, bounce = 1) {
	let worst = 0;
	for (let i = 0; i < n.length; i += 3) {
		const d = v.x * n[i] + v.y * n[i + 1] + v.z * n[i + 2];
		if (d >= 0) continue;
		v.x -= n[i] * d * bounce; v.y -= n[i + 1] * d * bounce; v.z -= n[i + 2] * d * bounce;
		worst = Math.max(worst, -d);
	}
	return worst;
}

// Möller–Trumbore, double sided. Returns t or -1.
function rayTriangle(ox, oy, oz, dx, dy, dz, v, o) {
	const e1x = v[o + 3] - v[o], e1y = v[o + 4] - v[o + 1], e1z = v[o + 5] - v[o + 2];
	const e2x = v[o + 6] - v[o], e2y = v[o + 7] - v[o + 1], e2z = v[o + 8] - v[o + 2];
	const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
	const det = e1x * px + e1y * py + e1z * pz;
	if (Math.abs(det) < 1e-9) return -1;
	const inv = 1 / det;
	const tx = ox - v[o], ty = oy - v[o + 1], tz = oz - v[o + 2];
	const u = (tx * px + ty * py + tz * pz) * inv;
	if (u < 0 || u > 1) return -1;
	const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
	const w = (dx * qx + dy * qy + dz * qz) * inv;
	if (w < 0 || u + w > 1) return -1;
	const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
	return t >= 0 ? t : -1;
}

// Ericson, Real-Time Collision Detection, 5.1.5.
function closestPointOnTriangle(px, py, pz, v, o, out) {
	const ax = v[o], ay = v[o + 1], az = v[o + 2];
	const bx = v[o + 3], by = v[o + 4], bz = v[o + 5];
	const cx = v[o + 6], cy = v[o + 7], cz = v[o + 8];
	const abx = bx - ax, aby = by - ay, abz = bz - az;
	const acx = cx - ax, acy = cy - ay, acz = cz - az;
	const apx = px - ax, apy = py - ay, apz = pz - az;
	const d1 = abx * apx + aby * apy + abz * apz;
	const d2 = acx * apx + acy * apy + acz * apz;
	if (d1 <= 0 && d2 <= 0) { out[0] = ax; out[1] = ay; out[2] = az; return; }
	const bpx = px - bx, bpy = py - by, bpz = pz - bz;
	const d3 = abx * bpx + aby * bpy + abz * bpz;
	const d4 = acx * bpx + acy * bpy + acz * bpz;
	if (d3 >= 0 && d4 <= d3) { out[0] = bx; out[1] = by; out[2] = bz; return; }
	const vc = d1 * d4 - d3 * d2;
	if (vc <= 0 && d1 >= 0 && d3 <= 0) {
		const t = d1 / (d1 - d3);
		out[0] = ax + abx * t; out[1] = ay + aby * t; out[2] = az + abz * t; return;
	}
	const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
	const d5 = abx * cpx + aby * cpy + abz * cpz;
	const d6 = acx * cpx + acy * cpy + acz * cpz;
	if (d6 >= 0 && d5 <= d6) { out[0] = cx; out[1] = cy; out[2] = cz; return; }
	const vb = d5 * d2 - d1 * d6;
	if (vb <= 0 && d2 >= 0 && d6 <= 0) {
		const t = d2 / (d2 - d6);
		out[0] = ax + acx * t; out[1] = ay + acy * t; out[2] = az + acz * t; return;
	}
	const va = d3 * d6 - d5 * d4;
	if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
		const t = (d4 - d3) / ((d4 - d3) + (d5 - d6));
		out[0] = bx + (cx - bx) * t; out[1] = by + (cy - by) * t; out[2] = bz + (cz - bz) * t; return;
	}
	const denom = 1 / (va + vb + vc);
	const vv = vb * denom, ww = vc * denom;
	out[0] = ax + abx * vv + acx * ww;
	out[1] = ay + aby * vv + acy * ww;
	out[2] = az + abz * vv + acz * ww;
}
