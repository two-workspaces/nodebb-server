'use strict';
// Railway wrapper: shared helpers. The wrapper's scripts run beside NodeBB, in its folder.
const fs = require('fs');
const path = require('path');

const APP = process.env.NODEBB_DIR || '/usr/src/app';
const DATA = process.env.NODEBB_DATA || '/data';
const RUN = process.env.NODEBB_RUN || '/tmp/railway';
const APP_REQUIRE = require('module').createRequire(`${APP}/app.js`);

function readJson(file, fallback) {
	try {
		return JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch (err) {
		return fallback;
	}
}

// Title on the first line, then paragraphs: what notice.js shows.
function writeNotice(title, ...paragraphs) {
	fs.mkdirSync(RUN, { recursive: true });
	fs.writeFileSync(path.join(RUN, 'notice.txt'), `${title}\n${paragraphs.join('\n\n')}\n`);
}

class Notice extends Error {
	// code 10: wait for a changed variable; code 11: try again by itself
	constructor(code, title, ...paragraphs) {
		super(title);
		this.code = code;
		this.title = title;
		this.paragraphs = paragraphs;
	}
}

function dbConfig(raw) {
	const help = 'Set it back to `${{Postgres.DATABASE_URL}}` in this service\'s Variables.';
	let u;
	try {
		u = new URL(raw);
	} catch (err) {
		throw new Notice(10, 'NodeBB has no valid DATABASE_URL', `The variable \`DATABASE_URL\` is ${raw ? 'not a connection string' : 'empty'}.`, help);
	}
	if (!/^postgres(ql)?:$/.test(u.protocol) || !u.hostname || u.pathname.length < 2) {
		throw new Notice(10, 'NodeBB has no valid DATABASE_URL', 'It has to look like `postgresql://user:password@host:5432/database`.', help);
	}
	const ssl = /^(require|verify-ca|verify-full|no-verify)$/.test(u.searchParams.get('sslmode') || '');
	return {
		host: u.hostname.replace(/^\[|\]$/g, ''),
		port: u.port || '5432',
		username: decodeURIComponent(u.username),
		password: decodeURIComponent(u.password),
		database: decodeURIComponent(u.pathname.slice(1)),
		// verify-full checks the server's certificate, the rest only encrypt, like libpq
		ssl: ssl ? { rejectUnauthorized: u.searchParams.get('sslmode') === 'verify-full' } : false,
	};
}

// Loads NodeBB's own modules against the config file the wrapper wrote.
function loadNodeBB() {
	process.chdir(APP);
	APP_REQUIRE('./require-main');
	APP_REQUIRE('./nodebb-global');
	const nconf = APP_REQUIRE('nconf');
	nconf.env({ separator: '__' });
	const prestart = APP_REQUIRE('./src/prestart');
	nconf.set('log-level', process.env['log-level'] || 'info');
	prestart.setupWinston();
	prestart.loadConfig(path.join(APP, 'config.json'));
	return APP_REQUIRE;
}

module.exports = { APP, DATA, RUN, APP_REQUIRE, readJson, writeNotice, Notice, dbConfig, loadNodeBB };
