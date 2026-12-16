# AUCTION HUB — Production Deployment Runbook (`bidding-68450`)

## Selected Architecture (Option A + Cloudinary Media)
- **Frontend:** Firebase Hosting (`https://bidding-68450.web.app`, `https://bidding-68450.firebaseapp.com`) — Spark/free compatible
- **Authentication:** Firebase Authentication (`Email/Password` + `Google` for Organizer/User; `Email/Password` only for single `CREATOR`)
- **Analytics:** Firebase Analytics (browser-only, gated on `isSupported()` + `VITE_FIREBASE_MEASUREMENT_ID`)
- **Media Storage:** **Cloudinary** (`type: "private"` authenticated delivery mediated exclusively by the Express backend via `MEDIA_STORAGE_PROVIDER=cloudinary`, keeping sealed `QUESTION_IMAGE` RBAC intact). Firebase Storage is **not** required.
- **Backend & Real-Time:** Single-instance Google Compute Engine (GCE) Linux VM running Node.js/Express + WebSocket (`ws`) behind Caddy/Nginx TLS (`https://` + `wss://`)
- **Database:** Existing SQLite (`WAL` mode, `BEGIN IMMEDIATE` transactions) stored on an attached persistent SSD disk (`/var/lib/auction-hub/auction-hub.sqlite`) with scheduled `.backup` snapshots via `deploy/backup-sqlite.sh`. *(Existing Cloud Firestore remains untouched and unused.)*

---

## Step 1 — Prerequisites & Credentials
1. **Cloudinary Account:** Copy `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` from your Cloudinary Dashboard (stored only in backend environment variables; never committed or exposed in `VITE_*`).
2. **Firebase Console (`bidding-68450`) Authentication:**
   - **Authentication -> Sign-in method:** Ensure **Email/Password** and **Google** are enabled.
   - **Authentication -> Settings -> Authorized domains:** Confirm `bidding-68450.web.app` and `bidding-68450.firebaseapp.com` are listed.
3. **Google Cloud Compute Engine (`bidding-68450`) + HTTPS/WSS Domain:**
   - Requires Cloud Billing enabled on `bidding-68450` for the GCE VM, persistent SSD disk, and static IP.
   - Point an `A` record (e.g., `api.yourdomain.com`, or `<STATIC_IP>.sslip.io`) to the GCE VM static IP so Caddy/Nginx can obtain Let's Encrypt TLS certificates for HTTPS & WSS.

---

## Step 2 — Provision GCE VM & Persistent Disk
- **Machine type:** `e2-small` (2 vCPU, 2 GB RAM) or `e2-micro`
- **OS & Disk:** Debian 12 / Ubuntu 24.04 LTS, `20–30 GB` balanced persistent SSD (`/var/lib/auction-hub`)
- **Firewall Rules:** Allow TCP `80` and TCP `443` only; restrict `22` (SSH); **never expose port `4000` publicly**.
- **Service Identity:** Attach a GCE service account (no downloaded key file needed for backend token checks when using `FIREBASE_USE_ADC=true`).

---

## Step 3 — Configure & Start Backend on the VM
1. Install Node.js 22+ LTS, Git, `sqlite3`, and Caddy (or Nginx + Certbot).
2. Clone `https://github.com/pothumsanthosh/Bidding.git` into `/opt/auction-hub`, then run:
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
   MEDIA_STORAGE_PROVIDER=cloudinary
   CLOUDINARY_CLOUD_NAME=<your-cloud-name>
   CLOUDINARY_API_KEY=<your-api-key>
   CLOUDINARY_API_SECRET=<your-api-secret>
   CLOUDINARY_FOLDER=auction-hub
   ```
4. Install `deploy/auction-hub.service` and `deploy/Caddyfile`, start services (`systemctl enable --now auction-hub caddy`), and schedule `deploy/backup-sqlite.sh` via cron.

---

## Step 4 — Database & Cloudinary Media Migration
- **Empty DB:** Initialize the single `CREATOR` (`pothumsanthosh@gmail.com`) safely via `init:creator:prod`.
- **Migrating existing SQLite + media:**
  1. Transfer verified SQLite snapshot (`VACUUM INTO` / `.backup`) to `/var/lib/auction-hub/auction-hub.sqlite` (`chmod 600`, owned by `auctionhub`) and copy local `media/*` rollback files to `/var/lib/auction-hub/media/`.
  2. Run `MEDIA_STORAGE_PROVIDER=cloudinary npm --workspace=apps/server run migrate:media:prod` to upload & byte-verify all local `media_assets` (including SVG question diagrams) into Cloudinary private storage while preserving local rollback copies.

---

## Step 5 — Deploy Firebase Hosting
From project root (`C:\Users\HP\Desktop\Bidding`):
1. Build frontend with production API & WebSocket URLs:
   ```powershell
   $env:VITE_API_BASE_URL = "https://<your-backend-domain>"
   $env:VITE_WS_BASE_URL = "wss://<your-backend-domain>"
   npm.cmd run build
   ```
2. Verify `apps/web/dist` has no `localhost` URLs, then deploy Hosting only:
   ```powershell
   firebase.cmd deploy --only hosting --project bidding-68450
   ```
