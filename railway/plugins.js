'use strict';
// Railway wrapper: plugins and themes installed in the admin panel, kept on the volume.
//   plugins.js install NAME[@VERSION]   called by the admin panel through ./npm
//   plugins.js uninstall NAME
//   link()                              on every start: puts them back into node_modules
// Each one lives in /data/plugins/NAME with its own dependencies. NodeBB itself and the plugins
// it ships with always come from the image, so an upgrade never runs old core code.
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const { APP, DATA, APP_REQUIRE, readJson } = require('./common');

const STORE = path.join(DATA, 'plugins');
const MODULES = path.join(APP, 'node_modules');
// the plugins that came with the image, kept aside when a newer version replaces one
const BUNDLED = path.join(APP, '.bundled-plugins');
const NAME = /^(@[\w-]+\/)?nodebb-(theme|plugin|widget|rewards)-[\w-]+$/;
const dirOf = name => path.join(STORE, name.replace('/', '__'));
const moduleOf = name => path.join(dirOf(name), 'node_modules', name);
const versionOf = dir => (readJson(path.join(dir, 'package.json'), {}) || {}).version;

const isLink = (p) => {
	try {
		return fs.lstatSync(p).isSymbolicLink();
	} catch (err) {
		return false;
	}
};

// NodeBB refuses to start when a plugin it ships with has another version than package.json says.
function pin(name, version) {
	const file = path.join(APP, 'package.json');
	const pkg = readJson(file, null);
	if (pkg && pkg.dependencies && pkg.dependencies[name]) {
		pkg.dependencies[name] = version || readJson(path.join(APP, 'install/package.json'), pkg).dependencies[name];
		fs.writeFileSync(file, JSON.stringify(pkg, null, 4));
	}
}

function linkOne(name) {
	const target = path.join(MODULES, name);
	const aside = path.join(BUNDLED, name);
	if (isLink(target)) {
		fs.unlinkSync(target);
	} else if (fs.existsSync(target)) {
		fs.mkdirSync(path.dirname(aside), { recursive: true });
		fs.rmSync(aside, { recursive: true, force: true });
		fs.renameSync(target, aside);
	}
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.symlinkSync(moduleOf(name), target);
	pin(name, versionOf(moduleOf(name)));
}

function unlinkOne(name) {
	const target = path.join(MODULES, name);
	const aside = path.join(BUNDLED, name);
	if (isLink(target)) {
		fs.unlinkSync(target);
	}
	if (!fs.existsSync(target) && fs.existsSync(aside)) {
		fs.renameSync(aside, target);
		pin(name);
	}
}

function stored() {
	let dirs = [];
	try {
		dirs = fs.readdirSync(STORE);
	} catch (err) { /* nothing installed */ }
	return dirs.filter(d => !d.startsWith('.')).map(d => d.replace('__', '/')).filter(n => NAME.test(n) && versionOf(moduleOf(n)));
}

exports.link = function (log) {
	const semver = APP_REQUIRE('semver');
	for (const name of stored()) {
		const mine = versionOf(moduleOf(name));
		const target = path.join(MODULES, name);
		const bundled = isLink(target) ? versionOf(path.join(BUNDLED, name)) : versionOf(target);
		if (bundled && semver.gte(bundled, mine)) {
			// the image caught up with a plugin upgraded by hand: the image's copy wins
			log(`plugin ${name} ${mine} on the volume is not newer than NodeBB's own ${bundled}, removing it`);
			unlinkOne(name);
			fs.rmSync(dirOf(name), { recursive: true, force: true });
			continue;
		}
		linkOne(name);
		log(`plugin ${name} ${mine} from the volume`);
	}
};

function install(spec) {
	const at = spec.lastIndexOf('@');
	const name = at > 0 ? spec.slice(0, at) : spec;
	if (!NAME.test(name)) {
		throw new Error(`not a NodeBB plugin: ${name}`);
	}
	fs.mkdirSync(STORE, { recursive: true });
	const tmp = fs.mkdtempSync(path.join(STORE, '.new-'));
	try {
		fs.writeFileSync(path.join(tmp, 'package.json'), '{"private":true}\n');
		const npm = cp.spawnSync('/usr/local/bin/npm', [
			'install', spec, '--prefix', tmp, '--ignore-scripts', '--omit=dev', '--omit=peer', '--legacy-peer-deps',
			'--install-strategy=nested', '--no-audit', '--no-fund', '--no-package-lock', '--no-update-notifier',
		], {
			cwd: tmp,
			encoding: 'utf8',
			env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=160', npm_config_cache: '/tmp/npm-cache', npm_config_maxsockets: '4' },
		});
		if (npm.status !== 0) {
			throw new Error(npm.stderr || `npm stopped (${npm.signal || npm.status})`);
		}
		if (!versionOf(path.join(tmp, 'node_modules', name))) {
			throw new Error(`${name} is missing after the installation`);
		}
		fs.rmSync(dirOf(name), { recursive: true, force: true });
		fs.renameSync(tmp, dirOf(name));
		linkOne(name);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
		fs.rmSync('/tmp/npm-cache', { recursive: true, force: true });
	}
}

function uninstall(name) {
	if (!NAME.test(name)) {
		throw new Error(`not a NodeBB plugin: ${name}`);
	}
	const target = path.join(MODULES, name);
	if (isLink(target)) {
		unlinkOne(name);
	} else {
		fs.rmSync(target, { recursive: true, force: true });
	}
	fs.rmSync(dirOf(name), { recursive: true, force: true });
}

if (require.main === module) {
	try {
		({ install, uninstall })[process.argv[2]](process.argv[3]);
		console.log(`${process.argv[2]} ${process.argv[3]}: done`);
	} catch (err) {
		console.error(err.message);
		process.exit(1);
	}
}
