/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** A wheel notch starts a short glide. Further notches accumulate without restarting at rest. */
export class TurboFileReleaseScroll {
	private start = 0;
	private duration = 0;
	private distance = 0;
	private controlY = 0;
	private destination = 0;

	move(current: number, delta: number, limit: number, now: number): void {
		const continuing = this.duration > 0 && now < this.start + this.duration && this.distance * delta > 0;
		const velocity = continuing ? this.sample(now).velocity : 0;
		const origin = continuing ? this.destination : current;
		this.destination = Math.max(0, Math.min(limit, origin + delta));
		this.distance = this.destination - current;
		this.start = now;
		// Match Chromium's inverse-distance timing: 200 ms at 120 px, 100 ms at 480 px.
		this.duration = Math.max(100, Math.min(200, (840 - Math.abs(this.distance)) / 3.6));
		this.controlY = this.distance ? Math.max(0, Math.min(1, 0.42 * velocity * this.duration / this.distance)) : 0;
	}

	sample(now: number): { position: number; velocity: number; done: boolean } {
		const elapsed = now - this.start;
		if (!this.distance || elapsed >= this.duration) {
			return { position: this.destination, velocity: 0, done: true };
		}

		// Solve cubic-bezier(.42, controlY, .58, 1) for time, then use dy/dx for retargeting.
		const x = Math.max(0, elapsed / this.duration);
		let t = x;
		for (let i = 0; i < 4; i++) {
			t -= (t * (1.26 + t * (0.52 * t - 0.78)) - x) / (1.26 - 1.56 * t * (1 - t));
		}
		const u = 1 - t;
		const y = 3 * u * u * t * this.controlY + t * t * (3 - 2 * t);
		const slope = (3 * u * u * this.controlY + 6 * u * t * (1 - this.controlY)) / (1.26 - 1.56 * t * u);
		return { position: this.destination - this.distance * (1 - y), velocity: slope * this.distance / this.duration, done: false };
	}
}
