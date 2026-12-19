'use strict';
// Railway wrapper: everything that has to be true before NodeBB starts.
//   checks the variables and the database, writes config.json, installs the forum with its
//   administrator (nobody ever sees the web installer), puts plugins back from the volume.
// Exit codes: 0 start NodeBB, 10 show the notice until a variable changes, 11 show it and retry.
const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { APP, RUN, APP_REQUIRE, writeNotice, Notice, dbConfig, loadNodeBB } = require('./common');
const plugins = require('./plugins');

const env = process.env;
const log = msg => console.log(`[railway] ${msg}`);
const sleep = ms => new Promise((r) => { setTimeout(r, ms); });
const baking = env.NODEBB_BAKE === '1';
// Any state of the installation lives in the database, in a schema of its own.
const STATE = 'railway_template';

function readVariables() {
	const apply = 'Change it in this service\'s Variables on Railway and deploy the change; nothing is lost.';
	const url = (env.NODEBB_URL || '').trim().replace(/\/+$/, '');
	let parsed = null;
	try {
		parsed = new URL(url);
	} catch (err) { /* reported below */ }
	if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.search || parsed.hash || parsed.username) {
		throw new Notice(10, 'NodeBB needs its public address', `\`NODEBB_URL\` is ${url ? `\`${url}\`, which is not a web address` : 'empty'}. It has to be the address people open, like \`https://forum.example.com\`. If this service has no domain yet, add one under Settings, Networking.`, apply);
	}
	const secret = env.NODEBB_SECRET || '';
	if (secret.length < 16) {
		throw new Notice(10, 'NODEBB_SECRET is missing or too short', '`NODEBB_SECRET` signs every visitor\'s session. Set it to a long random text of at least 16 characters and keep it.', apply);
	}
	const hops = /^\d$/.test(env.NODEBB_PROXY_HOPS || '') ? parseInt(env.NODEBB_PROXY_HOPS, 10) : 2;
	return { url, secret, hops, db: dbConfig(env.DATABASE_URL) };
}

function readAdmin() {
	const apply = 'Change it in this service\'s Variables on Railway and deploy the change.';
	const username = (env.NODEBB_ADMIN_USERNAME || '').trim();
	const password = env.NODEBB_ADMIN_PASSWORD || '';
	const email = (env.NODEBB_ADMIN_EMAIL || '').trim();
	if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,14}[A-Za-z0-9]$/.test(username)) {
		throw new Notice(10, 'The administrator needs a valid username', '`NODEBB_ADMIN_USERNAME` takes 2 to 16 letters, digits, spaces, dots, dashes or underscores, and starts and ends with a letter or digit.', apply);
	}
	if (password.length < 10 || Buffer.byteLength(password) > 72) {
		throw new Notice(10, 'The administrator needs a longer password', '`NODEBB_ADMIN_PASSWORD` has to have 10 to 72 characters.', apply);
	}
	if (APP_REQUIRE('zxcvbn')(password.slice(0, 64)).score < 1) {
		throw new Notice(10, 'The administrator\'s password is too easy to guess', 'Choose another `NODEBB_ADMIN_PASSWORD`.', apply);
	}
	if (!/^[^@\s]+@[^@\s]+$/.test(email)) {
		throw new Notice(10, 'The administrator needs an email address', '`NODEBB_ADMIN_EMAIL` has to look like `you@example.com`.', apply);
	}
	return { username, password, email };
}

function writeConfig(v) {
	const config = {
		url: v.url,
		secret: v.secret,
		database: 'postgres',
		postgres: {
			host: v.db.host,
			port: v.db.port,
			username: v.db.username,
			password: v.db.password,
			database: v.db.database,
			ssl: v.db.ssl,
			// a connection to a Postgres that was replaced by a redeploy must not hang for minutes
			options: { max: 10, connectionTimeoutMillis: 15000, keepAlive: true, keepAliveInitialDelayMillis: 10000 },
		},
		port: parseInt(env.PORT, 10) || 4567,
		// Railway's edge sends "X-Forwarded-For: visitor, edge" and drops what a visitor put there
		trust_proxy: v.hops,
		package_manager: 'npm',
	};
	const file = path.join(APP, 'config.json');
	fs.rmSync(file, { force: true });
	fs.writeFileSync(file, JSON.stringify(config, null, 4), { mode: 0o600 });
}

