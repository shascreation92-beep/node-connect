# Node Connect

Gives each team member's laptop a UK IP, controlled from one admin panel.

- `server/` is the admin panel and API. It runs on Cloudflare's free plan.
- `desktop/` is the Windows app.
- `engine/` is the Windows service behind **Whole laptop**.
- `gateway/` is the optional gateway for your own server.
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

Windows shows a "Windows protected your PC" message for apps without a paid signing certificate. Choose **More info**, then **Run anyway**. The permission window for **Connect** also says **Unknown publisher** for the same reason. It comes once per laptop. Updates inside the app show neither.

## Add it to worknode.live

Link a "Download Node Connect" button to the download address above. The app uses the same colours, fonts and light and dark themes as the site.

## Change the server

After downloading a new copy, run `npm install` and `npm run setup` in `server/`. It keeps your data and keys.

Lost the admin key? Run `npm run setup -- --new-admin-key`. This also signs out every open admin session.

## Keep people working when an IP fails

Mark at least one IP as **Keep as backup**. Every IP is tested through the internet every few minutes. When one fails twice in a row, everyone on it moves to a backup and you get an alert. A repaired IP becomes the new backup. Buy backups from a different seller or address range, so one block does not take out both.

Turn on alerts under **Settings** on each phone that should get them. On iPhone, add the panel to the Home Screen first.

## Whole laptop

**Connect** sends every browser and app on the laptop through the UK IP, personal accounts included. **Disconnect** gives the normal internet back. The first time, Windows asks for permission, so people need an admin password if they are not an admin on that laptop.

- **Calls:** proxies carry no call traffic, so WhatsApp, Zoom and similar calls may be poor or fail. Everything that is not normal web traffic is blocked instead of sent from the real address.
- **If the UK connection is lost,** the whole laptop is paused until it is back or the person chooses **Use my normal internet**.
- **If the app is closed or crashes,** the laptop returns to its normal internet.
- **If a website does not open,** open **Settings** in the app. It lists the sites that failed and why. A proxy seller can block some sites, and some sites block proxy addresses. Another IP is the fix for both.
- **If someone is stuck,** they press **Help** in the app. It shows what will be sent, and the report appears on top of your **Team** page and as a phone alert. The Wi-Fi name and home address stay out of it. Reports are deleted after 30 days or when you press **Solved**.
- **Printers and shared folders** on the same network keep working.
- **Known gap:** if the background service itself crashes, the normal internet can come back for a few seconds until Windows restarts it.

It uses [sing-box](https://github.com/SagerNet/sing-box) (GPL-3.0), unchanged and with its license included in the app folder. `engine/build.sh` pins the exact version. Every release is first tested on a real Windows computer for ways around it.

## Price on the first screen

New people see a price and what they get before they enter their email. Change it in the panel under **Settings**, **Price in the app**, or enter 0 to hide it. The app does not take payments.

## More than one country

Add IPs in another country under **Add IPs** and everyone sees a **Country** choice in the app, before they press Connect.

- **Each person keeps one IP in each country.** Coming back gives the same IP, so websites see the same address. That place stays taken, so 100 people who use both the UK and the USA need places for 100 in each.
- **To keep a country from someone,** open **Edit** on that person and untick it.
- **A failed IP is only replaced by a backup in the same country.** Keep one backup for each country.
- **If no place is free,** the app says so and the person stays where they were.

## Websites, blocking and usage

- **Websites** lists the sites each person opened while connected, by name only: never pages, searches, messages or passwords. It is kept for 14 days. You can turn it off or delete it there.
- **Tell your team in writing first.** Connect covers personal browsing too, and local rules may require it. When names are recorded, the app opens its **Privacy** page once by itself and keeps a dot beside **Privacy** at the top. That cannot be turned off separately.
- **Block** a site for one person or everyone. It covers every address inside it, closes open pages within about a minute, and works only while Node Connect is connected. After someone disconnects, their normal internet has no blocks.
- **IPs** shows the speed and data of each IP and person, and tests your work websites through each IP.
- History and usage arrive about every 10 minutes. Both need app version 1.5.0.

## Gateway (optional, needs its own small server)

With a gateway, laptops connect to your server and only that server knows the proxy passwords. It also gives laptops a second way to reach the panel. Use a new Ubuntu server that hosts nothing else, and ask the host whether a private staff gateway is allowed. In the panel, open **Settings**, choose **Set up the gateway** and follow the steps. Run the same command again later to update it.

## Limits to know

- **Without a gateway, the proxy password reaches each connected laptop's memory.** It is never shown or saved to disk, but a skilled person could extract it. When someone leaves on bad terms, change that password with your seller and update it in the panel.
- **Off takes up to about a minute** to reach a laptop, or about 10 seconds with a gateway.
- **If the gateway's server stops, nobody can connect** until it is back or you turn the gateway off.
- **If the server cannot be reached for 10 minutes, laptops disconnect.** Otherwise someone could block the server to avoid being turned off.
- **Free plan:** about 100 people connected 10 hours a day fits within 100,000 requests a day. If you pass the limit, laptops disconnect until 00:00 UTC.
- **The speed test uses about 4 MB** of proxy data each time.
- **Everything shares one IP.** Updates, video and personal apps use its speed and data too, so fewer people fit on one IP than with a browser alone.

## Run the tests

```
cd server && npm install && cd ..
node --test --test-concurrency=1 tests/*.test.mjs
```
