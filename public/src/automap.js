// The automap (Tab): a wireframe of the parts of the mine the ship has
// seen, flown around with the ship's own controls while the game waits.
//
// Edges come from the walls, doors and grates of every segment, merged where
// segments share them. An edge between nearly flat faces (normals' dot above
// FLAT_DOT) doesn't "define" the shape, so a corridor reads as one corridor;
// doors, grates and key doors always define. An edge shows once a segment
// with one of its faces has been seen, coloured by its most important face.
// The shader draws silhouette edges bright, other defining edges bright if a
// face is toward the viewer (else dim), and fades all but key doors with
// distance.
// Seen segments: those the camera sees into (main.js calls see() each frame
// with visibleSegments()).
// Shown on top: the ship (an arrow), and the keys and hostages wherever they are.
import * as THREE from 'three';
import { SEG_ENERGY, SEG_BLAST, SEG_REACTOR, SEG_ROBOTMAKER } from './level.js';
import { faceNormal } from './levelutil.js';
import { steer, thrustInput, boosting } from './player.js';

// Colours on the original's 0-31 scale, and their priority on a shared edge.
const C = (r, g, b) => [r / 31, g / 31, b / 31];
const WALL = { color: C(29, 29, 29), rank: 0 };
const SEGMENT_COLORS = {
	[SEG_ENERGY]: { color: C(29, 27, 13), rank: 1 },
	[SEG_BLAST]: { color: C(24, 14, 5), rank: 1 }, // blastable rock, its own brown
	[SEG_REACTOR]: { color: C(29, 0, 0), rank: 1 },
	[SEG_ROBOTMAKER]: { color: C(29, 0, 31), rank: 1 },
};
const START = { color: C(31, 0, 31), rank: 1 };
const DOOR = { color: C(21, 31, 11), rank: 2, defining: true };
const KEY_DOOR = { rank: 3, defining: true, noFade: true };
const KEY_DOORS = { blue: { ...KEY_DOOR, color: C(0, 0, 31) }, red: { ...KEY_DOOR, color: C(31, 0, 0) }, gold: { ...KEY_DOOR, color: C(31, 31, 0) } };
const GRATE = { color: WALL.color, rank: 0, defining: true, cross: true };
const BLAST_FACE = { ...SEGMENT_COLORS[SEG_BLAST], rank: 2, defining: true, cross: true }; // rock still standing, seen from the open side
const MARKER_COLOR = 0xff8800, PERSONAL_MARKER_COLOR = 0x00ffc8;
const KEY_COLORS = { blue: 0x2244ff, red: 0xff2222, gold: 0xffee00 };
const HOSTAGE_COLOR = 0x22ff44; // hostages: green blobs, as keys are shown

const FLAT_DOT = 0.9;          // faces flatter than this to each other don't define their edge
const DIM = 0.25;              // defining edges with every face turned away
const FADE_NEAR = 60, FADE_FAR = 700, FADE_MIN = 0.2; // distance fade
const FLY_SPEED = 160;         // units per second (Shift: x FLY_BOOST)
const FLY_BOOST = 2.5;
const VIEW_BACK = 70, VIEW_UP = 25; // where the view starts, from the ship

const keyOf = c => c.map(v => Math.round(v * 100)).join(',');

export class Automap {
	// `doors`: the level's Doors (for door types, keys and secret doors).
	constructor(level, doors, glow) {
		this.level = level;
		this.seen = new Set();
		this.changed = true;
		this.active = false;
		this.scene = new THREE.Scene();
		this.scene.background = new THREE.Color(0x000000);
		this.camera = new THREE.PerspectiveCamera(80, innerWidth / innerHeight, 0.5, 8000);
		this.turn = new THREE.Vector3();
		this._buildEdges(doors);
		this._buildMarkers(glow);
	}

	// ---- edges

