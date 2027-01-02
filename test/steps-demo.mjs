// Live check of the demo campaign: demo01 loads standalone, the terminal
// sheet offers the job, the gate switch starts the override and the field
// drops, the pad rides to demo02 and back (state kept), and the save
// station writes a save that carries the session.
export default async function ({ evaluate, shot, sleep }) {
	const until = async (expr, s = 120) => { for (let i = 0; i < s && await evaluate(expr) !== true; i++) await sleep(500); return evaluate(expr); };
	const key = code => evaluate(`(dispatchEvent(new KeyboardEvent('keydown', { code: '${code}' })), dispatchEvent(new KeyboardEvent('keyup', { code: '${code}' })), true)`);
	const tp = (x, y, z) => evaluate(`(game.player.position.set(${x}, ${y}, ${z}), game.player.velocity.set(0, 0, 0), true)`);
	const objAt = type => evaluate(`(o => o && [o.position.x, o.position.y, o.position.z])(game.room.objects.list.find(o => o.type === '${type}'))`);
	if (await until(`!!window.game && game.state === 'intro'`) !== true) { console.log('NO INTRO:', await evaluate('window.game?.state')); return; }
	await evaluate(`game.start('undermine/demo01')`);
	if (await until(`game.state === 'playing'`) !== true) { console.log('NOT PLAYING:', await evaluate('game.state')); await shot('demo-fail.png'); return; }
	await sleep(1500);
	console.log('region', await evaluate('game.room.name'), 'campaign', await evaluate('game.room.campaign?.id'),
		'objects', await evaluate('game.room.objects.list.length'));
	await shot('demo-start.png');

	// Any thing can be marked on the map and removed: a robot.
	await evaluate(`window.bot = game.room.enemies.list[0].entity, game.room.gameplay.run([[{ do: 'mark', object: bot }]], { event: 'Test', player: game.player.id, ship: game.player }), dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab' })), dispatchEvent(new KeyboardEvent('keyup', { code: 'Tab' }))`);
	await sleep(500);
	await shot('demo-marked.png');
	await evaluate(`dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab' })), dispatchEvent(new KeyboardEvent('keyup', { code: 'Tab' })), game.room.gameplay.run([[{ do: 'remove', object: bot }]], { event: 'Test', player: null })`);
	await sleep(300);
	console.log('robot removed', await evaluate(`!game.room.enemies.list.some(e => e.entity === bot) && !game.room.enemies.debris.length`));

	// The public terminal by the start: contact opens the sheet, ACCEPT takes
	// the job (and pauses nothing: the clock keeps running beneath).
	const term = await objAt('terminal');
	await tp(term[0], term[1], term[2] - 4);
	await sleep(800);
	console.log('terminal open', await evaluate(`!document.getElementById('terminal').hidden`),
		'options', await evaluate(`document.querySelectorAll('#terminalList button').length`));
	await shot('demo-terminal.png');
	await evaluate(`[...document.querySelectorAll('#terminalList button')].find(b => b.textContent.includes('ACCEPT'))?.click()`);
	await sleep(300);
	console.log('offer accepted', await evaluate(`game.room.gameplay.get('offer', 0)`) === 'accepted',
		'job taken', await evaluate(`game.room.gameplay.get('security_job', 0)`) === true);
	await key('Escape');
	await sleep(400);

	// The gate switch: a hit starts the 30 s override; the held forcefield
	// reconciles open within a tick or two.
	console.log('field before', await evaluate(`game.room.doors.list.find(d => d.def.type === 'forcefield').state`));
	await evaluate(`(o => (o.damage(10, null, null, game.player), true))(game.room.objects.list.find(o => o.type === 'gate_switch'))`);
	await sleep(600);
	console.log('override running', await evaluate(`game.room.gameplay.eval([{ timer: 'gate_override', active: true }])`),
		'field now', await evaluate(`game.room.doors.list.find(d => d.def.type === 'forcefield').state`));
	const gs = await objAt('gate_switch');
	await tp(gs[0], gs[1], gs[2] - 6);
	await sleep(400);
	await shot('demo-gate.png');

	// The pad: standing on it prompts, and the ride lands in demo02.
	const pad = await evaluate(`game.room.level.segments.findIndex(s => s.transport)`);
	const padC = await evaluate(`game.room.level.segments[${pad}].center`);
	await tp(padC[0], padC[1], padC[2]);
	await sleep(800);
	console.log('transport prompt', await evaluate(`!document.getElementById('transport').hidden`),
		'label', await evaluate(`document.getElementById('transport').textContent.replace(/\\s+/g, ' ').trim().slice(0, 60)`));
	await shot('demo-transport.png');
	await evaluate(`document.getElementById('transportGo').click()`);
	if (await until(`game.state === 'playing' && game.room.name === 'undermine/demo02'`) !== true) {
		console.log('RIDE FAILED:', await evaluate('game.state'), await evaluate('game.room?.name')); await shot('demo-ride-fail.png'); return;
	}
	await sleep(1000);
	console.log('arrived', await evaluate('game.room.name'),
		'no re-prompt', await evaluate(`document.getElementById('transport').hidden`),
		'robots', await evaluate('game.room.enemies?.list?.length ?? game.enemies?.list?.length'));
	await shot('demo-cave.png');
	// Arriving, the ship faces the segment's opening: how far off it is (1: straight at it).
	const facing = () => evaluate(`(() => { const p = game.player, sg = game.level.segments[p.segment], n = sg.neighbors.map((n, k) => n >= 0 ? k : -1).filter(k => k >= 0);
		const f = p.forward(p.position.clone()); return n.map(k => { const c = [0, 1, 2].map(i => sg.sideCorners[k].reduce((s, q) => s + q[i], 0) / 4 - p.position.getComponent(i)); return (c[0] * f.x + c[1] * f.y + c[2] * f.z) / Math.hypot(...c); }).map(v => v.toFixed(2)).join(); })()`);
	console.log('facing the opening (1)', await facing());

	// And back: step off, step on, ride home; the region kept its state and
	// the personal offer survived the travel.
	const pad2 = await evaluate(`game.room.level.segments.findIndex(s => s.transport)`);
	const pad2C = await evaluate(`game.room.level.segments[${pad2}].center`);
	const off = await evaluate(`(l => l.segments[l.segments.findIndex((s, i) => i !== ${pad2})].center)(game.room.level)`);
	await tp(off[0], off[1], off[2]);
	await sleep(500);
	await tp(pad2C[0], pad2C[1], pad2C[2]);
	await sleep(800);
	console.log('return prompt', await evaluate(`!document.getElementById('transport').hidden`));
	await evaluate(`document.getElementById('transportGo').click()`);
	if (await until(`game.state === 'playing' && game.room.name === 'undermine/demo01'`) !== true) {
		console.log('RETURN FAILED:', await evaluate('game.state'), await evaluate('game.room?.name')); return;
	}
	await sleep(800);
	console.log('facing the opening (1)', await facing());
	await shot('demo-return.png');
	console.log('back home', await evaluate('game.room.name'),
		'core still waiting', await evaluate(`!!game.room.objects.list.find(o => o.type === 'core')`),
		'offer still accepted', await evaluate(`game.room.gameplay.get('offer', 0)`) === 'accepted',
		'override still ticking or lapsed cleanly', await evaluate(`game.room.gameplay.eval([{ timer: 'gate_override', active: true }])`));

	// The save station: a bump writes the save, session and all.
	await evaluate(`localStorage.removeItem('undermine-save')`);
	const sv = await objAt('save_station');
	await tp(sv[0], sv[1], sv[2] - 4);
	await sleep(1500);
	console.log('saved', await evaluate(`(t => t ? { session: !!JSON.parse(t).session, level: JSON.parse(t).level } : null)(localStorage.getItem('undermine-save'))`));
	console.log('state', await evaluate('game.state'), 'alive', await evaluate('game.player.alive'));
	await shot('demo-final.png');
}
