# Deploy and Host NodeBB on Railway

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/nodebb-server?referralCode=sLjDXb&utm_medium=integration&utm_source=button&utm_campaign=nodebb-server)

[NodeBB](https://github.com/NodeBB/NodeBB) is forum software for communities: categories and topics that update while you read, chat, notifications, groups, reputation, search and a large choice of plugins and themes. This template runs the official NodeBB 4.17.1 image with its own Postgres, creates your administrator before the forum can be reached, and keeps uploads and plugins across redeploys.

## About Hosting NodeBB

**Sign in.** Wait for the first deploy (about two minutes), open the NodeBB service's domain, press **Login** and use `NODEBB_ADMIN_USERNAME` with the generated `NODEBB_ADMIN_PASSWORD` from the service's **Variables** tab. The admin panel is at `/admin`. Set `NODEBB_ADMIN_USERNAME` to a name of your own when you deploy: five wrong passwords lock an account for an hour, so anyone who knows its name can keep its owner from signing in, and `admin` is easy to guess. No one else can claim the forum: NodeBB's web installer is never shown.

**Forgotten password.** Change `NODEBB_ADMIN_PASSWORD` and deploy. That account gets the new password, its lock is removed, and it is signed out everywhere.

**Who can join.** Sign-up is closed at first. Open it in the admin panel under **Settings > Users > Registration Type** (everyone, with your approval, or by invitation), or create accounts yourself under **Manage > Users**. The first posts of new members wait for you in **Manage > Post Queue**; that is NodeBB's own default against spam, and you can switch it off under **Settings > Posts**. Visitors can read the forum without an account; change that per category under **Manage > Privileges**.

**E-mail.** Password resets, invitations and digests need it. Railway opens outbound SMTP on the Pro plan and above only; there, fill in **Settings > Email**. On any plan, install a plugin that sends over HTTPS instead, such as `nodebb-plugin-emailer-sendgrid` or `nodebb-plugin-emailer-mailgun`.

**Plugins and themes.** Install and activate them in the admin panel under **Extend > Plugins**; NodeBB may ask for your password again first. Then press **Rebuild & Restart** on the dashboard. The forum shows "The forum is being updated" for 20 to 60 seconds and comes back with the plugin, which stays installed across redeploys and upgrades. If a plugin keeps NodeBB from starting, set `NODEBB_DISABLE_PLUGINS` to its name (or to `all`) and deploy.

## Common Use Cases

- A support or discussion forum for a product or open-source project
- A home for a club, game or hobby community, with chat and groups
- Moving a community from a chat server to something people can search and link to
- A members-only forum inside a company or association

## Dependencies for NodeBB Hosting

- Postgres (included, private)

### Deployment Dependencies

- [NodeBB on GitHub](https://github.com/NodeBB/NodeBB)
- [NodeBB documentation](https://docs.nodebb.org/)
- [Template source on GitHub](https://github.com/two-workspaces/nodebb-server)

### Implementation Details

- **Two services.** NodeBB and Postgres. NodeBB needs Redis only when it runs as several processes, so there is none.
- **Your data:** topics, posts, accounts and settings are in Postgres on its volume; uploaded files and plugins are on the NodeBB service's volume at `/data`. Redeploys and upgrades keep both.
- **Uploads:** 2 MB per file at first, NodeBB's default; many phone photos are larger. Raise it under **Settings > Uploads > Maximum File Size**. Photos are scaled down one after the other, so that several at once don't use up the memory. With a limit of 0.5 GB, photos over 13 megapixels are refused; with 1 GB or more NodeBB's own limit applies (5000 × 5000 pixels).
- **Federation is off.** NodeBB can exchange topics with Mastodon and other ActivityPub servers, which brings strangers' posts into your database. Turn it on under **Settings > Federation (ActivityPub)**.
- **Secrets generated:** the administrator's password, the key that signs sessions and the Postgres password. Keep `NODEBB_SECRET`: changing it signs everyone out.
- **Visitor addresses** are the real ones in Railway's setup, so rate limits and bans by address work. Behind another proxy, such as Cloudflare's, set `NODEBB_PROXY_HOPS` to `3`.
- **Custom domain:** add it to the NodeBB service, set `NODEBB_URL` to the new address with `https://`, and deploy. Live updates work only on the address in `NODEBB_URL`.
- **A clear page instead of a crash loop:** if a variable is missing or malformed, the volume is missing, Postgres can't be reached, or the service has too little memory, the domain shows a page that says what to fix. A first installation that was interrupted starts over by itself.
- **Restart in the admin panel** works as usual. **Rebuild & Restart** builds while NodeBB is stopped, because both at once need more than 1 GB.
- **Memory:** NodeBB uses about 0.2 GB at rest and 0.25 GB under load, Postgres about 0.05 GB. Tested with both services capped at 0.5 GB, including a plugin rebuild and several photo uploads at once, with no out-of-memory kill. Altogether expect about 0.25–0.4 GB, roughly $3–5 a month on Railway's usage pricing.
- **Upgrades:** the template pins a NodeBB release. New releases are tested and pushed to the template's repository, and Railway offers them to your deploys as an update; the database is migrated on the next start.

## Why Deploy NodeBB on Railway?

Railway is a singular platform to deploy your infrastructure stack. Railway will host your infrastructure so you don't have to deal with configuration, while allowing you to vertically and horizontally scale it.

By deploying NodeBB on Railway, you are one step closer to supporting a complete full-stack application with minimal burden. Host your servers, databases, AI agents, and more on Railway.

---

This is an independent community template, not affiliated with or endorsed by NodeBB Inc.; NodeBB is its trademark. NodeBB is licensed under the GNU GPL-3.0; the template's own files are MIT.
