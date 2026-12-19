'use strict';
// Railway wrapper: photos take turns. NodeBB turns every uploaded photo upright, removes its
// location data and scales it down, which takes 120 MB for a 12 megapixel phone photo and 330 MB
// for a 25 megapixel WebP. Half a dozen at once would end NodeBB on a small plan, and so would
// one of the largest on a 0.5 GB plan, where photos over 13 megapixels are refused.
const fs = require('fs');

let limit = Infinity;
try {
	limit = parseInt(fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8'), 10) || Infinity;
} catch (err) { /* no limit known */ }
const MB = 1048576;
const slots = limit < 1900 * MB ? 1 : (limit < 3900 * MB ? 2 : 4);
const maxPixels = limit < 900 * MB ? 13e6 : Infinity;

let busy = 0;
const waiting = [];
async function inTurn(job) {
	if (busy >= slots) {
		await new Promise((resolve) => { waiting.push(resolve); });
	} else {
		busy += 1;
	}
	try {
		return await job();
	} finally {
		const next = waiting.shift();
		if (next) { next(); } else { busy -= 1; }
	}
}

exports.tooLarge = size => size.width * size.height > maxPixels;

exports.takeTurns = function (sharp) {
	if (sharp.takesTurns) { return; }
	sharp.takesTurns = true;
	sharp.cache(false);
	sharp.concurrency(Math.min(slots, 2));
	for (const name of ['toFile', 'toBuffer']) {
		const original = sharp.prototype[name];
		sharp.prototype[name] = function (...args) {
			// callbacks and streams keep sharp's own behaviour; NodeBB uses neither
			if (typeof args[args.length - 1] === 'function' || this._isStreamInput()) {
				return original.apply(this, args);
			}
			return inTurn(() => original.apply(this, args));
		};
	}
};
