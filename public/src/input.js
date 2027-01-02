// Keyboard + pointer-locked mouse.
export class Input {
	constructor(element) {
		this.el = element;
		this.keys = new Set();
		this.pressed = new Set();   // keys pressed since last frame
		this.mouseDX = 0;
		this.mouseDY = 0;
		this.buttons = 0;
		this.clicked = 0;           // buttons pressed since last frame (bitmask)
		// The same since the last game step's command (main.js readCommand):
		// a press between steps counts at the next one.
		this.tickPressed = new Set();
		this.tickClicked = 0;
		this.locked = false;

		addEventListener('keydown', e => {
			if (/^text/.test(e.target.type)) return; // (typed in a box: the chat, a name; not the game's)
			if (!this.keys.has(e.code)) { this.pressed.add(e.code); this.tickPressed.add(e.code); }
			this.keys.add(e.code);
			if (this.locked && !e.code.startsWith('F')) e.preventDefault();
		});
		addEventListener('keyup', e => this.keys.delete(e.code));
		addEventListener('blur', () => { this.keys.clear(); this.buttons = 0; });
		addEventListener('mousemove', e => {
			if (!this.locked) return;
			this.mouseDX += e.movementX;
			this.mouseDY += e.movementY;
		});
		element.addEventListener('mousedown', e => {
			if (e.button === 1) e.preventDefault(); // no autoscroll: the middle button fires flares
			if (!this.locked) return;
			const bit = 1 << e.button;
			this.buttons |= bit;
			this.clicked |= bit;
			this.tickClicked |= bit;
		});
		addEventListener('mouseup', e => { this.buttons &= ~(1 << e.button); });
		element.addEventListener('contextmenu', e => e.preventDefault());
		document.addEventListener('pointerlockchange', () => {
			this.locked = document.pointerLockElement === element;
			if (!this.locked) this.buttons = 0;
		});
	}

	requestLock() {
		this.el.requestPointerLock?.()?.catch(() => {}); // (refused: too soon after Esc, say; the menu stays up)
	}

	down(code) { return this.keys.has(code); }
	hit(code) { return this.pressed.has(code); }
	axis(neg, pos) { return (this.down(pos) ? 1 : 0) - (this.down(neg) ? 1 : 0); }

	endFrame() {
		this.pressed.clear();
		this.mouseDX = this.mouseDY = 0;
		this.clicked = 0;
	}

	// Done with the presses since the last step (they've gone into a command,
	// or the game is waiting and they don't count).
	endTick() {
		this.tickPressed.clear();
		this.tickClicked = 0;
	}
}
