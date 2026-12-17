// Doors, blastable walls, illusions, closed walls and triggers.
//
// Each entry of level.doors (see levelimport.js) is one opening between two
// segments, drawn as a quad on each side and blocking with two collision
// triangles (door.tris, added by buildWorld). Animations come from
// gamedata.json's wall_anims: "tmap1" ones replace the side's texture; the
// rest replace its overlay, drawn over the side's own texture.
//
//   door       opens when the player bumps or shoots it (robots don't open
//              doors). Ships and robots pass once it's past half way, shots
//              wherever it shows a hole; open, it's drawn with its last
//              frame. An auto door closes WAIT seconds after the doorway
//              clears. Locked doors open only from a trigger, or (reactor
//              doors) once the reactor is destroyed. Key doors need the
//              player's key.
//   blastable  takes damage from the player's shots, showing damage frames,
//              then explodes and stays open, showing its last frame. Ships
//              and robots pass once the explosion is half way, as a door's.
//   illusion   drawn but never solid; triggers can hide and show it.
//   closed     drawn and always solid (shots and sight pass its holes).
//
// Triggers fire when a ship flies through the side they sit on, or shoots
// it (switches). A matcen trigger switches on the materialization centres
// in the segments it links to (onMatcen, set by the room). `ships` below are
// the room's ships in play; their keys are shared (room.js).
import * as THREE from 'three';
import { loadFrameTexture, alphaAt } from './textures.js';
import { rotateOverlayUv, levelMaterial, quadMesh } from './world.js';
import { faceNormal } from './levelutil.js';
import {
	WALL_LOCKED, WALL_AUTO, WALL_ILLUSION_OFF, KEY_BLUE, KEY_RED, KEY_GOLD,
	TRIG_DOORS, TRIG_SHIELD_DAMAGE, TRIG_ENERGY_DRAIN, TRIG_EXIT, TRIG_ONE_SHOT, TRIG_MATCEN, TRIG_ILLUSION_OFF, TRIG_SECRET_EXIT, TRIG_ILLUSION_ON,
} from './rdl.js';

const WAIT = 5;          // seconds an auto door stays open
const MSG_EVERY = 1.5;   // seconds between "locked" messages for one door
// A blastable wall (a hostage door) goes in this many explosions of vclip
// BLAST_CLIP, each half to 0.8 of its size.
const BLAST_COUNT = 3, BLAST_CLIP = 0;
const KEYS = [[KEY_BLUE, 'blue', 'BLUE'], [KEY_RED, 'red', 'RED'], [KEY_GOLD, 'gold', 'GOLD']];

const _p = new THREE.Vector3(), _q = new THREE.Vector3();
// Door states, numbered for pages online (netState).
const STATES = ['closed', 'opening', 'open', 'closing', 'intact', 'exploding', 'blasted'];

export class Doors {
	// `named`: level textures by name (loadNamedTextures). `gd`: gamedata.json.
	static async create(level, collision, named, gd, sfx, effects) {
		const doors = new Doors(level, collision, sfx, effects);
		await doors._build(named, gd);
		collision.holeAt = (t, x, y, z) => doors.holeAt(t, x, y, z);
		return doors;
	}

	constructor(level, collision, sfx, effects) {
		Object.assign(this, { level, collision, sfx, effects });
		this.group = new THREE.Group();
		this.list = [];
		this.byTri = new Map();
		this.usedTriggers = new Set();
		this.lastSeg = -1;
	}

