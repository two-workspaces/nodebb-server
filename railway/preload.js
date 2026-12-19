'use strict';
// Railway wrapper: loaded before app.js. NodeBB's "Restart" only works under its process
// manager (loader.js), which it reaches through process.send. That would be a second Node
// process for nothing, so "restart" becomes a clean shutdown plus a flag for entrypoint.sh,
// which checks plugins and assets and starts NodeBB again.
if (!process.send && require.main === undefined) {
	const fs = require('fs');
	const path = require('path');
	const RUN = process.env.NODEBB_RUN || '/tmp/railway';
	process.send = (message) => {
		if (message && message.action === 'restart') {
			fs.writeFileSync(path.join(RUN, 'restart'), '1');
			process.kill(process.pid, 'SIGTERM');
		} else if (message && message.action === 'listening') {
			fs.writeFileSync(path.join(RUN, 'listening'), '1');
		}
		return true;
	};
}
