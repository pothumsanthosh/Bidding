# AUCTION HUB

> **Tagline:** CREATE. COMPETE. CONQUER.

A universal, multi-tenant auction-event management platform enabling any individual, college, university, student club, technical association, or organization to create, customize, host, and manage live auction competitions.

Includes **ELECTRONIC AUCTION — THE BLIND BIDDING CHALLENGE** (IETE Student Forum) as its flagship configurable template.

---

## Quick Start

### 1. Install dependencies
```bash
npm install
```

### 2. Run Development Servers (Backend + Frontend)
```bash
npm run dev
```
- **Frontend (Vite):** `http://localhost:5173`
- **Backend API & WebSocket:** `http://localhost:4000`

### 3. Build & Run Full Test Suite
```bash
npm run build
npm run typecheck
npm test
```

---

## Seeded Local Demo Accounts
When starting the server for the first time, `seedInitialData` provisions:
- **Platform Owner:** `owner@auctionhub.io` / `OwnerPass123!`
- **Organizer (IETE Student Forum):** `iete@college.edu` / `OrganizerPass123!`
- **Team Captain (Silicon Titans):** `captain.alpha@college.edu` / `TeamPass123!`
- **Team Captain (Pulse Pioneers):** `captain.beta@college.edu` / `TeamPass123!`
- **Featured Event Invite Code:** `IETE-EA26`

---

## Documentation
- [Architecture Overview](docs/ARCHITECTURE.md)
- [Deployment & Firebase Guide](docs/DEPLOYMENT.md)
