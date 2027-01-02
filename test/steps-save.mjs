// The full session save and restore, live: accept the job on demo01, F2,
// ride to demo02, F3 — back on demo01 with the offer accepted and the
// other region's state intact.
export default async function ({ evaluate, shot, sleep }) {
	const until = async (expr, s = 120) => { for (let i = 0; i < s && await evaluate(expr) !== true; i++) await sleep(500); return evaluate(expr); };
	const key = code => evaluate(`(dispatchEvent(new KeyboardEvent('keydown', { code: '${code}' })), dispatchEvent(new KeyboardEvent('keyup', { code: '${code}' })), true)`);
	const tp = (x, y, z) => evaluate(`(game.player.position.set(${x}, ${y}, ${z}), game.player.velocity.set(0, 0, 0), true)`);
	if (await until(`!!window.game && game.state === 'intro'`) !== true) { console.log('NO INTRO'); return; }
	await evaluate(`localStorage.removeItem('undermine-save')`);
	await evaluate(`game.start('undermine/demo01')`);
	if (await until(`game.state === 'playing'`) !== true) { console.log('NOT PLAYING'); return; }
	await sleep(1000);

	// Take the job, hurt a robot in demo01 for region state, then save.
	await evaluate(`(o => game.room.gameplay.run(o.options[0].selected, { event: 'OptionSelected', player: 0, ship: game.player }))(game.room.campaign.messages.job_offer)`);
	await evaluate(`(e => e && (e.hp = 5))(game.room.enemies.list.find(e => e.robotId === 4))`);
	await key('F2');
	await sleep(500);
	console.log('saved', await evaluate(`!!localStorage.getItem('undermine-save')`));

	// Ride to the cave, then restore.
	const pad = await evaluate(`game.room.level.segments.findIndex(s => s.transport)`);
	const padC = await evaluate(`game.room.level.segments[${pad}].center`);
	await tp(padC[0], padC[1], padC[2]);
	await sleep(800);
	await evaluate(`document.getElementById('transportGo').click()`);
	if (await until(`game.state === 'playing' && game.room.name === 'undermine/demo02'`) !== true) { console.log('RIDE FAILED'); return; }
	await key('F3');
	if (await until(`game.state === 'playing' && game.room.name === 'undermine/demo01'`, 60) !== true) {
		console.log('RESTORE FAILED:', await evaluate('game.state'), await evaluate('game.room?.name')); await shot('f3-fail.png'); return;
	}
	await sleep(800);
	console.log('restored to', await evaluate('game.room.name'),
		'offer', await evaluate(`game.room.gameplay.get('offer', 0)`),
		'hurt robot back', await evaluate(`game.room.enemies.list.find(e => e.robotId === 4)?.hp`) === 5,
		'alive', await evaluate('game.player.alive'));
	await shot('f3-restored.png');
}