	async _build(named, gd) {
		const anims = gd.wall_anims || {};
		this.list = await Promise.all(this.level.doors.map(async def => {
			const anim = def.type === 'door' || def.type === 'blastable' ? anims[def.clip] : null;
			let frames = [];
			if (anim?.frames?.length) {
				frames = await Promise.all(anim.frames.map(loadFrameTexture));
				if (frames.some(f => !f)) { console.warn(`wall_anims ${def.clip} (${anim.name}): missing frames; drawn without animation`); frames = []; }
			}
			const d = {
				def, anim, tmap1: !!anim?.flags?.includes('tmap1'), frames, sides: [],
				state: def.type === 'blastable' ? 'intact' : 'closed',
				t: 0, wait: 0, frame: 0, hp: def.hp > 0 ? def.hp : 100, maxHp: def.hp > 0 ? def.hp : 100,
				play: anim?.play_time > 0 ? anim.play_time : 1, // seconds its frames take
				center: new THREE.Vector3().fromArray(def.center),
				unlocked: false, msgTimer: 0, shown: true, solid: true, passable: false,
				auto: def.sides.some(s => s.flags & WALL_AUTO),
			};
			for (const s of def.sides) d.sides.push(this._sideMesh(d, s, named));
			for (const t of def.tris) { this.byTri.set(t, d); this.collision.setHoled(t, true); }
			if (def.type === 'illusion') {
				this._setSolid(d, false);
				if (def.sides.some(s => s.flags & WALL_ILLUSION_OFF)) this._setVisible(d, false);
			}
			return d;
		}));
	}

	_sideMesh(d, s, named) {
		const f = d.frames[0], tmap1 = f && d.tmap1;
		const ovl = tmap1 ? null : f || named.get(s.overlay) || null;
		const mesh = quadMesh([s], levelMaterial(tmap1 ? f : named.get(s.texture), ovl, { glow: s.glow, ovlGlow: s.overlayGlow, holes: true }));
		this.group.add(mesh);
		return { def: s, mesh, normal: new THREE.Vector3(...faceNormal(s.corners)), map: sideMapping(s) };
	}

	// The door on side `side` of segment `seg`, if any.
	_at(seg, side) {
		const id = this.level.doorAt.get(`${seg}:${side}`);
		return id === undefined ? null : this.list[id];
	}

	// ---- holes: shots and sight pass where every side shows a hole

	// Is the point (on or near the door's plane) a hole? Points outside the
	// opening count as holes: the walls around it do their own blocking.
	_holeAtPoint(d, x, y, z) {
		if (!d.shown) return false;
		for (const s of d.sides) if (sideHole(s, x, y, z) === false) return false;
		return true;
	}

	holeAt(t, x, y, z) {
		const d = this.byTri.get(t);
		return !!d && this._holeAtPoint(d, x, y, z);
	}

	_setFrame(d, i) {
		if (!d.frames.length) return;
		i = Math.max(0, Math.min(d.frames.length - 1, i));
		if (i === d.frame) return;
		d.frame = i;
		for (const s of d.sides) {
			const m = s.mesh.material;
			if (d.tmap1) m.map = d.frames[i];
			else m.userData.u.ovlMap.value = d.frames[i];
		}
	}
	// The frame for how far it has played (d.t), shown; returns its number
	// (n, once it's played through).
	_animate(d) {
		const i = Math.floor(d.t / d.play * d.frames.length);
		this._setFrame(d, i);
		return i;
	}
	// Hidden or shown (an illusion switched off, a door without frames when
	// open); cull() then draws only the sides the camera can see.
	_setVisible(d, on) { d.shown = on; for (const s of d.sides) s.mesh.visible = on; }
	_setSolid(d, on) { d.solid = on; for (const t of d.def.tris) this.collision.setEnabled(t, on); }
	// Ships and robots fly through (shots still hit it, but for its holes).
	_setPassable(d, on) { d.passable = on; for (const t of d.def.tris) this.collision.setPassable(t, on); }

