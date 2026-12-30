// A level's own fog, from a file beside it (undermine/level01.json), if any:
//   { "fog": { "color": "#131f30", "density": 0.015, "most": 0.5 },
//     "regions": [{ "entrances": ["90/4", "121/4"], "fog": { "color": "#5a1010" } }] }
// density: how fast it thickens with distance. It starts right at the eye, as
// real fog does (three.js's own is clear up close). most: how much it hides
// far away (1: everything).
// A region is what its entrances lead into (segment/side: the side to pass
// through, of the segment before it), as far as any region's entrances: every
// way in needs one.
// What a fog doesn't say is as the level's; the level's, as DEFAULT.
// The whole view has the fog of where the camera is, so a bend in the tunnel
// should hide each side of an entrance from the other.
import * as THREE from 'three';
import { readAsset } from './data.js';
import { bfs } from './levelutil.js';

const DEFAULT = { color: '#131f30', density: 0.015, most: 0.5 }; // hides an eighth at 20 units, a quarter at 50, near half from 150
const BLEND = 20; // units either side of an entrance over which one fog turns into the other
const NEAR = 6; // segments from an entrance it's looked for in (not through the rock from another tunnel)

// Its two numbers go to the shaders as those of three.js's linear fog: near
// is most, far is density.
// And it goes by true distance, not three.js's depth straight ahead, or a
// wall's fog would change as the view turns.
for (const [chunk, from, to] of [
	['fog_pars_vertex', 'float vFogDepth', 'vec3 vFogAt'], ['fog_pars_fragment', 'float vFogDepth', 'vec3 vFogAt'],
	['fog_vertex', 'vFogDepth = - mvPosition.z', 'vFogAt = mvPosition.xyz'],
	['fog_fragment', 'smoothstep( fogNear, fogFar, vFogDepth )', 'fogNear * ( 1.0 - exp( - fogFar * length( vFogAt ) ) )'],
]) THREE.ShaderChunk[chunk] = THREE.ShaderChunk[chunk].replace(from, to);

export class LevelFog {
	constructor() {
		this.fog = new THREE.Fog(0); // the scene's
		this.at = d => this.fog.near * (1 - Math.exp(-this.fog.far * d)); // how much it hides at a distance (the same, for haze.js)
		this._set(null, DEFAULT);
	}

	async load(level) {
		const file = await readAsset(`missions/${level.name}.json`, 'json').catch(err => { console.warn(`${level.name}.json:`, err.message); return null; });
		this._set(level, { ...DEFAULT, ...file?.fog });
		const segs = level.segments, regions = [], cut = new Set(); // (segment * 6 + side, from both sides)
		for (const r of file?.regions ?? []) {
			const inside = [], outside = [];
			for (const e of r.entrances ?? []) {
				const [s, k] = e.split('/').map(Number), n = segs[s]?.neighbors[k] ?? -1;
				if (n < 0) { console.warn(`${level.name}.json: ${e} isn't an opening`); continue; }
				inside.push(n); outside.push(s);
				cut.add(s * 6 + k).add(n * 6 + segs[n].neighbors.indexOf(s));
				const c = segs[s].sideCorners[k].map(p => new THREE.Vector3(...p));
				this.entrances.push({ inside: n, outside: s, steps: bfs(segs, [s, n]), faces: [new THREE.Triangle(c[0], c[1], c[2]), new THREE.Triangle(c[0], c[2], c[3])] });
			}
			regions.push({ inside, outside, fog: parsed({ ...DEFAULT, ...file.fog, ...r.fog }) });
		}
		for (const { inside, outside, fog } of regions) {
			const steps = bfs(segs, inside, (s, k) => !cut.has(s * 6 + k));
			steps.forEach((d, s) => { if (d >= 0) this.of[s] = fog; });
			if (outside.some(s => steps[s] >= 0)) console.warn(`${level.name}.json: the region at ${inside.join(', ')} has a way in that isn't one of its entrances`);
		}
	}

	_set(level, fog) {
		this.level = level;
		this.segment = -1;
		this.entrances = [];
		this.of = new Array(level?.segments.length ?? 0).fill(parsed(fog)); // each segment's
		this._show(parsed(fog));
	}

	_show({ color, density, most }) {
		this.fog.color.copy(color);
		this.fog.far = density;
		this.fog.near = most;
	}

	// Each frame, for a camera at `p`: half of each fog at an entrance.
	update(p) {
		if (!this.entrances.length) return;
		const at = this.segment = this.level.trackSegment(this.segment, p.x, p.y, p.z);
		if (at < 0) return; // (outside the mine: no-clip)
		this._show(this.of[at]);
		let near = null, best = BLEND;
		for (const e of this.entrances) {
			if (e.steps[at] < 0 || e.steps[at] > NEAR) continue;
			for (const f of e.faces) {
				const d = f.closestPointToPoint(p, _p).distanceTo(p);
				if (d < best) { best = d; near = e; }
			}
		}
		if (!near) return;
		const other = this.of[this.of[at] === this.of[near.inside] ? near.outside : near.inside], k = 0.5 - 0.5 * best / BLEND;
		this.fog.color.lerp(other.color, k);
		this.fog.far += (other.density - this.fog.far) * k;
		this.fog.near += (other.most - this.fog.near) * k;
	}
}
const _p = new THREE.Vector3();
const parsed = f => ({ color: new THREE.Color(f.color), density: f.density, most: f.most });
