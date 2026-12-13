// What the game's modules need to run in Node: 'three' (the page's import
// map supplies it there) is three.js's core, and assets are read from disk,
// images decoded with pngjs. Import this before them: the server and the
// tests load them afterwards (with import()).
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { PNG } from 'pngjs';
import { setAssetReader } from '../public/src/data.js';

const three = new URL('../public/lib/three.core.js', import.meta.url).href;
registerHooks({ resolve: (spec, ctx, next) => spec === 'three' ? { url: three, shortCircuit: true } : next(spec, ctx) });
const { setImageLoader } = await import('../public/src/textures.js'); // (it imports three)

setAssetReader(async (path, as) => {
	const file = new URL(`../public/assets/${path}`, import.meta.url);
	if (!fs.existsSync(file)) return null;
	const buf = await fs.promises.readFile(file);
	return as === 'json' ? JSON.parse(buf) : as === 'text' ? buf.toString('utf8') : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

// (url: assets/..., as the page asks for it.)
setImageLoader(async url => {
	const png = PNG.sync.read(await fs.promises.readFile(new URL(`../public/${url}`, import.meta.url)));
	return { width: png.width, height: png.height, data: png.data };
});
