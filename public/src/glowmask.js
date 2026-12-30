// Robots' lights: a texture's glow mask (<name>_e.png, robots.js GLOW_MASKS)
// says which of its pixels may be (white: glows, grey: less); of those, the
// ones that aren't black do. So one mask, white all over a strip of moving
// light, does for all of an animation's frames. They're at full brightness,
// in bloom (bloom.js), and fog hides little of them.
import * as THREE from 'three';
import { ASSETS } from './data.js';

const THROUGH = 0.85; // how much of the fog they get through
const BLOOM = 2; // how much they spill over (1: as a shot does; they're so small that it hardly showed)

const masks = new Map(); // texture name -> its mask

// (A class, so clones, of which each robot has its own, keep the mask and shader.)
export class MaskedMaterial extends THREE.MeshLambertMaterial {
	// Material `m` (gltf.js's), with its texture's mask.
	static from(m) {
		if (!masks.has(m.name)) {
			const t = new THREE.TextureLoader().load(`${ASSETS}textures/${m.name}_e.png`);
			for (const k of ['flipY', 'wrapS', 'wrapT', 'magFilter', 'minFilter', 'generateMipmaps']) t[k] = m.map[k];
			masks.set(m.name, t);
		}
		const out = new MaskedMaterial();
		THREE.MeshLambertMaterial.prototype.copy.call(out, m);
		out.mask = masks.get(m.name);
		return out;
	}

	copy(m) {
		super.copy(m);
		this.mask = m.mask;
		return this;
	}

	onBeforeCompile(shader) {
		shader.uniforms.mask = { value: this.mask };
		shader.fragmentShader = shader.fragmentShader
			.replace('#include <map_pars_fragment>', '#include <map_pars_fragment>\nuniform sampler2D mask;')
			.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
	float light = texture2D( mask, vMapUv ).r * smoothstep( 0.0, 0.1, max( max( diffuseColor.r, diffuseColor.g ), diffuseColor.b ) );
	totalEmissiveRadiance = max( totalEmissiveRadiance, diffuseColor.rgb * light );`)
			.replace('#include <fog_fragment>', `vec3 clear = gl_FragColor.rgb;
	#include <fog_fragment>
	gl_FragColor.rgb = mix( gl_FragColor.rgb, clear, light * ${THROUGH.toFixed(2)} );
	#ifdef OPAQUE // (alpha under 1 is bloom's; a cloaking boss's is how see-through it is)
		gl_FragColor.a = 1.0 - ${BLOOM.toFixed(2)} * light;
	#endif`);
	}
}
