// What the game's modules need to run in Node: 'three' (the page's import
// map supplies it there) is three.js's core, and assets are read from disk.
// Import this before them: the server and the tests load them afterwards
// (with import()).
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { setAssetReader } from '../src/data.js';

const three = new URL('../lib/three.core.js', import.meta.url).href;
registerHooks({ resolve: (spec, ctx, next) => spec === 'three' ? { url: three, shortCircuit: true } : next(spec, ctx) });

setAssetReader(async (path, as) => {
	const file = new URL(`../assets/${path}`, import.meta.url);
	if (!fs.existsSync(file)) return null;
	const buf = await fs.promises.readFile(file);
	return as === 'json' ? JSON.parse(buf) : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});
