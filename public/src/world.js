// Turns level data into render meshes + collision. Walls are lit by the
// level's lights (lights.js), and by their own per-corner light values
// (in their vertex colours).
import * as THREE from 'three';
import { levelCollision } from './collision.js';
import { faceNormal } from './levelutil.js';
import { lightShader, mapLight } from './lights.js';

const AMBIENT = 0.07;
const GLOW = 0.6; // how much a texture that gives off full light blooms

// `named` maps level texture names (e.g. rock001) to textures loaded from
// files. A wall whose texture has no file is drawn in plain grey.
// Set on walls beforehand (data.js): glow and overlayGlow, the light their
// textures give off (drawn at least that bright); destroy, an overlay that
// can be shot out: the wall gets a mesh of its own (wall.mesh); damage,
// what touching it does (lava; collision.damageOf).
// `collision`: the level's (levelCollision), if it has one already.
export function buildWorld(level, named = new Map(), collision = levelCollision(level)) {
	// One mesh per texture and overlay (and kind: light panels and the exit
	// are drawn unlit). Light panels' corners take full light, the exit's none.
	const groups = new Map();
	for (const w of level.walls) {
		const map = named.get(w.texture) || null, ovl = (w.overlay && named.get(w.overlay)) || null;
		// Its own mesh: walleffects.js changes a destroyable overlay, and a
		// wall with an alternate material swaps the mesh's (the page, on
		// reconciliation, by w.shownTexture).
		const own = (ovl && w.destroy) || w.alt;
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
		if (g.wall?.alt) { // (the alternate keeps the primary's glow)
			g.wall.primaryMaterial = g.material;
			g.wall.altMaterial = levelMaterial(named.get(g.wall.alt.m) || null, (g.wall.overlay && named.get(g.wall.overlay)) || null,
				{ glow: g.wall.glow, ovlGlow: g.wall.overlayGlow, unlit: g.wall.material !== 'wall' });
		}
		meshes.add(mesh);
	}
	return { meshes, collision };
}

// The vertex colour for the level's own light, `light`, at a corner.
export function bakedLight(light) { const L = light + AMBIENT * 0.5; return [L, L, L * 1.05]; }

// One mesh of the quads of walls or door sides `list`: their corners, UVs
// (and the overlay's own, ovlUvs), segment, the level's own light at their
// corners (`flat`: this, at every corner; `fill`: its lights', where a quad
// has no place in the light map: rock.js) and their place in the light map
// (`lm`: lights.js).
export function quadMesh(list, material, flat = null) {
	const pos = [], nrm = [], face = [], uv = [], ovlUv = [], col = [], seg = [], lm = [], idx = [];
	for (const [w, of, at] of list.flatMap(of => (of.patch ?? [of]).map((w, at) => [w, of, at]))) { // (deformed: noise.js)
		const n = w.face ?? faceNormal(w.corners), base = pos.length / 3, across = Math.sqrt(of.patch?.length ?? 1), m = of.lm ?? [0, 0, 0, 0];
		for (let i = 0; i < 4; i++) {
			// Level texture coordinates. Their V runs down the image (v = 0 is
			// the top row) but three.js flips images on load (flipY), putting
			// v = 0 at the bottom, so convert. Untextured sides have none.
			const t = w.uvs ? w.uvs[i] : [0, 0], [ou, ov] = w.ovlUvs ? w.ovlUvs[i] : t;
			const light = w.light ? w.light[i] : 0;
			pos.push(...w.corners[i]); nrm.push(...w.normals?.[i] ?? n); face.push(...n); uv.push(t[0], 1 - t[1]); ovlUv.push(ou, 1 - ov);
			col.push(...flat === null ? bakedLight(light).map((x, j) => x + (w.fill?.[i]?.[j] ?? 0)) : [flat, flat, flat]);
			seg.push(of.segment ?? 0);
			lm.push(m[0] + m[2] * (at % across + (i === 1 || i === 2)) / across, m[1] + m[3] * (Math.floor(at / across) + (i > 1)) / across);
		}
		idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
	}
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
	geo.setAttribute('face', new THREE.Float32BufferAttribute(face, 3));
	geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
	geo.setAttribute('ovlUv', new THREE.Float32BufferAttribute(ovlUv, 2));
	geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
	geo.setAttribute('seg', new THREE.Float32BufferAttribute(seg, 1));
	geo.setAttribute('lm', new THREE.Float32BufferAttribute(lm, 2));
	geo.setIndex(idx);
	geo.computeBoundingSphere();
	const mesh = new THREE.Mesh(geo, material);
	mesh.matrixAutoUpdate = false;
	return mesh;
}

