// Turns level data into render meshes + collision. Walls are lit by the
// level's own per-corner light values (baked into vertex colours).
import * as THREE from 'three';
import { CollisionWorld } from './collision.js';
import { faceNormal } from './levelutil.js';
import { dynamicLights } from './dynlight.js';

const AMBIENT = 0.07;
// The level's own light (baked, and textures' glow), all of it scaled by
// this: walls' and doors' shaders share the uniform (1: as built; the
// self-destruct dims it, main.js).
export const mapLight = { value: 1 };

// `named` maps level texture names (e.g. rock001) to textures loaded from
// files. A wall whose texture has no file is drawn in plain grey.
// Set on walls beforehand (main.js): glow and overlayGlow, the light their
// textures give off (drawn at least that bright); destroy, an overlay that
// can be shot out: the wall gets a mesh of its own (wall.mesh); damage,
// what touching it does (lava; collision.damageOf).
export function buildWorld(level, named = new Map()) {
	// Triangles 2i and 2i + 1 are level.walls[i]; door triangles follow, and
	// doors.js switches them on and off (door.tris).
	const collision = new CollisionWorld(10);
	for (const w of level.walls) {
		const c = w.corners;
		collision.addTriangle(c[0], c[1], c[2]);
		collision.addTriangle(c[0], c[2], c[3]);
	}
	for (const d of level.doors || []) {
		const c = d.sides[0].corners;
		d.tris = [collision.addTriangle(c[0], c[1], c[2]), collision.addTriangle(c[0], c[2], c[3])];
	}
	collision.build();
	collision.wallOfTri = t => (t >= 0 && t < level.walls.length * 2 ? level.walls[t >> 1] : null);
	// The worst damage of the walls among triangles `tris`, per second of contact.
	collision.damageOf = tris => tris.reduce((worst, t) => Math.max(worst, collision.wallOfTri(t)?.damage || 0), 0);

	// One mesh per texture and overlay (and kind: light panels and the exit
	// are drawn unlit). Light panels' corners take full light, the exit's none.
	const groups = new Map();
	for (const w of level.walls) {
		const map = named.get(w.texture) || null, ovl = (w.overlay && named.get(w.overlay)) || null;
		const own = ovl && w.destroy; // (walleffects.js changes its overlay)
		const key = [w.material, map && w.texture, ovl && w.overlay, own && `${w.segment}:${w.dir}`].join('|');
		let g = groups.get(key);
		if (!g) groups.set(key, g = {
			walls: [], wall: own ? w : null, flat: { light: 1, exit: 0 }[w.material] ?? null,
			material: levelMaterial(map, ovl, { glow: w.glow, ovlGlow: w.overlayGlow, unlit: w.material !== 'wall' }),
		});
		g.walls.push(w);
	}
	const meshes = new THREE.Group();
	for (const g of groups.values()) {
		const mesh = quadMesh(g.walls, g.material, g.flat);
		if (g.wall) g.wall.mesh = mesh;
		meshes.add(mesh);
	}
	return { meshes, collision };
}

// One mesh of the quads of walls or door sides `list`: their corners, UVs
// (and the overlay's, turned by overlayRot) and baked light, the level's
// per-corner light (`flat`: this, at every corner).
export function quadMesh(list, material, flat = null) {
	const pos = [], nrm = [], uv = [], ovlUv = [], col = [], idx = [];
	for (const w of list) {
		const n = faceNormal(w.corners), base = pos.length / 3;
		for (let i = 0; i < 4; i++) {
			// Level texture coordinates. Their V runs down the image (v = 0 is
			// the top row) but three.js flips images on load (flipY), putting
			// v = 0 at the bottom, so convert. Untextured sides have none.
			const t = w.uvs ? w.uvs[i] : [0, 0], [ou, ov] = rotateOverlayUv(t, w.overlayRot);
			const L = flat ?? (w.light ? w.light[i] : 0) + AMBIENT * 0.5;
			pos.push(...w.corners[i]); nrm.push(...n); uv.push(t[0], 1 - t[1]); ovlUv.push(ou, 1 - ov);
			col.push(L, L, flat ?? L * 1.05);
		}
		idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
	}
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
	geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
	geo.setAttribute('ovlUv', new THREE.Float32BufferAttribute(ovlUv, 2));
	geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
	geo.setIndex(idx);
	geo.computeBoundingSphere();
	const mesh = new THREE.Mesh(geo, material);
	mesh.matrixAutoUpdate = false;
	return mesh;
}

