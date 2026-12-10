// Example steps for cdp.mjs: wait for the title screen, launch, report where the ship is.
export default async function ({ evaluate, shot, sleep }) {
	for (let i = 0; i < 120; i++) {
		const ready = await evaluate(`!!(window.game && game.arsenal && game.arsenal.weapons.size && document.querySelector('#overlay .go').textContent === 'CLICK TO LAUNCH')`);
		if (ready === true) break;
		await sleep(500);
	}
	await evaluate('game.start()');
	await sleep(1000);
	console.log('ship at', await evaluate('game.player.position.toArray().map(v => v.toFixed(1)).join(", ")'));
	await shot('example.png');
}
