// Minimal glTF 2.0 reader for the robot models in assets/models/: JSON
// .gltf files with embedded (data:) or relative buffers, triangle
// primitives (indexed or not), nodes with translation/rotation/scale and
// children, and materials with a base colour texture or factor. Materials
// become Lambert (lit by the headlight and ambient like the other robots);
// textures use nearest filtering when the file asks for it. Read the way
// data.js reads assets; where there's no page to draw on (a server), the
// textures are left out.
import * as THREE from 'three';
import { ASSETS, readAsset } from './data.js';

const TYPES = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const ATTRS = { POSITION: 'position', NORMAL: 'normal', TEXCOORD_0: 'uv' };

// The file at `path` under assets/ (models/model_05.gltf): resolves to a
// THREE.Group holding the default scene.
export async function loadGltf(path) {
	const g = await readAsset(path, 'json');
	if (!g) throw new Error(`${ASSETS}${path}: not found`);
	// (A file a uri names, under assets/; data: uris are fetched as they are.)
	const at = uri => new URL(uri, `http://assets/${path}`).pathname.slice(1);

	const buffers = await Promise.all((g.buffers || []).map(async b => {
		const bytes = b.uri.startsWith('data:') ? await (await fetch(b.uri)).arrayBuffer() : await readAsset(at(b.uri), 'bytes');
		if (!bytes) throw new Error(`${path}: buffer ${b.uri.slice(0, 40)} not found`);
		return bytes;
	}));

	const accessor = i => {
		const a = g.accessors[i], v = g.bufferViews[a.bufferView];
		const T = TYPES[a.componentType], n = SIZES[a.type];
		if (v.byteStride && v.byteStride !== n * T.BYTES_PER_ELEMENT) throw new Error(`${path}: interleaved buffers are not supported`);
		const data = new T(buffers[v.buffer], (v.byteOffset || 0) + (a.byteOffset || 0), a.count * n);
		return { data, n };
	};

	const textures = typeof document === 'undefined' ? [] : (g.textures || []).map(t => {
		const img = g.images[t.source];
		const tex = new THREE.TextureLoader().load(ASSETS + at(img.uri));
		tex.flipY = false; // glTF UVs start at the image's top-left
		tex.colorSpace = THREE.SRGBColorSpace;
		tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
		const s = g.samplers?.[t.sampler];
		if (s?.magFilter === 9728) tex.magFilter = THREE.NearestFilter;
		if (s?.minFilter === 9728) { tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false; }
		return tex;
	});

	const materials = (g.materials || []).map(m => {
		const pbr = m.pbrMetallicRoughness || {};
		const mat = new THREE.MeshLambertMaterial({ name: m.name || '' });
		if (pbr.baseColorTexture) mat.map = textures[pbr.baseColorTexture.index];
		if (pbr.baseColorFactor) mat.color.setRGB(...pbr.baseColorFactor.slice(0, 3)); // linear, as glTF stores it
		mat.userData.alpha = pbr.baseColorFactor?.[3] ?? 1; // (decals.js: how matte)
		if (m.alphaMode === 'MASK') mat.alphaTest = m.alphaCutoff ?? 0.5;
		if (m.doubleSided) mat.side = THREE.DoubleSide;
		return mat;
	});
	const fallback = new THREE.MeshLambertMaterial({ color: 0x888888 });

	const meshes = (g.meshes || []).map(m => m.primitives.map(p => {
		if ((p.mode ?? 4) !== 4) return null; // triangles only
		const geo = new THREE.BufferGeometry();
		for (const [k, name] of Object.entries(ATTRS)) {
			if (p.attributes[k] === undefined) continue;
			const { data, n } = accessor(p.attributes[k]);
			geo.setAttribute(name, new THREE.BufferAttribute(data, n));
		}
		if (p.indices !== undefined) geo.setIndex(new THREE.BufferAttribute(accessor(p.indices).data, 1));
		if (!geo.attributes.normal) geo.computeVertexNormals();
		geo.computeBoundingSphere();
		return new THREE.Mesh(geo, materials[p.material] || fallback);
	}).filter(Boolean));

	const node = i => {
		const n = g.nodes[i], o = new THREE.Group();
		o.name = n.name || '';
		if (n.matrix) new THREE.Matrix4().fromArray(n.matrix).decompose(o.position, o.quaternion, o.scale);
		if (n.translation) o.position.fromArray(n.translation);
		if (n.rotation) o.quaternion.fromArray(n.rotation);
		if (n.scale) o.scale.fromArray(n.scale);
		if (n.mesh !== undefined) for (const m of meshes[n.mesh]) o.add(m.clone());
		for (const c of n.children || []) o.add(node(c));
		return o;
	};
	const root = new THREE.Group();
	const scene = g.scenes?.[g.scene ?? 0];
	for (const i of scene?.nodes || []) root.add(node(i));
	return root;
}