	// Door `d`'s state as pages online are sent it (net/protocol.js), and set
	// from that: how it's drawn, and what it stops.
	netState(d) { return [STATES.indexOf(d.state), d.frame, (d.shown ? 1 : 0) | (d.solid ? 2 : 0) | (d.passable ? 4 : 0)]; }
	setNetState(d, [state, frame, flags]) {
		d.state = STATES[state];
		this._setFrame(d, frame);
		this._setVisible(d, !!(flags & 1));
		this._setSolid(d, !!(flags & 2));
		this._setPassable(d, !!(flags & 4));
	}
	_dist(d, p) { return Math.min(...d.def.tris.map(t => this.collision.distanceToTriangle(p.x, p.y, p.z, t))); }
	_near(d, p, r) {
		return d.center.distanceTo(p) < d.def.radius + r + 1 && this._dist(d, p) < r + 0.6;
	}

	// The door's side facing `pos`.
	_sideFacing(d, pos) {
		for (const s of d.sides) if (_p.subVectors(pos, d.center).dot(s.normal) >= 0) return s.def;
		return d.sides[0].def;
	}

	// `ship` asks a door to open (bumping it at, or shooting it from, `pos`).
	_tryOpen(d, pos, ship) {
		if (d.def.type !== 'door' || d.state === 'opening' || d.state === 'open') return;
		const side = this._sideFacing(d, pos);
		let why = null;
		if (side.flags & WALL_LOCKED && !d.unlocked) why = 'DOOR LOCKED';
		else for (const [bit, key, name] of KEYS) if (side.keys & bit && !ship?.keys.has(key)) why = `${name} KEY REQUIRED`;
		if (why) {
			if (d.msgTimer <= 0) { ship?.hud?.message(why, 1.5); this.sfx.play('doorHit', d.center); d.msgTimer = MSG_EVERY; }
			return;
		}
		this._open(d);
	}

	_open(d) {
		if (d.def.type !== 'door') return;
		if (d.state === 'closed') { d.state = 'opening'; d.t = 0; this._sound(d, d.anim?.open_sound); }
		else if (d.state === 'closing') d.state = 'opening';
	}

	_sound(d, file) {
		if (file) this.sfx.playFile(file, d.center);
	}

	_damage(d, amount) {
		if (d.state !== 'intact') return;
		d.hp -= amount;
		const n = d.frames.length;
		if (d.hp > 0) { this._setFrame(d, Math.floor((1 - d.hp / d.maxHp) * (n - 1))); return; }
		d.state = 'exploding';
		d.t = 0;
		d.from = d.frame;
		// BLAST_COUNT explosions (the usual vclip 0) at random spots across it.
		const corners = d.def.sides[0].corners, pick = () => corners[Math.floor(Math.random() * corners.length)];
		for (let i = 0; i < BLAST_COUNT; i++) {
			_p.fromArray(pick()).lerp(_q.fromArray(pick()), Math.random()).sub(d.center).multiplyScalar(Math.random() * 0.7).add(d.center);
			this.effects.playClip(BLAST_CLIP, _p, d.def.radius * (0.5 + Math.random() * 0.3));
		}
		this.sfx.play('wallExplode', d.center);
	}

	// A projectile `p` hit collision triangle `tri` at `at`. True if it was
	// a door (or blastable wall).
	shot(tri, p, at) {
		if (p.owner !== 'player') return false;
		const d = this.byTri.get(tri);
		if (d) {
			if (d.def.type === 'blastable') this._damage(d, p.damage);
			else this._tryOpen(d, at, p.ship);
			return d.def.type === 'door' || d.def.type === 'blastable';
		}
		const wall = this.collision.wallOfTri?.(tri);
		const trig = wall && this.level.sideTriggers.get(`${wall.segment}:${wall.dir}`);
		if (trig !== undefined && trig !== null) this.fire(trig, p.ship, true);
	}

	// Can't be seen through side `side` of segment `seg`: a closed door or an
	// intact blastable wall. (Grates and illusions can: an illusion's texture
	// may be see-through, like misc17's sparkles.)
	blocksSight(seg, side) {
		const d = this._at(seg, side);
		if (!d || !d.shown) return false;
		if (d.def.type === 'door') return d.state === 'closed';
		if (d.def.type === 'blastable') return d.state !== 'blasted';
		return false;
	}

