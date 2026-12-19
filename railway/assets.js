'use strict';
// Railway wrapper: NodeBB's compiled JavaScript, styles and templates (/usr/src/app/build).
//   node assets.js check        exit 0 when the build fits the active plugins and theme, 3 if not
//   node assets.js step NAME    one part of the build (entrypoint.sh runs them one by one,
//                               so that each starts with empty memory)
//   node assets.js done         stamps a finished build and keeps a copy on the volume
// The image carries a finished build for a forum with the standard plugins, so most starts
// build nothing. "Rebuild & Restart" in the admin panel comes here too, with NodeBB stopped.
const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { APP, DATA, readJson, loadNodeBB } = require('./common');

const BUILD = path.join(APP, 'build');
const STAMP = path.join(BUILD, '.railway-key');
const KEEP = path.join(DATA, 'assets');
const say = msg => console.log(`[railway] ${msg}`);

async function key(load) {
	const db = load('./src/database');
	const nconf = load('nconf');
	const plugins = await db.getSortedSetRange('plugins:active', 0, -1);
	const theme = await db.getObjectFields('config', ['theme:type', 'theme:id', 'useBSVariables', 'bsVariables', 'bootswatchSkin']);
	const skins = theme.bootswatchSkin ? await db.getObject('settings:custom-skins') : null;
	const versions = plugins.map(p => `${p}@${(readJson(`${APP}/node_modules/${p}/package.json`, {}) || {}).version || 'missing'}`).sort();
	return crypto.createHash('sha256').update(JSON.stringify([
		readJson(`${APP}/install/package.json`, {}).version, nconf.get('relative_path') || '', versions,
		theme['theme:id'] || '', parseInt(theme.useBSVariables, 10) === 1 ? theme.bsVariables : '',
		// the image has every standard skin; only a custom one changes the build
		skins ? [theme.bootswatchSkin, skins] : '',
	])).digest('hex');
}

const read = (file) => {
	try {
		return fs.readFileSync(file, 'utf8').trim();
	} catch (err) {
		return '';
	}
};

async function main() {
	const [cmd, arg] = process.argv.slice(2);
	const load = loadNodeBB();
	const db = load('./src/database');
	await db.init();

	if (cmd === 'check') {
		const now = await key(load);
		if (read(STAMP) === now) return 0;
		if (read(path.join(KEEP, 'key')) === now) {
			say('using the assets kept on the volume');
			fs.rmSync(BUILD, { recursive: true, force: true });
			fs.mkdirSync(BUILD);
			const tar = cp.spawnSync('tar', ['xzf', path.join(KEEP, 'build.tgz'), '-C', BUILD], { stdio: 'inherit' });
			if (tar.status === 0 && read(STAMP) === now) return 0;
		}
		return 3;
	}

	if (cmd === 'step') {
		const build = load('./src/meta/build');
		if (arg === 'webpack') {
			await build.webpack({ webpack: true });
			for (const f of ['nodebb.min.js', 'admin.min.js']) {
				if (!fs.existsSync(path.join(BUILD, 'public', f))) throw new Error(`webpack did not write ${f}`);
			}
			return 0;
		}
		if (arg.startsWith('skin:')) {
			const meta = load('./src/meta');
			await meta.themes.setupPaths();
			await load('./src/plugins').prepareForBuild(['client side styles']);
			let skins = arg.slice(5).split(',');
			if (arg === 'skin:all') skins = meta.css.supportedSkins;
			if (arg === 'skin:active') {
				const skin = await db.getObjectField('config', 'bootswatchSkin');
				skins = skin && skin !== 'noskin' ? [skin] : [];
			}
			for (const skin of skins) {
				await meta.css.buildBundle(`client-${skin}`, false);
			}
			return 0;
		}
		fs.mkdirSync(BUILD, { recursive: true });
		if (arg.includes('plugin static dirs')) fs.rmSync(STAMP, { force: true });
		await build.build(arg, { series: true });
		return 0;
	}

	if (cmd === 'done') {
		const now = await key(load);
		fs.writeFileSync(STAMP, now);
		if (arg === 'image') return 0;
		try {
			fs.mkdirSync(KEEP, { recursive: true });
			fs.rmSync(path.join(KEEP, 'key'), { force: true });
			const tar = cp.spawnSync('tar', ['czf', path.join(KEEP, 'build.tgz'), '-C', BUILD, '.'], { stdio: 'inherit' });
			if (tar.status !== 0) throw new Error('tar failed');
			fs.writeFileSync(path.join(KEEP, 'key'), now);
		} catch (err) {
			say(`could not keep the assets on the volume (${err.message}); the next deploy builds them again`);
			fs.rmSync(KEEP, { recursive: true, force: true });
		}
		return 0;
	}
	throw new Error(`unknown command ${cmd}`);
}

main().then(code => process.exit(code), (err) => {
	console.error(err.stack || err);
	process.exit(1);
});
