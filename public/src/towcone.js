// The tractor beam's search zone, seen in the rear view: a light blue shimmer
// drawn in toward the ship, filling the cone room.js searches (TOW_RANGE,
// TOW_CONE). Seen from its own tip a cone's side is edge on, so it's discs
// across it, each cut off by whatever is in front: the more there are to see,
// the further the beam reaches there.
import * as THREE from 'three';
import { TOW_RANGE, TOW_CONE } from './room.js';

const DISCS = 8, AROUND = 32;

export class TowCone {
	constructor(camera) {
		const at = [], to = [];
		for (let i = 1; i <= DISCS; i++) for (let j = 0; j < AROUND; j++) for (const [r, a] of [[0, 0], [1, j], [1, j + 1]]) {
			const z = TOW_RANGE * i / DISCS, angle = a / AROUND * 2 * Math.PI, x = r * Math.cos(angle), y = r * Math.sin(angle);
			at.push(x * z * TOW_CONE, y * z * TOW_CONE, -z);
			to.push(x, y);
		}
		const geo = new THREE.BufferGeometry();
		geo.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
		geo.setAttribute('across', new THREE.Float32BufferAttribute(to, 2));
		this.time = { value: 0 };
		this.mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
			uniforms: { time: this.time }, transparent: true, depthWrite: false, // (blended, not added: it has to show over lava too)
			vertexShader: 'attribute vec2 across;\nvarying vec2 p;\nvarying float z;\nvoid main() { p = across; z = -position.z; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
			fragmentShader: `uniform float time;
varying vec2 p;
varying float z;
void main() {
	float r = length( p );
	float rings = pow( 0.5 + 0.5 * sin( z * 0.25 - r * 14.0 - time * 5.0 ), 3.0 );
	float stir = 0.6 + 0.4 * sin( p.x * 6.0 + time * 1.7 + z ) * sin( p.y * 6.0 - time * 1.3 + z );
	float rim = smoothstep( 0.75, 0.96, r ) * smoothstep( 1.0, 0.97, r );
	gl_FragColor = vec4( 0.3, 0.7, 1.0, smoothstep( 1.0, 0.92, r ) * ( 0.02 + 0.14 * rings * stir ) + 0.12 * rim );
}`,
		}));
		this.mesh.frustumCulled = false;
		this.mesh.renderOrder = 1;
		this.mesh.visible = false;
		camera.add(this.mesh);
	}

	update(dt, on) {
		this.mesh.visible = on;
		this.time.value += dt;
	}
}
