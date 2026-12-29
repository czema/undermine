// Bloom: light spilling over from what glows. The scene is drawn off screen
// with each pixel's glow in its alpha, over 1 (1: none), then what glows is
// blurred at several sizes and added to the picture.
// What glows: anything drawn with additive blending, by its alpha; materials
// given to glows(); and the level's light-giving textures (world.js).
import * as THREE from 'three';

const STRENGTH = 1.1; // how bright the spill is (while playing: game.bloom.strength.value)
const SPREAD = 0.85; // each wider blur's brightness, of the one before
const SIZES = 5; // blurs, each half the size of the one before; the first is a quarter of the screen's

// Material `m` made to glow, by `glow` (0 to 1). It looks the same otherwise.
export function glows(m, glow = 1) {
	return Object.assign(m, {
		blending: THREE.CustomBlending,
		blendSrc: m.transparent ? THREE.SrcAlphaFactor : THREE.OneFactor, blendDst: m.transparent ? THREE.OneMinusSrcAlphaFactor : THREE.ZeroFactor,
		blendSrcAlpha: THREE.ConstantAlphaFactor, blendDstAlpha: THREE.OneFactor, blendAlpha: glow,
	});
}

export class Bloom {
	constructor(renderer) {
		this.renderer = renderer;
		// Colours are kept as the screen has them, so fog and see-through things
		// blend as they do on it, with the same shaders: what three.js does for a
		// target marked as a headset's.
		this.scene = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, colorSpace: THREE.SRGBColorSpace }); // (no samples: smoother edges weren't worth their cost)
		this.scene.isXRRenderTarget = true;
		this.blurs = Array.from({ length: SIZES }, () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }));
		this.size = new THREE.Vector2();
		this.strength = { value: STRENGTH };
		const pass = (fragment, more) => new THREE.ShaderMaterial({
			uniforms: { from: { value: null }, texel: { value: new THREE.Vector2() }, blur: { value: null }, strength: this.strength },
			vertexShader: 'varying vec2 at;\nvoid main() { at = position.xy * 0.5 + 0.5; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
			fragmentShader: `uniform sampler2D from, blur;\nuniform vec2 texel;\nuniform float strength;\nvarying vec2 at;\nvec4 tap( float x, float y ) { return texture2D( from, at + vec2( x, y ) * texel ); }\n${fragment}`,
			depthTest: false, depthWrite: false, blending: THREE.NoBlending, ...more,
		});
		this.pick = pass(`vec3 lit( vec4 c ) { return clamp( c.rgb, 0.0, 1.0 ) * clamp( c.a - 1.0, 0.0, 1.5 ); }
void main() { gl_FragColor = vec4( 0.25 * ( lit( tap( -1.0, -1.0 ) ) + lit( tap( 1.0, -1.0 ) ) + lit( tap( -1.0, 1.0 ) ) + lit( tap( 1.0, 1.0 ) ) ), 1.0 ); }`);
		this.down = pass(`void main() { gl_FragColor = 0.5 * tap( 0.0, 0.0 ) + 0.125 * ( tap( -1.0, -1.0 ) + tap( 1.0, -1.0 ) + tap( -1.0, 1.0 ) + tap( 1.0, 1.0 ) ); }`);
		// (Added to the blur before: SPREAD.)
		this.up = pass(`void main() { gl_FragColor = vec4( ${SPREAD.toFixed(2)} * ( 0.25 * tap( 0.0, 0.0 ) + 0.125 * ( tap( -1.0, 0.0 ) + tap( 1.0, 0.0 ) + tap( 0.0, -1.0 ) + tap( 0.0, 1.0 ) )
	+ 0.0625 * ( tap( -1.0, -1.0 ) + tap( 1.0, -1.0 ) + tap( -1.0, 1.0 ) + tap( 1.0, 1.0 ) ) ).rgb, 1.0 ); }`, { blending: THREE.AdditiveBlending, transparent: true });
		// (Added as light on light: it never goes past white.)
		this.show = pass(`void main() {
	vec3 c = clamp( tap( 0.0, 0.0 ).rgb, 0.0, 1.0 ), b = clamp( texture2D( blur, at ).rgb * strength, 0.0, 1.0 );
	gl_FragColor = vec4( c + b - c * b, 1.0 );
}`);
		this.quad = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)));
		this.quad.frustumCulled = false;
		this.stage = new THREE.Scene().add(this.quad);
		this.eye = new THREE.Camera();
	}

	render(scene, camera) {
		const r = this.renderer, { x, y } = r.getDrawingBufferSize(this.size), b = this.blurs;
		if (this.scene.width !== x || this.scene.height !== y) {
			this.scene.setSize(x, y);
			b.forEach((t, i) => t.setSize(Math.max(1, x >> i + 2), Math.max(1, y >> i + 2)));
		}
		r.setRenderTarget(this.scene);
		r.render(scene, camera);
		const auto = r.autoClear;
		r.autoClear = false;
		this._pass(this.pick, this.scene, b[0]);
		for (let i = 1; i < SIZES; i++) this._pass(this.down, b[i - 1], b[i]);
		for (let i = SIZES - 1; i > 0; i--) this._pass(this.up, b[i], b[i - 1]);
		this.show.uniforms.blur.value = b[0].texture;
		this._pass(this.show, this.scene, null);
		r.autoClear = auto;
	}

	_pass(material, from, to) {
		material.uniforms.from.value = from.texture;
		material.uniforms.texel.value.set(1 / from.width, 1 / from.height);
		this.quad.material = material;
		this.renderer.setRenderTarget(to);
		this.renderer.render(this.stage, this.eye);
	}

}