async function connect(v) {
	const { Client } = APP_REQUIRE('pg');
	const options = {
		host: v.db.host, port: v.db.port, user: v.db.username, password: v.db.password, database: v.db.database, ssl: v.db.ssl, connectionTimeoutMillis: 5000,
	};
	let last;
	const tries = parseInt(env.NODEBB_DB_TRIES, 10) || 10;
	for (let i = 0; i < tries; i++) {
		const client = new Client(options);
		client.on('error', () => {});
		try {
			await client.connect();
			return client;
		} catch (err) {
			last = err;
			await client.end().catch(() => {});
			if (['28P01', '28000', '3D000'].includes(err.code)) break;
			if (i === 0) log(`waiting for the database (${err.code || err.message})`);
			await sleep(3000);
		}
	}
	const why = { '28P01': 'The database refused the user or password.', 28000: 'The database refused the user or password.', '3D000': `There is no database called \`${v.db.database}\` on it.` }[last.code];
	throw new Notice(11, 'NodeBB can\'t reach its database', why || `No answer from \`${v.db.host}:${v.db.port}\` (${last.code || last.message}). If the Postgres service is restarting, this page goes away by itself.`, 'If it stays: `DATABASE_URL` should be `${{Postgres.DATABASE_URL}}`, and the Postgres service has to be running.');
}

const getState = async (client, key) => (await client.query(`select value from ${STATE}.state where key = $1`, [key])).rows[0]?.value;
const setState = (client, key, value) => client.query(`insert into ${STATE}.state values ($1, $2) on conflict (key) do update set value = excluded.value`, [key, value]);

const fingerprint = (password, salt) => `${salt}:${crypto.scryptSync(password, salt, 32).toString('hex')}`;
const sameFingerprint = (password, stored) => stored === fingerprint(password, stored.split(':')[0]);

function setup(v, admin) {
	// NodeBB's own installer, without its asset build: the image has one
	const run = cp.spawnSync(process.execPath, ['nodebb', 'setup', '--skip-build'], {
		cwd: APP,
		encoding: 'utf8',
		maxBuffer: 32 * 1024 * 1024,
		env: {
			...env,
			NODEBB_URL: v.url,
			NODEBB_PORT: String(parseInt(env.PORT, 10) || 4567),
			NODEBB_DB: 'postgres',
			NODEBB_DB_HOST: v.db.host,
			NODEBB_DB_PORT: v.db.port,
			NODEBB_DB_USER: v.db.username,
			NODEBB_DB_PASSWORD: v.db.password,
			NODEBB_DB_NAME: v.db.database,
			NODEBB_ADMIN_USERNAME: admin.username,
			NODEBB_ADMIN_PASSWORD: admin.password,
			NODEBB_ADMIN_EMAIL: admin.email,
		},
	});
	if (run.status !== 0) {
		console.error((run.stdout + run.stderr).split('\n').slice(-40).join('\n').split(admin.password).join('***').split(v.db.password).join('***'));
		throw new Notice(11, 'NodeBB could not be installed', 'The deploy logs have the reason. It is tried again from the start in a moment.');
	}
}