	// Can't be flown through: side `side` of segment `seg` has a door that
	// isn't open (robots don't open doors), an intact blastable wall or a
	// closed wall.
	blocksPassage(seg, side) {
		const d = this._at(seg, side);
		if (!d) return false;
		if (d.def.type === 'door') return d.state !== 'open';
		if (d.def.type === 'blastable') return d.state !== 'blasted';
		return d.def.type === 'closed';
	}

	// Trigger `index`, set off by `ship` (`shot`: by its shot rather than
	// flying through; the exits take flying through).
	fire(index, player, shot = false) {
		const t = this.level.triggers[index];
		if (!t || this.usedTriggers.has(index) || (shot && t.flags & (TRIG_EXIT | TRIG_SECRET_EXIT))) return;
		if (t.flags & TRIG_ONE_SHOT) this.usedTriggers.add(index);
		for (const [seg, side] of t.links) {
			const d = this._at(seg, side);
			if (!d) continue;
			if (t.flags & TRIG_DOORS) { d.unlocked = true; this._open(d); }
			if (t.flags & TRIG_ILLUSION_OFF && d.def.type === 'illusion') this._setVisible(d, false);
			if (t.flags & TRIG_ILLUSION_ON && d.def.type === 'illusion') this._setVisible(d, true);
		}
		if (t.flags & TRIG_MATCEN) for (const [seg] of t.links) this.onMatcen?.(seg);
		if (t.flags & TRIG_SHIELD_DAMAGE && player) player.damage(t.value);
		if (t.flags & TRIG_ENERGY_DRAIN && player) player.energy = Math.max(0, player.energy - t.value);
		if (t.flags & (TRIG_EXIT | TRIG_SECRET_EXIT) && player) this.onExit?.(player, !(t.flags & TRIG_EXIT));
	}

	// Doors the reactor's destruction opens; called when it's destroyed.
	openReactorDoors() {
		for (const [seg, side] of this.level.reactorLinks) {
			const d = this._at(seg, side);
			if (!d) continue;
			// Unlocked and open for good: an auto door's side doesn't close it again.
			d.unlocked = true;
			d.auto = false;
			this._open(d);
		}
	}

	// Each frame, with the segments the camera sees into (main.js's
	// visibleSegments; null: all): only sides facing into those are drawn.
	cull(vis) {
		for (const d of this.list) for (const s of d.sides) s.mesh.visible = d.shown && (!vis || vis.has(s.def.segment));
	}

	update(dt, ships, enemies) {
		// Triggers on the sides ships just flew through.
		for (const s of ships) {
			const seg = s.segment;
			if (seg >= 0 && seg !== s.lastSeg && s.lastSeg >= 0) {
				const k = this.level.segments[s.lastSeg].neighbors.indexOf(seg);
				const trig = k >= 0 ? this.level.sideTriggers.get(`${s.lastSeg}:${k}`) : undefined;
				if (trig !== undefined && s.alive) this.fire(trig, s);
			}
			if (seg >= 0) s.lastSeg = seg;
		}

		const robots = enemies ? enemies.list : [];
		for (const d of this.list) {
			d.msgTimer -= dt;
			const type = d.def.type, n = d.frames.length;
			if (type === 'door') {
				if (d.state === 'closed' || d.state === 'closing') {
					const s = ships.find(s => s.alive && this._near(d, s.position, s.radius));
					if (s) this._tryOpen(d, s.position, s);
				}
				if (d.state === 'opening') {
					d.t = Math.min(d.play, d.t + dt);
					if (this._animate(d) > n >> 1) this._setPassable(d, true);
					if (d.t >= d.play) { d.state = 'open'; d.wait = 0; this._setSolid(d, false); this._setPassable(d, true); if (!n) this._setVisible(d, false); }
				} else if (d.state === 'open') {
					if (d.auto && (d.wait += dt) >= WAIT && this._clear(d, ships, robots)) {
						d.state = 'closing';
						this._setSolid(d, true);
						if (!n) this._setVisible(d, true);
						this._sound(d, d.anim?.close_sound);
					}
				} else if (d.state === 'closing') {
					d.t = Math.max(0, d.t - dt);
					if (this._animate(d) < n >> 1 || d.t <= 0) this._setPassable(d, false);
					if (d.t <= 0) d.state = 'closed';
				}
			} else if (type === 'blastable' && d.state === 'exploding') {
				d.t = Math.min(d.play, d.t + dt);
				if (d.t >= d.play / 2) this._setPassable(d, true); // (half way, as a door opening)
				this._setFrame(d, d.from + Math.floor(d.t / d.play * (n - d.from)));
				if (d.t >= d.play) { d.state = 'blasted'; this._setFrame(d, n - 1); this._setSolid(d, false); if (!n) this._setVisible(d, false); }
			}
		}
	}

