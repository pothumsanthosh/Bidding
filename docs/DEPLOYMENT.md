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

## Option B — Firebase Hosting + Firestore + Cloud Functions
The `firebase/` directory includes:
- `firebase/firebase.json`
- `firebase/firestore.rules` (tenant isolation, role-based access, server-only writes to official balances & blind bids)
- `firebase/firestore.indexes.json`
- `firebase/functions/` (Cloud Functions entry wrapping `@auction-hub/shared`)

To deploy to a Firebase project:
```bash
cd firebase
firebase login
firebase use <your-project-id>
firebase deploy --only firestore:rules,firestore:indexes,hosting,functions
```