// The walls' and doors' material: Lambert, with the vertex colour *added* as
// baked light instead of multiplied into the albedo, so dynamic lights (the
// headlight; explosions, shots and the like: dynlight.js) light dark
// corners properly. One shader for all; what differs is in uniforms
// (material.userData.u, so they can change: doors.js, walleffects.js):
//   ovlMap, hasOvl  the overlay, drawn over the texture (where its alpha is
//                   over half) in the same pass
//   holes           (doors) overlay alpha 1 (supertransparent images only;
//                   see toTexture) is a hole through both, and so are
//                   see-through texels of the texture itself (tmap1 doors)
//   glow, ovlGlow   the light the texture and the overlay give off
//                   (gamedata.json lighting): lit at least this much
//   unlit           (light panels, the exit) the texture as it is, times the
//                   vertex colour; its overlay is lit as usual
// All of the level's own light (baked and glow) is scaled by mapLight.
export function levelMaterial(map, ovl = null, { glow = 0, ovlGlow = 0, holes = false, unlit = false } = {}) {
	const m = new THREE.MeshLambertMaterial({ map: map || untextured(), vertexColors: true });
	const u = m.userData.u = {
		ovlMap: { value: ovl }, hasOvl: { value: !!ovl }, holes: { value: holes }, unlit: { value: unlit },
		glow: { value: Math.min(1, glow || 0) }, ovlGlow: { value: Math.min(1, ovlGlow || 0) },
	};
	m.onBeforeCompile = shader => {
		Object.assign(shader.uniforms, u, { mapLight });
		shader.vertexShader = shader.vertexShader
			.replace('#include <uv_pars_vertex>', '#include <uv_pars_vertex>\nattribute vec2 ovlUv;\nvarying vec2 vOvlUv;')
			.replace('#include <uv_vertex>', '#include <uv_vertex>\nvOvlUv = ovlUv;');
		shader.fragmentShader = shader.fragmentShader
			.replace('#include <map_pars_fragment>', `#include <map_pars_fragment>
uniform sampler2D ovlMap;
uniform bool hasOvl, holes, unlit;
uniform float glow, ovlGlow, mapLight;
varying vec2 vOvlUv;`)
			.replace('#include <map_fragment>', `
	vec4 texel = texture2D( map, vMapUv );
	bool onOvl = false;
	if ( hasOvl ) {
		vec4 o = texture2D( ovlMap, vOvlUv );
		if ( o.a > 0.5 ) { texel = vec4( o.rgb, 1.0 ); onOvl = true; }
		else if ( holes && o.a > 0.5 / 255.0 ) discard; // a hole
	}
	if ( holes && texel.a < 0.5 ) discard;
	diffuseColor *= vec4( texel.rgb, 1.0 );`)
			.replace('#include <color_fragment>', '')
			.replace('#include <aomap_fragment>', `
	reflectedLight.indirectDiffuse += max( vColor.rgb, vec3( onOvl ? ovlGlow : glow ) ) * mapLight * diffuseColor.rgb;
	if ( unlit && !onOvl ) {
		reflectedLight.directDiffuse = vec3( 0.0 );
		reflectedLight.indirectDiffuse = diffuseColor.rgb * vColor.rgb * mapLight;
	}
	#include <aomap_fragment>`);
		dynamicLights(shader); // explosions, shots, flares and glowing objects, per pixel (dynlight.js)
	};
	m.customProgramCacheKey = () => 'level';
	return m;
}

// Walls whose texture has no image file: plain grey.
let grey;
function untextured() {
	if (!grey) {
		grey = new THREE.DataTexture(new Uint8Array([0x6a, 0x6f, 0x78, 255]), 1, 1);
		grey.colorSpace = THREE.SRGBColorSpace;
		grey.needsUpdate = true;
	}
	return grey;
}

// Overlay rotation, in the level's UV space (V down the image): the overlay
// image turned by rot quarter turns, matching how the editor composites it.
export function rotateOverlayUv([u, v], rot) {
	switch (rot & 3) {
		case 1: return [-v, u];
		case 2: return [-u, -v];
		case 3: return [v, -u];
		default: return [u, v];
	}
}
