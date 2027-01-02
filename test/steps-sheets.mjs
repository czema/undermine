// Live check of the campaign UI: the game plays, the automap no longer
// pauses solo play, the inbox and inventory sheets open over the running
// game, and a click on an inventory row drops one item.
export default async function ({ evaluate, shot, sleep, send }) {
	const until = async (expr, s = 120) => { for (let i = 0; i < s && await evaluate(expr) !== true; i++) await sleep(500); return evaluate(expr); };
	const key = code => evaluate(`(dispatchEvent(new KeyboardEvent('keydown', { code: '${code}' })), dispatchEvent(new KeyboardEvent('keyup', { code: '${code}' })), true)`);
	if (await until(`!!window.game && game.state === 'intro'`) !== true) { console.log('NO INTRO:', await evaluate('window.game?.state')); return; }
	await evaluate('game.start()');
	if (await until(`game.state === 'playing'`) !== true) { console.log('NOT PLAYING:', await evaluate('game.state')); await shot('v3-fail.png'); return; }
	await sleep(2000);

	// The automap leaves the simulation running now.
	await key('Tab');
	await sleep(400);
	console.log('automap open', await evaluate(`document.body.classList.contains('automap')`));
	const t0 = await evaluate('game.room.gameplay.clock');
	await sleep(1200);
	const t1 = await evaluate('game.room.gameplay.clock');
	console.log('clock runs under the map', t1 > t0, (t1 - t0).toFixed(2));
	await key('Tab');
	await sleep(300);

	// The inbox sheet (M), empty, over the running game.
	await key('KeyM');
	await sleep(300);
	console.log('inbox open', await evaluate(`!document.getElementById('inbox').hidden`),
		'text', await evaluate(`document.getElementById('inboxList').textContent`));
	const t2 = await evaluate('game.room.gameplay.clock');
	await sleep(800);
	console.log('clock runs under the inbox', await evaluate('game.room.gameplay.clock') > t2);
	await key('Escape');
	await sleep(300);
	console.log('inbox closed', await evaluate(`document.getElementById('inbox').hidden`));

	// The inventory sheet (V): the classic loadout's rows; a click drops one
	// concussion missile into the mine.
	await key('KeyV');
	await sleep(300);
	console.log('inventory open', await evaluate(`!document.getElementById('invPanel').hidden`),
		'rows', await evaluate(`document.querySelectorAll('#invList .item').length`));
	await shot('v3-inventory.png');
	const missiles = await evaluate('game.player.secondary[0]');
	const picks = await evaluate('game.pickups.list.length');
	await evaluate(`[...document.querySelectorAll('#invList .item')].find(r => r.textContent.includes('CONCUSSION')).click()`);
	await sleep(300);
	console.log('dropped one', await evaluate('game.player.secondary[0]') === missiles - 1,
		'as a pickup', await evaluate('game.pickups.list.length') === picks + 1);
	await key('Escape');
	await sleep(300);

	// The same with real input, the mouse held: Esc puts a sheet away and
	// flies on, not to the pause screen; so does a click beside it.
	const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
	const click = async (x, y) => { await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await sleep(600); };
	const press = async (code, k, n) => { for (const type of ['keyDown', 'keyUp']) { await send('Input.dispatchKeyEvent', { type, code, key: k, windowsVirtualKeyCode: n }); await sleep(150); } await sleep(600); };
	const now = () => evaluate(`game.state + ' locked ' + !!document.pointerLockElement + ' sheets ' + document.querySelectorAll('.sheet:not([hidden])').length`);
	await click(500, 300);
	console.log('flying:', await now());
	await press('KeyM', 'm', 77);
	console.log('inbox up:', await now());
	await press('Escape', 'Escape', 27);
	console.log('after Esc:', await now());
	await press('KeyM', 'm', 77);
	await click(500, 130);
	console.log('after a click in it:', await now());
	await click(20, 600);
	console.log('after a click beside it:', await now());

	// Still flying.
	console.log('state', await evaluate('game.state'), 'alive', await evaluate('game.player.alive'));
	await shot('v3-live.png');
}
