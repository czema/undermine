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
		this.locked = false;

		addEventListener('keydown', e => {
			if (!this.keys.has(e.code)) this.pressed.add(e.code);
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
		});
		addEventListener('mouseup', e => { this.buttons &= ~(1 << e.button); });
		element.addEventListener('contextmenu', e => e.preventDefault());
		document.addEventListener('pointerlockchange', () => {
			this.locked = document.pointerLockElement === element;
			if (!this.locked) this.buttons = 0;
		});
	}

	requestLock() {
		this.el.requestPointerLock?.();
	}

	down(code) { return this.keys.has(code); }
	hit(code) { return this.pressed.has(code); }
	axis(neg, pos) { return (this.down(pos) ? 1 : 0) - (this.down(neg) ? 1 : 0); }

	endFrame() {
		this.pressed.clear();
		this.mouseDX = this.mouseDY = 0;
		this.clicked = 0;
	}
}
