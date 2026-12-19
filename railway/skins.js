'use strict';
// Railway wrapper: a colour skin somebody asks for that isn't compiled yet. The image has all
// the standard ones; they are missing after a rebuild with other plugins. Built one at a time
// and never twice. With too little memory for that beside NodeBB, the forum's normal style is
// served instead (the skin chosen in the admin panel is always part of the rebuild).
const fs = require('fs');
const path = require('path');
const { APP } = require('./common');

let queue = Promise.resolve();
let limit = Infinity;
try {
	limit = parseInt(fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8'), 10) || Infinity;
} catch (err) { /* no limit known */ }

const files = target => [`${target}.css`, `${target}-rtl.css`].map(f => path.join(APP, 'build/public', f));
const read = list => Promise.all(list.map(f => fs.promises.readFile(f, 'utf8')));

exports.build = function (target, css) {
	const job = queue.then(async () => {
		if (files(target).every(f => fs.existsSync(f))) {
			return read(files(target));
		}
		if (limit < 900 * 1048576) {
			return read(files('client'));
		}
		return css.buildBundle(target, true);
	});
	queue = job.catch(() => {});
	return job;
};