	_buildEdges(doors) {
		const level = this.level;
		const edges = new Map(); // corner key pair -> edge
		const faces = [];
		const addFace = (seg, corners, look) => {
			const n = new THREE.Vector3(...faceNormal(corners));
			const face = { seg, n, look };
			faces.push(face);
			for (let i = 0; i < 4; i++) {
				const a = corners[i], b = corners[(i + 1) % 4];
				const ka = keyOf(a), kb = keyOf(b);
				const k = ka < kb ? ka + '|' + kb : kb + '|' + ka;
				let e = edges.get(k);
				if (!e) edges.set(k, e = { a, b, faces: [] });
				e.faces.push(face);
			}
			// A grate (and a blastable face) is drawn as an X across it too.
			if (look.cross) for (const [i, j] of [[0, 2], [1, 3]]) edges.set(`x${faces.length}:${i}`, { a: corners[i], b: corners[j], faces: [face] });
			return face;
		};
		const segLook = s => (s.id === level.start.segment ? START : SEGMENT_COLORS[s.special]) || WALL;
		for (const w of level.walls) addFace(w.segment, w.corners, segLook(level.segments[w.segment]));
		for (const def of level.doors) {
			const d = doors.list[def.id];
			for (const s of def.sides) {
				let look = segLook(level.segments[s.segment]);
				if (def.type === 'closed') look = GRATE;
				else if ((def.type === 'door' || def.type === 'blastable') && !d?.anim?.flags?.includes('hidden')) {
					// (A secret door, its animation marked hidden, looks like a wall.)
					const key = def.access?.map(c => typeof c.inv === 'string' && c.inv.startsWith('key_') ? c.inv.slice(4) : null).find(Boolean);
					look = KEY_DOORS[key] || DOOR;
				}
				addFace(s.segment, s.corners, look);
			}
		}
		// Blastable rock: while it stands (rock.js keeps segment.rock; blasting
		// refreshes the map), its face to each open segment shows from there.
		level.segments.forEach((s, i) => {
			if (!s.fill) return;
			s.neighbors.forEach((n, k) => {
				if (n < 0 || level.segments[n].fill) return;
				addFace(n, s.sideCorners[k], BLAST_FACE).rockOf = i;
			});
		});

		// Per edge: the two most different face normals (for silhouettes),
		// and whether its faces aren't all flat to each other.
		this.edges = [...edges.values()];
		const n = this.edges.length;
		const pos = new Float32Array(n * 6), mid = new Float32Array(n * 6), n1 = new Float32Array(n * 6), n2 = new Float32Array(n * 6);
		this.color = new Float32Array(n * 6);
		this.flags = new Float32Array(n * 4); // per vertex: shown, defining, fades
		this.edges.forEach((e, i) => {
			let best = [e.faces[0].n, e.faces[0].n], bestDot = 1;
			for (let p = 0; p < e.faces.length; p++) for (let q = p + 1; q < e.faces.length; q++) {
				const dot = e.faces[p].n.dot(e.faces[q].n);
				if (dot < bestDot) { bestDot = dot; best = [e.faces[p].n, e.faces[q].n]; }
			}
			e.defining = bestDot <= FLAT_DOT || e.faces.length === 1;
			const m = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2];
			for (let v = 0; v < 2; v++) {
				pos.set(v ? e.b : e.a, i * 6 + v * 3);
				mid.set(m, i * 6 + v * 3);
				n1.set(best[0].toArray(), i * 6 + v * 3);
				n2.set(best[1].toArray(), i * 6 + v * 3);
			}
		});
		const geo = new THREE.BufferGeometry();
		geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
		geo.setAttribute('mid', new THREE.BufferAttribute(mid, 3));
		geo.setAttribute('n1', new THREE.BufferAttribute(n1, 3));
		geo.setAttribute('n2', new THREE.BufferAttribute(n2, 3));
		geo.setAttribute('color', new THREE.BufferAttribute(this.color, 3));
		geo.setAttribute('flags', new THREE.BufferAttribute(this.flags, 2));
		geo.computeBoundingSphere();
		this.geo = geo;
		this.lines = new THREE.LineSegments(geo, new THREE.ShaderMaterial({
			uniforms: { fade: { value: new THREE.Vector3(FADE_NEAR, FADE_FAR, FADE_MIN) }, dim: { value: DIM } },
			vertexShader: `
				attribute vec3 mid, n1, n2, color;
				attribute vec2 flags; // x: shown (0/1, +2 if it defines), y: fades
				uniform vec3 fade;
				uniform float dim;
				varying vec3 vColor;
				varying float vShow;
				void main() {
					vec3 toCam = cameraPosition - mid;
					bool f1 = dot(n1, toCam) > 0.0, f2 = dot(n2, toCam) > 0.0;
					bool shown = mod(flags.x, 2.0) > 0.5, defining = flags.x > 1.5;
					float b = 0.0;
					if (f1 != f2) b = 1.0;                       // silhouette
					else if (defining) b = (f1 || flags.y < 0.5) ? 1.0 : dim;
					if (flags.y > 0.5) b *= max(fade.z, 1.0 - clamp((length(toCam) - fade.x) / (fade.y - fade.x), 0.0, 1.0));
					vColor = color * b;
					vShow = shown && b > 0.0 ? 1.0 : 0.0;
					gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
				}`,
			fragmentShader: `
				varying vec3 vColor;
				varying float vShow;
				void main() {
					if (vShow < 0.5) discard;
					gl_FragColor = vec4(vColor, 1.0);
				}`,
			depthTest: false, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending,
		}));
		this.lines.frustumCulled = false;
		this.scene.add(this.lines);
	}

	// Colours and shown flags from what's been seen.
	_refresh() {
		const segs = this.level.segments, seen = { has: s => this.seen.has(s) && !segs[s].rock }; // (not what's still full of rock: rock.js)
		this.edges.forEach((e, i) => {
			let look = null;
			for (const f of e.faces) {
				if (f.rockOf !== undefined && !segs[f.rockOf].rock) continue; // (blasted through: an opening now)
				if (seen.has(f.seg) && (!look || f.look.rank > look.rank)) look = f.look;
			}
			const shown = look ? 1 : 0;
			const defining = e.defining || !!look?.defining;
			for (let v = 0; v < 2; v++) {
				this.color.set(look ? look.color : WALL.color, i * 6 + v * 3);
				this.flags[i * 4 + v * 2] = shown + (defining ? 2 : 0);
				this.flags[i * 4 + v * 2 + 1] = look?.noFade ? 0 : 1;
			}
		});
		this.geo.attributes.color.needsUpdate = true;
		this.geo.attributes.flags.needsUpdate = true;
		this.changed = false;
	}

	// Segments the ship can see now (called each frame of play).
	see(segments) {
		for (const s of segments) if (!this.seen.has(s)) { this.seen.add(s); this.changed = true; }
	}

	// ---- the ship and the keys

	_buildMarkers(glow) {
		// The ship: an arrowhead pointing where it faces, with a fin on top.
		const ship = new THREE.BufferGeometry().setFromPoints([
			[0, 0, -7], [-4, 0, 3], [-4, 0, 3], [0, 0, 1], [0, 0, 1], [4, 0, 3], [4, 0, 3], [0, 0, -7],
			[0, 0, 1], [0, 2.5, 3], [0, 2.5, 3], [0, 0, -7],
		].map(p => new THREE.Vector3(...p)));
		this.ship = new THREE.LineSegments(ship, new THREE.LineBasicMaterial({ color: 0x66ff66, depthTest: false, transparent: true }));
		this.ship.renderOrder = 2;
		this.halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: 0x33ff55, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true }));
		this.halo.renderOrder = 1;
		this.scene.add(this.ship, this.halo);
		this.keyGeo = new THREE.SphereGeometry(2.5, 12, 8);
		this.keys = new THREE.Group();
		this.scene.add(this.keys);
		// Revealed objects (AutomapShowObject) and the personal marker: octahedra
		// where they were last observed, whether or not the place has been seen.
		this.markerGeo = new THREE.OctahedronGeometry(4);
		this.marks = new THREE.Group();
		this.scene.add(this.marks);
		this.clock = 0;
	}

	// `markers`: [{ at: [x,y,z], personal }], placed on open().
	placeMarkers(markers) {
		for (const m of this.marks.children) m.material.dispose();
		this.marks.clear();
		for (const mk of markers ?? []) {
			const m = new THREE.Mesh(this.markerGeo, new THREE.MeshBasicMaterial({
				color: mk.personal ? PERSONAL_MARKER_COLOR : MARKER_COLOR, wireframe: true, depthTest: false, transparent: true }));
			m.position.fromArray(mk.at);
			m.renderOrder = 1;
			this.marks.add(m);
		}
	}

	_placeKeys(pickups) {
		for (const m of this.keys.children) m.material.dispose();
		this.keys.clear();
		for (const p of pickups?.list || []) {
			const color = p.kind === 'hostage' ? HOSTAGE_COLOR : p.kind === 'key' && KEY_COLORS[p.key];
			if (!color) continue;
			const at = p.object.position;
			const m = new THREE.Mesh(this.keyGeo, new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true }));
			m.position.copy(at);
			m.renderOrder = 1;
			this.keys.add(m);
		}
	}

	// ---- open, fly, draw

	open(player, pickups, markers) {
		this.active = true;
		if (this.changed) this._refresh();
		this._placeKeys(pickups);
		this.placeMarkers(markers);
		this.ship.position.copy(player.position);
		this.ship.quaternion.copy(player.quaternion);
		// Start behind and above the ship, looking at it, upright as it is.
		const back = new THREE.Vector3(0, VIEW_UP, VIEW_BACK).applyQuaternion(player.quaternion);
		this.camera.position.copy(player.position).add(back);
		this.camera.up.set(0, 1, 0).applyQuaternion(player.quaternion);
		this.camera.lookAt(player.position);
		this.turn.set(0, 0, 0);
	}

	close() { this.active = false; }

	// Flies the view with the ship's controls (see Player.update).
	update(dt, input, player) {
		this.clock += dt;
		const q = this.camera.quaternion;
		steer(q, input, this.turn, dt, player.mouseSensitivity, player.invertY, player.turnMax);
		this.camera.position.addScaledVector(thrustInput(input, _move).applyQuaternion(q), FLY_SPEED * (boosting(input) ? FLY_BOOST : 1) * dt);
		// The ship's marker pulses.
		const pulse = 0.5 + 0.5 * Math.sin(this.clock * 6);
		this.halo.scale.setScalar(10 + 6 * pulse);
		this.halo.material.opacity = 0.35 + 0.4 * pulse;
		this.halo.position.copy(player.position);
	}

	render(renderer) {
		this.camera.aspect = innerWidth / innerHeight;
		this.camera.updateProjectionMatrix();
		renderer.render(this.scene, this.camera);
	}

	dispose() {
		this.geo.dispose();
		this.keyGeo.dispose();
		this.markerGeo.dispose();
	}
}

const _move = new THREE.Vector3();
