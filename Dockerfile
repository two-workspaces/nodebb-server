# NodeBB from its official image (Debian 13, Node.js). Postgres runs as its own service.
# Bump the tag to upgrade: NodeBB migrates its database on the next start.
FROM ghcr.io/nodebb/nodebb:4.17.1 AS nodebb
USER root

# Railway wrapper (see railway/entrypoint.sh)
COPY railway/ /opt/railway/

# A few lines of NodeBB changed, each checked, so the build fails if upstream changes the line:
#  - "Rebuild & Restart" in the admin panel leaves a note and restarts; the start script builds
#    while NodeBB is stopped. Both at once need over 1 GB.
#  - a visitor can ask for any colour skin; a missing one is built one at a time.
#  - the Harmony theme compiles all 26 skins again on every start of a machine with more than
#    two CPUs, which a 0.5 GB plan doesn't survive. They are in the image already.
#  - uploaded photos are processed one after the other, and on 0.5 GB the largest are refused.
#  - webpack would start a helper per CPU, and Railway's machines have dozens.
RUN set -eux; \
    edit() { test "$(grep -cF -- "$2" "$1")" = 1; node -e 'const fs=require("fs");const [f,a,b]=process.argv.slice(1);fs.writeFileSync(f,fs.readFileSync(f,"utf8").split(a).join(b))' "$1" "$2" "$3"; }; \
    cd /usr/src/app; \
    edit src/socket.io/admin.js "await require('../meta/build').buildAll();" "require('fs').writeFileSync('/tmp/railway/rebuild', '1');"; \
    edit src/middleware/index.js "const [ltr, rtl] = await meta.css.buildBundle(targetSkin, true);" "const [ltr, rtl] = await require('/opt/railway/skins.js').build(targetSkin, meta.css);"; \
    edit node_modules/nodebb-theme-harmony/library.js "setTimeout(buildSkins, 0);" "// skins are compiled in the image build"; \
    edit webpack.prod.js "new MinimizerPlugin({" "new MinimizerPlugin({ parallel: 2,"; \
    edit src/image.js "const image = module.exports;" "const image = module.exports; require('/opt/railway/images.js').takeTurns(require('sharp'));"; \
    edit src/image.js "if (result.width > meta.config.rejectImageWidth" "if (require('/opt/railway/images.js').tooLarge(result) || result.width > meta.config.rejectImageWidth"; \
    mkdir -p /opt/railway/bin; mv /opt/railway/npm /opt/railway/bin/npm; \
    chmod 0755 /opt/railway/bin/npm /opt/railway/entrypoint.sh; \
    bash -n /opt/railway/entrypoint.sh; \
    for f in /opt/railway/*.js; do node --check "$f"; done

# NodeBB compiles its pages (JavaScript, 27 colour skins, templates) into build/, which takes
# 0.5 GB of memory and a minute. Done here once, against a throwaway database.
FROM nodebb AS assets
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends postgresql
RUN set -eux; \
    pg=$(ls -d /usr/lib/postgresql/*/bin); \
    mkdir -p /data/uploads /tmp/pg; chown -R 1001:1001 /data; chown postgres /tmp/pg; \
    as_pg() { setpriv --reuid postgres --regid postgres --clear-groups env HOME=/tmp "$@"; }; \
    as_pg "$pg/initdb" -D /tmp/pg/data -U postgres -A trust >/dev/null; \
    as_pg "$pg/pg_ctl" -D /tmp/pg/data -o "-c listen_addresses=127.0.0.1 -c unix_socket_directories=/tmp/pg -c fsync=off" -l /tmp/pg/log -w start; \
    NODEBB_NO_VOLUME=1 NODEBB_BAKE=1 NODEBB_URL=https://forum.example.com NODEBB_SECRET=only-for-the-image-build \
      NODEBB_ADMIN_USERNAME=admin NODEBB_ADMIN_PASSWORD="$(head -c 24 /dev/urandom | base64)" NODEBB_ADMIN_EMAIL=admin@example.com \
      DATABASE_URL=postgresql://postgres:none@127.0.0.1:5432/postgres /opt/railway/entrypoint.sh bake; \
    as_pg "$pg/pg_ctl" -D /tmp/pg/data -m immediate stop; \
    test -s /usr/src/app/build/.railway-key; test -s /usr/src/app/build/public/nodebb.min.js; \
    test -s /usr/src/app/build/public/client.css; test -s /usr/src/app/build/public/client-zephyr.css

FROM nodebb
COPY --from=assets --chown=1001:1001 /usr/src/app/build/ /usr/src/app/build/
ENV NODE_ENV=production
EXPOSE 4567
ENTRYPOINT ["tini", "-s", "--", "/opt/railway/entrypoint.sh"]