	// Nothing in the doorway.
	_clear(d, ships, robots) {
		for (const s of ships) if (s.alive && this._near(d, s.position, s.radius + 1)) return false;
		for (const e of robots) if (!e.dead && this._near(d, e.position, e.radius + 1)) return false;
		return true;
	}
}

// Hole lookup for one door side: an in-plane basis (e1, e2 along the side),
// the corners in that basis, and the corner UVs (the texture's and the
// overlay's).
function sideMapping(s) {
	const c = s.corners, n = faceNormal(c);
	const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
	const e1 = sub(c[1], c[0]), l = Math.hypot(...e1) || 1;
	e1[0] /= l; e1[1] /= l; e1[2] /= l;
	const e2 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
	const p2 = c.map(p => {
		const v = sub(p, c[0]);
		return [v[0] * e1[0] + v[1] * e1[1] + v[2] * e1[2], v[0] * e2[0] + v[1] * e2[1] + v[2] * e2[2]];
	});
	const ovl = s.uvs.map(uv => rotateOverlayUv(uv, s.overlayRot));
	return { e1, e2, o: c[0], p2, uvs: s.uvs, ovl };
}

// Is (x,y,z) a hole in side `s` as currently drawn? undefined if the point
// is outside the side's quad. Same rules as levelMaterial's shader (holes).
const QUAD_TRIS = [[0, 1, 2], [0, 2, 3]];
function sideHole(s, x, y, z) {
	const m = s.map, o = m.o;
	const vx = x - o[0], vy = y - o[1], vz = z - o[2];
	const px = vx * m.e1[0] + vy * m.e1[1] + vz * m.e1[2], py = vx * m.e2[0] + vy * m.e2[1] + vz * m.e2[2];
	for (const [i, j, k] of QUAD_TRIS) {
		const a = m.p2[i], b = m.p2[j], c = m.p2[k];
		const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
		if (Math.abs(det) < 1e-9) continue;
		const wb = ((px - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (py - a[1])) / det;
		const wc = ((b[0] - a[0]) * (py - a[1]) - (px - a[0]) * (b[1] - a[1])) / det;
		const wa = 1 - wb - wc, E = -1e-4;
		if (wa < E || wb < E || wc < E) continue;
		const at = (q, n) => q[i][n] * wa + q[j][n] * wb + q[k][n] * wc;
		const mat = s.mesh.material, u = mat.userData.u;
		if (u.hasOvl.value && u.ovlMap.value) {
			const oa = alphaAt(u.ovlMap.value, at(m.ovl, 0), at(m.ovl, 1));
			if (oa >= 128) return false;
			if (oa >= 1) return true;
		}
		return alphaAt(mat.map, at(m.uvs, 0), at(m.uvs, 1)) < 128;
	}
	return undefined;
}
