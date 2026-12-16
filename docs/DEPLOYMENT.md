# Deployment Guide

## Option A — Self-Hosted Node.js + SQLite (Default)
1. Copy `.env.example` to `.env` (never commit `.env`) and configure required values:
   - `NODE_ENV=production`
   - `PORT` (default `4000`)
   - `DB_PATH` (default `./data/auction-hub.sqlite`)
   - `MEDIA_DIR` (default `<dirname(DB_PATH)>/media`)
   - `JWT_SECRET` (**required in production**, minimum 32 random characters; startup fails fast if missing, shorter than 32 chars, or set to an example placeholder)
   - Optional first-run bootstrap for Platform Owner (`CREATOR`): `BOOTSTRAP_CREATOR_EMAIL`, `BOOTSTRAP_CREATOR_PASSWORD` (min 8 chars), `BOOTSTRAP_CREATOR_NAME`
2. Security behavior in production:
   - Demo seed accounts (`creator@auctionhub.io`, `organizer@college.edu`, `user.alpha@college.edu`, `user.beta@college.edu`) are **never** seeded when `NODE_ENV=production` (even if `SEED_DEMO_DATA=true` is set).
   - Vite production builds (`vite build`) strip the **Quick Demo Accounts** login buttons and preset credentials from the frontend bundle (`import.meta.env.PROD === true`).
3. Build all workspaces:
   ```bash
   npm run build
   ```
4. Start backend:
   ```bash
   NODE_ENV=production npm --workspace=apps/server run start
   ```
5. Serve `apps/web/dist` behind Nginx, Caddy, or a CDN proxying `/api` and `/ws` to the Node server.

## Option B — Firebase Hosting + Firebase Auth & Analytics + Cloudinary + Node.js API (Recommended Split Architecture)
AUCTION HUB preserves SQLite, Express REST APIs, and WebSockets on the Node server while connecting to Firebase project `bidding-68450` (Hosting, Authentication, Analytics) and Cloudinary (media storage):

1. Deploy the Express + SQLite + WebSocket backend (`apps/server`) to a single-instance Node host / GCE VM with persistent disk:
   - Set `NODE_ENV=production`
   - Set `JWT_SECRET` (minimum 32 random chars)
   - Set `FIREBASE_PROJECT_ID=bidding-68450`
   - Set `MEDIA_STORAGE_PROVIDER=cloudinary`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_FOLDER=auction-hub`
   - Set `CORS_ORIGIN=https://bidding-68450.web.app,https://bidding-68450.firebaseapp.com`
   - Optional `TRUST_PROXY` (defaults to `1` in production for single reverse-proxy hop; supports `1-10`, `loopback`, `uniquelocal`, or comma-separated CIDRs; `true` is rejected)
2. Configure frontend build environment variables in `.env` (never commit `.env`):
   - `VITE_API_BASE_URL=https://<your-api-domain>`
   - `VITE_WS_BASE_URL=wss://<your-api-domain>`
   - `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_DATABASE_URL`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_MEASUREMENT_ID`
3. In Firebase Console (`bidding-68450`) -> **Authentication -> Sign-in method**:
   - Enable **Google** and/or **Email/Password** providers.
   - Ensure `bidding-68450.web.app`, `bidding-68450.firebaseapp.com`, and `localhost` are in **Authorized domains**.
4. Build and deploy ONLY Hosting from the project root when ready:
   ```bash
   npm run build
   firebase deploy --only hosting
   ```

### Initial Platform Owner (`CREATOR`) Setup via Firebase Admin SDK
1. In Firebase Console (`bidding-68450`), download a Service Account JSON key (**Project Settings -> Service Accounts -> Generate new private key**) and store it **outside** the repository (or keep it gitignored as `*serviceAccount*.json`). *(On GCE with an attached service identity, `FIREBASE_USE_ADC=true` can be used instead.)*
2. Point `GOOGLE_APPLICATION_CREDENTIALS` to that JSON path (or provide `FIREBASE_SERVICE_ACCOUNT_JSON` via environment variable).
3. Set `CREATOR_INIT_PASSWORD` temporarily in your shell environment (or omit it to enter a hidden masked password interactively in the terminal) and run:
   ```bash
   npm run init:creator
   ```
   This initializes/links the single `CREATOR` user (`pothumsanthosh@gmail.com`) in Firebase Authentication, assigns custom claim `{ role: "CREATOR" }` on the backend, and links its Firebase UID to the single SQLite `CREATOR` row.
4. Immediately clear `CREATOR_INIT_PASSWORD` from your shell if used, and sign in exclusively at `/creator/login` using email and password (public Creator signup and Google Sign-In for Creator are disabled).

> **Note on `firebase/` directory & Firestore:** `firebase/firestore.rules`, `firebase/firestore.indexes.json`, and `firebase/functions/` are reference artifacts only. Live AUCTION HUB state runs authoritatively on SQLite + WebSockets, and Cloud Firestore remains unused.