// The walls' and doors' material: Lambert, with the vertex colour *added* as
// light instead of multiplied into the albedo, so the lights (the
// headlight; the level's, explosions, shots and the like: lights.js) light dark
// corners properly. One shader for all; what differs is in uniforms
// (material.userData.u, so they can change: doors.js, walleffects.js):
//   ovlMap, hasOvl  the overlay, blended over the texture by its alpha in
//                   the same pass
//   holes           (doors) the overlay's alpha is read as exact codes
//                   instead: over half solid, 1 (supertransparent images
//                   only; see toTexture) a hole through both, and so are
//                   see-through texels of the texture itself (tmap1 doors)
//   glow, ovlGlow   the light the texture and the overlay give off
//                   (gamedata.json lighting): lit at least this much
//   unlit           (light panels, the exit) the texture as it is, times the
//                   vertex colour; its overlay is lit as usual
// All of the level's own light (the corners' and glow) is scaled by mapLight (lights.js).
export function levelMaterial(map, ovl = null, { glow = 0, ovlGlow = 0, holes = false, unlit = false } = {}) {
	const m = new THREE.MeshLambertMaterial({ map: map || untextured(), normalMap: map?.userData.normalMap ?? null, vertexColors: true });
	const u = m.userData.u = {
		ovlMap: { value: ovl }, hasOvl: { value: !!ovl }, holes: { value: holes }, unlit: { value: unlit },
		glow: { value: Math.min(1, glow || 0) }, ovlGlow: { value: Math.min(1, ovlGlow || 0) },
	};
	m.onBeforeCompile = shader => {
		Object.assign(shader.uniforms, u);
		shader.vertexShader = shader.vertexShader
			.replace('#include <uv_pars_vertex>', '#include <uv_pars_vertex>\nattribute vec2 ovlUv;\nvarying vec2 vOvlUv;')
			.replace('#include <uv_vertex>', '#include <uv_vertex>\nvOvlUv = ovlUv;');
		shader.fragmentShader = shader.fragmentShader
			.replace('#include <map_pars_fragment>', `#include <map_pars_fragment>
uniform sampler2D ovlMap;
uniform bool hasOvl, holes, unlit;
uniform float glow, ovlGlow;
varying vec2 vOvlUv;`)
			.replace('#include <map_fragment>', `
	vec4 texel = texture2D( map, vMapUv );
	float ovlA = 0.0;
	if ( hasOvl ) {
		vec4 o = texture2D( ovlMap, vOvlUv );
		if ( !holes ) ovlA = o.a;
		else if ( o.a > 0.5 ) ovlA = 1.0;
		else if ( o.a > 0.5 / 255.0 ) discard; // a hole
		texel = vec4( mix( texel.rgb, o.rgb, ovlA ), max( texel.a, ovlA ) );
	}
	if ( holes && texel.a < 0.5 ) discard;
	diffuseColor *= vec4( texel.rgb, 1.0 );`)
			.replace('#include <color_fragment>', '')
			// (the wall's bumps don't show through its overlay)
			.replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n#ifdef USE_NORMALMAP\nnormal = normalize( mix( normal, nonPerturbedNormal, ovlA ) );\n#endif\n')
			// The headlight's highlight, by the normal map's alpha (255 matte, less
			// is shinier: stronger and sharper). Not the moving lights': theirs
			// would slide over the walls. (directLight: the headlight, the only one.)
			// SHINY (decals.js), how strong: by the colour's own alpha instead.
			.replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
	#if defined( USE_NORMALMAP ) || defined( SHINY )
		#ifdef SHINY
			float shine = 1.0 - diffuseColor.a * texel.a;
		#else
			float shine = 1.0 - texture2D( normalMap, vNormalMapUv ).a;
			#define SHINY 0.125
		#endif
		float facing = saturate( dot( normal, normalize( directLight.direction + geometryViewDir ) ) );
		reflectedLight.directSpecular += directLight.color * ( SHINY * shine * pow( facing, 8.0 + 40.0 * shine ) * ( 1.0 - ovlA ) );
	#endif`)
			.replace('vec3 outgoingLight = reflectedLight.directDiffuse', 'vec3 outgoingLight = reflectedLight.directSpecular + reflectedLight.directDiffuse')
			.replace('#include <aomap_fragment>', `
	reflectedLight.indirectDiffuse += max( vColor.rgb + ownLight(), vec3( mix( glow, ovlGlow, ovlA ) ) ) * mapLight * diffuseColor.rgb;
	if ( unlit ) {
		reflectedLight.directDiffuse *= ovlA;
		reflectedLight.indirectDiffuse = mix( diffuseColor.rgb * vColor.rgb * mapLight, reflectedLight.indirectDiffuse, ovlA );
	}
	#include <aomap_fragment>`)
			// Its bloom (bloom.js), in the alpha: the bright parts of a texture that gives off light.
			.replace('#include <fog_fragment>', `#include <fog_fragment>
	float shines = mix( unlit ? max( vColor.r, glow ) : glow, ovlGlow, ovlA ) * mapLight;
	gl_FragColor.a = 1.0 + ${GLOW.toFixed(2)} * shines * smoothstep( 0.35, 0.9, max( max( texel.r, texel.g ), texel.b ) );
	#ifdef USE_FOG
		gl_FragColor.a -= ( gl_FragColor.a - 1.0 ) * fogFactor;
	#endif`);
		lightShader(shader); // the level's lights (ownLight), and explosions, shots, flares and glowing objects per pixel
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
