# Node Connect

Gives each team member a UK IP in a separate work browser, controlled from one admin panel.

- `server/` is the admin panel and API. It runs on Cloudflare's free plan.
- `desktop/` is the Windows app.
- `tests/` runs both together against fake proxies.

## Set it up once

You need [Node.js 22 or newer](https://nodejs.org) and a free [Cloudflare account](https://dash.cloudflare.com/sign-up).

```
cd server
npm install
npm run setup
```

A browser window opens for you to sign in to Cloudflare. Setup then prints your admin panel address and your admin key. **Save the key in a password manager. It is shown once.**

Setup also writes the server address into `desktop/app.config.json`. Commit and push that file.

## Release the app

On GitHub, open **Actions**, choose **Release the Windows app**, press **Run workflow** and type a version number. The installer appears under **Releases** a few minutes later. This link always gives the newest one:

`https://github.com/shascreation92-beep/node-connect/releases/latest/download/Node-Connect-Setup.exe`

Installed apps look for a new version when they start and every 2 hours, then offer a restart button. The repository must be public for this to work. It holds no passwords, keys, IPs or user details.

Windows shows a "Windows protected your PC" message for apps without a paid signing certificate. Choose **More info**, then **Run anyway**.

## Add it to worknode.live

Link a "Download Node Connect" button to the download address above. The app uses the same colours, fonts and light and dark themes as the site.

## Change the server

After editing anything in `server/`, run `npm run deploy` there.

Lost the admin key? Run `npm run setup -- --new-admin-key`. This also signs out every open admin session.

## Limits to know

- **The proxy password reaches each connected laptop's memory.** It is never shown or saved to disk, but a skilled person could extract it. When someone leaves on bad terms, change that password with your seller and update it in the panel.
- **Off takes up to about a minute** to reach a laptop.
- **If the server cannot be reached for 10 minutes, laptops disconnect.** Otherwise someone could block the server to avoid being turned off.
- **Free plan:** about 100 people connected 10 hours a day fits within 100,000 requests a day. If you pass the limit, laptops disconnect until 00:00 UTC.
- **The speed test uses about 4 MB** of proxy data each time.
- **Only the work browser uses the UK IP.** Other apps keep the normal connection.

## Run the tests

```
cd server && npm install && cd ..
node --test tests/flow.test.mjs
```
