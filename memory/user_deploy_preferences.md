---
name: user-deploy-preferences
description: User's hosting preferences for this project — wants no-cold-start static hosting; project is primarily accessed from mobile.
metadata:
  type: user
---

User prefers **GitHub Pages over Render free tier** because Render free sleeps after 15 min (~30s cold start is unacceptable on mobile). The Roster Shift Allocator project is **primarily accessed from smartphones**, so mobile-first UI matters more than full feature parity. They accepted a single-device static SPA that drops the full scheduling engine in favor of always-instant load. See [[project-static-pages-build]] for what was built.
