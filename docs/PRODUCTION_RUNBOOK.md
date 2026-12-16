# AUCTION HUB — Production Deployment Runbook (`bidding-68450`)

## Selected Architecture (Phase 2 — Option A)
- **Frontend:** Firebase Hosting (`https://bidding-68450.web.app`, `https://bidding-68450.firebaseapp.com`)
- **Authentication:** Firebase Authentication (`Email/Password` + `Google` for Organizer/User; `Email/Password` only for single `CREATOR`)
- **Analytics:** Firebase Analytics (browser-only, gated on `isSupported()` + `VITE_FIREBASE_MEASUREMENT_ID`)
- **Media Storage:** Firebase Storage (`bidding-68450.firebasestorage.app`) mediated exclusively by the Express backend via Firebase Admin SDK (`firebase/storage.rules` denies direct public access)
- **Backend & Real-Time Engine:** Single-instance Google Compute Engine (GCE) Linux VM running Node.js/Express + WebSocket (`ws`) behind Caddy/Nginx TLS (`https://` + `wss://`)
- **Database:** Existing SQLite (`WAL` mode, `BEGIN IMMEDIATE` transactions) stored on an attached persistent SSD disk (`/var/lib/auction-hub/auction-hub.sqlite`) with automated `.backup` snapshots via `deploy/backup-sqlite.sh`

> **Why Option A instead of Cloud Run + SQLite:** Cloud Run containers are stateless and can autoscale to multiple instances, which breaks SQLite file locking and loses ephemeral filesystem writes. A single GCE VM with a persistent disk preserves transactional integrity, WebSocket rooms, and zero-downtime data compatibility without rewriting to Firestore.

---

## Step 1 — Prerequisites Requiring User Approval / Console Actions
1. **Firebase / Google Cloud Billing (`Blaze` Plan):** Required for Cloud Storage for Firebase (`bidding-68450.firebasestorage.app`) and Google Compute Engine VMs + persistent disk.
2. **Domain / Subdomain for HTTPS & WSS:** Point an `A` record (e.g., `api.yourdomain.com`) to the GCE VM's static external IP so Caddy/Nginx can obtain free Let's Encrypt TLS certificates (browsers block `http://`/`ws://` calls from `https://bidding-68450.web.app`).
3. **Firebase Console (`bidding-68450`):**
   - **Build -> Storage -> Get Started:** Choose a region (e.g., `asia-south1` or `us-central1`) to provision `bidding-68450.firebasestorage.app`.
   - **Build -> Authentication -> Sign-in method:** Ensure **Email/Password** and **Google** are enabled.
   - **Authentication -> Settings -> Authorized domains:** Confirm `bidding-68450.web.app` and `bidding-68450.firebaseapp.com` are listed.

---

## Step 2 — Provision GCE VM & Persistent Disk (Recommended Specs)
- **Machine type:** `e2-small` (2 vCPU, 2 GB RAM) or `e2-micro` (for light load; `e2-small` recommended for 50–100 concurrent students + image proxying)
- **OS:** Debian 12 / Ubuntu 24.04 LTS
- **Boot / Data Disk:** 20–30 GB balanced persistent SSD (`pd-balanced`), mounted or dedicated directory `/var/lib/auction-hub`
- **Service Identity:** Attach a dedicated Google Cloud service account (`auction-hub-backend@bidding-68450.iam.gserviceaccount.com`) with minimum roles:
  - `roles/storage.objectAdmin` (scoped to `bidding-68450.firebasestorage.app` for Admin media reads/writes/deletes)
  - `roles/firebaseauth.viewer` (or default token verification project access)
  - *(No downloaded JSON private-key file required on the VM when using `FIREBASE_USE_ADC=true`!)*
- **Firewall Rules:** Allow TCP `80` (ACME challenge/HTTP redirect) and TCP `443` (HTTPS + WSS) only; restrict `22` (SSH) to admin IP or IAP; **never expose port `4000` publicly**.

---

## Step 3 — Install & Configure Backend on the VM
1. Install Node.js 22+ LTS, Git, `sqlite3`, and Caddy (or Nginx + Certbot).
2. Clone `https://github.com/pothumsanthosh/Bidding.git` into `/opt/auction-hub` and run:
   ```bash
   npm ci
   npm run build
   ```
3. Create `/etc/auction-hub/server.env` (`chmod 600`):
   ```env
   NODE_ENV=production
   PORT=4000
   DB_PATH=/var/lib/auction-hub/auction-hub.sqlite
   MEDIA_DIR=/var/lib/auction-hub/media
   JWT_SECRET=<generate 48-byte random hex>
   CORS_ORIGIN=https://bidding-68450.web.app,https://bidding-68450.firebaseapp.com
   TRUST_PROXY=1
   FIREBASE_PROJECT_ID=bidding-68450
   FIREBASE_USE_ADC=true
   MEDIA_STORAGE_PROVIDER=firebase
   FIREBASE_STORAGE_BUCKET=bidding-68450.firebasestorage.app
   ```
4. Install `deploy/auction-hub.service` (`/etc/systemd/system/auction-hub.service`), enable and start it:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now auction-hub
   ```
5. Install `deploy/Caddyfile` (`/etc/caddy/Caddyfile` with your `api.yourdomain.com`) and reload Caddy (`sudo systemctl reload caddy`).
6. Schedule `deploy/backup-sqlite.sh` via root/service cron every 6 hours (plus optional `gsutil cp` / `gcloud storage cp` to a separate private backup bucket).

---

## Step 4 — Initialize Production Creator & Migrate Media (If Copying Existing DB)
- **Empty production DB:** Initialize the single Creator (`pothumsanthosh@gmail.com`) safely on the VM:
  ```bash
  sudo -u auctionhub DB_PATH=/var/lib/auction-hub/auction-hub.sqlite FIREBASE_USE_ADC=true node /opt/auction-hub/apps/server/dist/scripts/initCreator.js --reset-password
  ```
- **Migrating existing SQLite + local media:**
  1. Create an online snapshot of your local DB (`sqlite3 auction-hub.sqlite ".backup 'auction-hub-prod.sqlite'"`) and verify integrity (`PRAGMA integrity_check;`).
  2. Copy `auction-hub-prod.sqlite` -> `/var/lib/auction-hub/auction-hub.sqlite` and local `media/*` -> `/var/lib/auction-hub/media/` (owned by `auctionhub:auctionhub`, `chmod 600` on SQLite).
  3. Run `npm --workspace=apps/server run migrate:media:prod` to copy & verify all local media into `bidding-68450.firebasestorage.app` while preserving local rollback copies.

---

## Step 5 — Deploy Firebase Storage Rules & Hosting
From the project root (`C:\Users\HP\Desktop\Bidding`):
1. Build frontend with production API & WebSocket URLs in `.env` (or environment):
   ```powershell
   $env:VITE_API_BASE_URL = "https://api.yourdomain.com"
   $env:VITE_WS_BASE_URL = "wss://api.yourdomain.com"
   npm.cmd run build
   ```
2. Verify `apps/web/dist` contains zero `localhost` references.
3. Deploy rules and hosting after review:
   ```powershell
   firebase.cmd deploy --only storage,hosting
   ```
