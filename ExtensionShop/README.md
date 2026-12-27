# Napture Extension Shop

The extension shop behind `https://shop.napture.xyz` and its admin panel at
`/admin`. Plain Node.js, **no npm dependencies**. Public pages are rendered on
the server. Uploaded zips and screenshots live in the data directory outside
`public/` and are served only through checked routes.

## Run on the iMac with Docker

```sh
cd ExtensionShop
cp .env.example .env
chmod 600 .env
# Set SETUP_TOKEN in .env to a long random value: openssl rand -hex 32
docker compose up -d --build
```

The server listens on `127.0.0.1:8791` on the host. Check it:

```sh
curl http://127.0.0.1:8791/healthz
```

Data (the `shop.json` store plus uploaded zips and screenshots) lives in the
`extension-shop-data` Docker volume. Update with
`git pull && docker compose up -d --build`, stop with `docker compose down`.

Local run without Docker (from the repo root):

```sh
npm run extensions                    # http://127.0.0.1:8791/
npm run extensions -- 9000            # use another port
```

`npm run extensions` serves the shop on `127.0.0.1:8791` and sets `SITE_URL`
to the local address unless you set it yourself. Local data goes to
`ExtensionShop/data` unless `DATA_DIR` is set. You can also run
`node ExtensionShop/server.js` directly (it listens on `0.0.0.0:8791`).

`server.js` loads `ExtensionShop/.env` when it exists. Real environment
variables win over the file. Tests use `node --test`:

```sh
cd ExtensionShop && npm test
```

## cloudflared rule for shop.napture.xyz

Add this hostname to the tunnel on the iMac, above the catch-all rule:

```yaml
ingress:
  - hostname: shop.napture.xyz
    service: http://127.0.0.1:8791
  # ... existing rules ...
  - service: http_status:404
```

```sh
cloudflared tunnel route dns <your-tunnel-name> shop.napture.xyz
brew services restart cloudflared     # macOS (Homebrew service)
curl -sI https://shop.napture.xyz/healthz
```

## Admin setup

1. Before the first start, put a long random `SETUP_TOKEN` in `.env`
   (`openssl rand -hex 32`) and start the container.
2. Open `https://shop.napture.xyz/admin`. It sends you to the setup wizard.
3. Enter the setup token, your email and a password of at least 12
   characters. The email is the admin account name. There is no username.
4. Scan the QR code (made locally, no external service) with a password
   manager or authenticator app, then enter one 6 digit code to confirm.
5. Save the 8 backup codes and the 20 digit recovery code (5 groups of 4)
   shown once. Each backup code works one time in place of the 6 digit code.
   The recovery code resets the password and authenticator if you lose both.
6. Log in at `/admin/login` with email, password and 6 digit code (or a
   backup code). The login page has a `Lost access?` link to `/admin/recover`.

Sessions are in memory, so a restart logs the admin out. The admin panel is
marked `noindex`, excluded in `robots.txt`, and every form carries a CSRF
token.

## Lost access and recovery

- **Lost password or authenticator:** open `/admin/recover` (or click
  `Lost access?` on the login page). Enter the 20 digit recovery code, set a
  new password, scan the new QR code and confirm one 6 digit code. Save the
  new backup codes shown at the end. The old authenticator, old backup codes
  and old password stop working, all old sessions end, and the recovery code
  is used up. Log in with the new password and make a new recovery code from
  the dashboard.
- **Account made before recovery codes existed:** log in and click
  `Generate recovery code` on the dashboard. The new code is shown once;
  save it. The button shows only when the account has no active recovery
  code.
- Wrong recovery codes count toward the same lockout as wrong logins
  (`ADMIN_MAX_FAILURES`, `ADMIN_LOCKOUT_MS`) and `/admin/recover` is rate
  limited per IP like login (`LOGIN_RATE_MAX`, `LOGIN_RATE_WINDOW_MS`).

## Reset the admin account on the iMac (worst case)

If the recovery code is lost too, run this on the iMac itself. It clears the
admin account (password, authenticator, backup codes and recovery code) and
its sessions, so `/admin` goes back to the setup wizard and `SETUP_TOKEN`
works again:

```sh
docker exec napture-extension-shop node server.js reset-admin
```

A running server picks up the change on the next request, so no restart is
needed. Then open `https://shop.napture.xyz/admin` and set up the account
again with `SETUP_TOKEN`.

For a local run without Docker, run
`node ExtensionShop/server.js reset-admin` from the repo root (it uses
`ExtensionShop/.env` and the local data folder).

This command only works from inside the container or on the server. There is
no web route for it.

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | Listen address inside the container |
| `PORT` | `8791` | Listen port inside the container |
| `DATA_DIR` | `/data` (Docker) | Folder for `shop.json` and `uploads/` |
| `SETUP_TOKEN` | (empty) | Required to create the first admin account |
| `SITE_URL` | `https://shop.napture.xyz` | Base URL for canonical links and the install button |
| `TURNSTILE_SITE_KEY` | (empty) | Optional. Turnstile is on only when both keys are set |
| `TURNSTILE_SECRET_KEY` | (empty) | Optional. Server-only secret key |
| `HOST_PORT` | `8791` | Host port published on `127.0.0.1` by Compose |
| `SESSION_TTL_MS` | `43200000` | Admin session lifetime (12 hours) |
| `ADMIN_MAX_FAILURES` | `5` | Failed logins before a lockout |
| `ADMIN_LOCKOUT_MS` | `900000` | Lockout time (15 minutes) |
| `LOGIN_RATE_MAX` | `20` | Login attempts per IP per window |
| `LOGIN_RATE_WINDOW_MS` | `900000` | Login rate-limit window |
| `PUBLISH_RATE_MAX` | `5` | Publish submissions per IP per window |
| `PUBLISH_RATE_WINDOW_MS` | `3600000` | Publish rate-limit window (1 hour) |

Upload checks are fixed: zip up to 25 MB, at most 2000 files and 50 MB
unpacked, `manifest.json` at the zip root or in one top folder, Manifest V3
only; up to 5 screenshots (PNG, JPG or WebP, 2 MB each) checked by magic
bytes. Absolute paths, `..`, zip slips, symlinks and encrypted zips are
rejected.