async function main() {
	fs.mkdirSync(RUN, { recursive: true });
	const v = readVariables();
	const client = await connect(v);
	const version = JSON.parse(fs.readFileSync(`${APP}/install/package.json`, 'utf8')).version;

	await client.query(`create schema if not exists ${STATE}`);
	await client.query(`create table if not exists ${STATE}.state (key text primary key, value text not null)`);
	const hasForum = async () => (await client.query('select to_regclass(\'public.legacy_object\') as t')).rows[0].t !== null;
	let installed = await getState(client, 'install');

	if (!installed && await hasForum()) {
		// a forum that came from somewhere else (a restored dump): take it as it is
		log('found a forum in the database');
		installed = 'done';
		await setState(client, 'install', installed);
	}
	let fresh = false;
	if (installed !== 'done') {
		const admin = readAdmin();
		if (installed === 'started') {
			// The mark goes away before NodeBB serves its first page, so nobody's data is in here.
			log('the first installation was interrupted, starting it over');
			await client.query('drop schema public cascade');
			await client.query('create schema public');
		}
		await setState(client, 'install', 'started');
		log(`installing NodeBB ${version}`);
		writeConfig(v);
		setup(v, admin);
		await setState(client, 'admin_password', fingerprint(admin.password, crypto.randomBytes(16).toString('hex')));
		fresh = true;
	}
	writeConfig(v);
	plugins.link(log);

	const load = loadNodeBB();
	const db = load('./src/database');
	await db.init();
	const meta = load('./src/meta');

	if (fresh) {
		await meta.configs.init();
		// Closed until the owner opens them, in the admin panel: sign-up, and federation with
		// other servers (which lets strangers' posts and accounts into the database).
		await meta.configs.setMultiple({ registrationType: 'disabled', activitypubEnabled: 0, submitPluginUsage: 0 });
		await setState(client, 'install', 'done');
		log('NodeBB is installed');
	} else if (env.NODEBB_ADMIN_PASSWORD) {
		await applyPassword(client, load);
	}
	await disablePlugins(db);
	await client.end();
	if (baking) log('installed for the image build');
}

// A forgotten password with no email set up: a changed NODEBB_ADMIN_PASSWORD sets a new one.
async function applyPassword(client, load) {
	const stored = await getState(client, 'admin_password');
	const password = env.NODEBB_ADMIN_PASSWORD;
	if (stored && sameFingerprint(password, stored)) return;
	const mark = () => setState(client, 'admin_password', fingerprint(password, crypto.randomBytes(16).toString('hex')));
	if (!stored) {
		await mark(); // a forum from elsewhere: its accounts stay as they are
		return;
	}
	const admin = readAdmin();
	const user = load('./src/user');
	await load('./src/meta').configs.init();
	const uid = await user.getUidByUsername(admin.username);
	if (!uid || !await user.isAdministrator(uid)) {
		log(`NODEBB_ADMIN_PASSWORD changed, but there is no administrator called ${admin.username}: nothing was set`);
		return;
	}
	await user.setUserFields(uid, { password: await user.hashPassword(password), 'password:shaWrapped': 1 });
	await user.auth.resetLockout(uid);
	await user.auth.revokeAllSessions(uid);
	await mark();
	log(`set a new password for ${admin.username} and signed them out everywhere`);
}

// The way out when a plugin keeps NodeBB from starting: the admin panel can't be reached then.
async function disablePlugins(db) {
	const names = (env.NODEBB_DISABLE_PLUGINS || '').split(/[\s,]+/).filter(Boolean);
	if (!names.length) return;
	const own = Object.keys(JSON.parse(fs.readFileSync(`${APP}/install/package.json`, 'utf8')).dependencies);
	const active = await db.getSortedSetRange('plugins:active', 0, -1);
	const off = active.filter(p => (names.includes('all') ? !own.includes(p) : names.includes(p)));
	if (off.length) {
		await db.sortedSetRemove('plugins:active', off);
		log(`deactivated ${off.join(', ')} (NODEBB_DISABLE_PLUGINS)`);
	}
	const theme = await db.getObjectField('config', 'theme:id');
	if (theme && (names.includes(theme) || (names.includes('all') && !own.includes(theme)))) {
		await db.setObject('config', { 'theme:type': 'local', 'theme:id': 'nodebb-theme-harmony' });
		log('back to the standard theme');
	}
}

main().then(() => process.exit(0), (err) => {
	if (err instanceof Notice) {
		writeNotice(err.title, ...err.paragraphs);
		log(`${err.title}: ${err.paragraphs[0]}`);
		process.exit(err.code);
	}
	console.error(err.stack || err);
	writeNotice('NodeBB could not start', 'Something unexpected went wrong while preparing it; the deploy logs have the details. It is tried again in a moment.');
	process.exit(11);
});
