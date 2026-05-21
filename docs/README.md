# FMGE Rotation Tracker — static build for GitHub Pages

A phone-first, single-page version of the FMGE intern rotation tracker. No
backend, no login. All data lives in the browser's IndexedDB on the device.

## Deploy on GitHub Pages

1. Commit and push this `docs/` folder to `main` (or wherever your default branch is).
2. On GitHub: **Settings → Pages → Build and deployment**
   - **Source**: Deploy from a branch
   - **Branch**: `main` / `/docs`
3. Save. After ~1 minute the site is live at
   `https://<your-username>.github.io/<repo-name>/`.

The `.nojekyll` file tells Pages to serve files as-is.

## Preview locally

Any static-file server works. With Python already in this repo:

```
python -m http.server 8001 --directory docs
```

Then open <http://localhost:8001/>. The first load fetches `data/departments.json`
and seeds IndexedDB; subsequent loads are instant.

## What's in the box

- **Dashboard** — totals + per-intern progress bars
- **Interns** — add / edit / delete, view rotation timeline
- **Departments** — toggle which departments are active candidates for auto-generation
- **Add Rotation** — manual entry with live conflict check + override
- **Generate Next / Full Year** — auto-fill empty blocks respecting the no-repeat rule
- **CSV import / export** — from the **⋮** menu in the top bar
- **Reset all data** — wipes IndexedDB and re-seeds default departments

## Important caveats vs. the full FastAPI app

This static build trades features for offline-capable simplicity:

- **Single device.** Data is stored in IndexedDB on whichever browser you use.
  Open the site on a different phone and you get a fresh empty database.
  Use **Export CSV** to back up, **Import CSV** to restore on another device.
- **No login.** Anyone with the URL sees their own browser's data (which is
  empty until they add it).
- **No daily-shift scheduling.** This app only tracks intern rotation blocks.
  The full FastAPI app under `/app` has the seven-agent scheduling engine,
  employees/departments/schedules CRUD, simulation, etc.
- **No server-side validation.** Constraints are enforced in JavaScript only.

If multi-user / multi-device data is ever needed, deploy the FastAPI version
to Render/Railway/Fly instead.

## File map

```
docs/
├── index.html              Single-page shell, four sections
├── manifest.webmanifest    PWA install metadata
├── .nojekyll               Tell Pages to skip Jekyll processing
├── css/app.css             Mobile-first stylesheet (bottom nav, sheet modal)
├── js/db.js                IndexedDB wrapper (3 stores)
├── js/core.js              Business logic: eligibility, generate, CSV
├── js/app.js               Routing + views + event handlers
└── data/departments.json   Seed list of medical departments
```

## "Add to Home Screen" on iOS / Android

After deploying to Pages, open the site on the phone:

- **iOS Safari**: tap the share icon → *Add to Home Screen*
- **Android Chrome**: top-right menu → *Add to Home screen* / *Install app*

It then opens fullscreen like a native app, courtesy of the
`manifest.webmanifest` and `display: standalone`.
