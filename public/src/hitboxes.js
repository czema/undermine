import * as THREE from 'three';

// Debug overlay: a wireframe sphere at every object's collision radius
// (all collision in the game is sphere-based). Toggle with `visible`.
const COLORS = { enemy: 0xff3344, pickup: 0x33ff66, enemyShot: 0xffaa22, playerShot: 0x33ccff };

export class Hitboxes {
	constructor(scene) {
		this.scene = scene;
		this.visible = false;
		this.geo = new THREE.WireframeGeometry(new THREE.SphereGeometry(1, 16, 10));
		this.mats = Object.fromEntries(Object.entries(COLORS).map(([k, c]) =>
			[k, new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: 0.8 })]));
		this.pool = [];
		this.used = 0;
	}

	_draw(kind, pos, radius) {
		let m = this.pool[this.used];
		if (!m) {
			m = new THREE.LineSegments(this.geo, this.mats[kind]);
			m.frustumCulled = false;
			this.scene.add(m);
			this.pool.push(m);
		}
		this.used++;
		m.material = this.mats[kind];
		m.position.copy(pos);
		m.scale.setScalar(radius);
		m.visible = true;
	}

	update({ enemies, pickups, projectiles }) {
		this.used = 0;
		if (this.visible) {
			for (const e of enemies?.list ?? []) if (!e.dead) this._draw('enemy', e.position, e.radius);
			for (const p of pickups?.list ?? []) this._draw('pickup', p.object.position, p.radius);
			for (const p of projectiles?.list ?? []) this._draw(p.owner === 'player' ? 'playerShot' : 'enemyShot', p.object.position, p.radius);
		}
		for (let i = this.used; i < this.pool.length; i++) this.pool[i].visible = false;
	}
}
