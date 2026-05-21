---
name: project-static-pages-build
description: This repo has two coexisting deployments — a FastAPI app under /app and a static SPA under /docs for GitHub Pages.
metadata:
  type: project
---

This repo now has **two parallel deployables**:

1. **`/app`** — original FastAPI server (FMGE Phase 1–4 features, login, multi-tenant, SQLite/Postgres, 7 scheduling agents). Deployed via Render config in commit history.
2. **`/docs`** — static SPA for GitHub Pages. Mobile-first. IndexedDB only. Covers **only** the FMGE intern rotation feature (no daily scheduling, no employees CRUD, no login).

**Why:** User explicitly chose Path B (Pages-only static SPA) because Render free sleeps. The static build trades multi-device/multi-user for instant load on mobile.

**How to apply:** When making changes for the user, ask which target before editing — the two trees do NOT share code. Changes to the constraint logic must be made in **both** [app/services/intern_service.py](app/services/intern_service.py) AND [docs/js/core.js](docs/js/core.js) to stay in sync. Schema in [docs/js/db.js](docs/js/db.js) (IndexedDB, 3 stores) intentionally diverges from the SQLAlchemy models (no users, no employees, simplified intern).

**Deploy:** Pages source = `main` branch, `/docs` folder. The `.nojekyll` file disables Jekyll. See [docs/README.md](docs/README.md).
