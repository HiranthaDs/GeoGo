# Geo Go

<<<<<<< ours
Geo Go is a collaborative shopping-list PWA with a 500 m geofence radar. It discovers shops that match active list categories, lets the user choose or change a destination, draws a resilient route, and provides visual, vibration, system, and spoken shopping reminders.

## How it works

1. Shopping items are saved on the device and synchronized through Firebase or a nearby peer room when sharing is enabled.
2. The live radar requests precise GPS updates and combines fresh map results with the local shop cache.
3. Shops inside 500 m are matched against the active item categories and ordered by distance.
4. A newly entered shop triggers one alert cycle; ordinary GPS updates then refresh distances and the route without repeating it.
5. The service worker caches the production shell for fast reloads, while versioned assets prevent an old deployment from replacing the current interface.

## Main features

- Exact 500 m nearby-shop filtering with a coverage-safe local map cache
- Accurate-GPS gating so approximate IP locations remain browse-only and cannot trigger false proximity alerts
- One immediate shop-found alert followed by a user-controlled, nearest-first shop chooser
- Persistent nearby list, clickable named markers, and silent route selection without duplicate alerts
- Change Shop, clear selection, retry route, recenter, and Google Maps walking directions
- Female-voice preference when a compatible device voice is installed
- Immediate shop-specific speech with the shop name, distance, and matching items
- Foreground banner, chime, vibration, system alert, and failed-speech retry
- Detailed room-wide Analytics with date, item, category, and shopper filters; KPIs; line/doughnut/bar charts; rankings; buyer-profile purchase history; insights; and filtered CSV export
- Real-time Analytics for standalone, local-room, and Firebase cloud shopping history, with explicit live/reconnecting status and durable retry
- Standalone persistence plus simultaneous Firebase cloud and nearby peer synchronization through one hybrid room model
- Account-bound joined-room sessions and caches that restore after reload without leaking one Google account's room into another
- Named member invitations by any active cloud member, Google profile photos, pending/active presence, join/leave feedback, and scoped cloud/nearby removal controls
- Shared **Cannot find** item tags with the reporting member, selected shop context, one-tap undo, and cart status filters
- Live **Shopping now** room presence with authenticated per-user/per-device Firestore state, member names, profile photos, device types, exact start clock plus elapsed time, a purple stop control, acknowledged cloud publishing, server-timestamp leases, hybrid cloud/nearby device merging, visible sync/retry state, listener recovery, GPS/resume reconciliation, mobile-background protection, clock-skew handling, and passive stale-session expiry
- Three-way completion dialog with **Bought**, **Cannot find**, and Cancel actions plus clean, highlighted item restoration
- A combined Recent purchases feed for every room member, plus a complete uncapped lifetime purchase ledger and an append-only real-time room audit log recording who added, bought, deleted, restored, or could not find an item, with profile pictures, device types derived by `deviceIdentity.js`, shopping-session state, and invitation activity
- Home shows exactly the four newest room actions; **See more activity** opens the complete log in Analytics
- Host-controlled permanent history clearing with a room-wide cutoff that preserves concurrently created purchases; non-host taps receive an explicit permission message and shared history otherwise remains saved indefinitely, including automatic online outbox retries
- Full cart, purchase-history, and roster hydration for newly joined members, including legacy-email invite activation, multiple connected devices per signed-in nearby member, automatic reconnection, separate cloud/nearby leave flows, and a local relay that forwards guest changes into the durable cloud cart
- Transactional cloud cart merging, deletion tombstones, room revisions, account-scoped offline snapshots, and persistent cloud/nearby mutation outboxes with acknowledgements and replay so a disconnected purchase cannot be lost or reverted by an older room snapshot
- Installable PWA output with versioned, production-asset precaching and notification click-through
- Locally bundled Tailwind, Leaflet, PeerJS, lightweight SVG icons, and lazily loaded Chart.js
- Owner-only live member-state writes, member-scoped Firestore room/history reads, append-only audit records, and escaped untrusted UI content
- Responsive phone-first navigation, contextual next actions, duplicate-item prevention, and connection timeout feedback
- Development service-worker cleanup to prevent stale cached CSS from corrupting the Vite interface
- Automated boundary, deduplication, and voice behavior tests

## Run locally
=======
Geo Go is a collaborative shopping-list Progressive Web App (PWA). It helps individuals, families, and groups organize shopping items, share lists in real time, find relevant shops within 500 m, and receive reminders while shopping.

## Live App

Geo Go is hosted on Vercel: [Open Geo Go](https://geogo-app.vercel.app)

## Setup

### Requirements

- Node.js 22
- npm
- A modern browser with location support

### Run locally

Open the project folder in a terminal, then run:
>>>>>>> theirs

```bash
npm install
npm start
```

<<<<<<< ours
Open the displayed localhost URL. Add shopping items, open **Map**, enable **Voice**, and press **Start live radar**. Browser location, audio, and notification permissions may be required. Detailed voice configuration remains available under **Sharing**; the Map keeps only the simple Voice On/Off control.

Geo Go should normally be opened through the Vite URL printed by `npm start`. If VS Code Live Server is used instead, run `npm run build` first; the startup
 loader automatically switches to the verified files in `dist/` so Tailwind, fonts, icons, and application modules still load correctly. A stale development server must be restarted after PostCSS or Tailwind configuration changes.

## Deploy to Netlify

Connect the repository to Netlify and keep `netlify.toml` at the repository root. It pins Node 22, runs `npm run build`, and publishes only `dist/`. Geo Go uses hash routes, so it intentionally has no catch-all SPA rewrite; missing JavaScript and CSS must remain real 404 responses instead of being replaced with HTML.

The checked-in Firebase web configuration lets a clean Netlify build start without a local `.env`. To deploy a fork against another Firebase project, set the complete `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, and `VITE_FIREBASE_APP_ID` set in Netlify; `VITE_FIREBASE_MEASUREMENT_ID` is optional. Add the deployed Netlify or custom hostname to Firebase Authentication's authorized domains before testing Google sign-in.

For a manual deploy, run `npm ci` and `npm run build`, then upload the contents of `dist/` rather than the repository root. After upgrading an existing deployment from an older service worker, use Netlify's **Clear cache and deploy site** once.

## Verify

```bash
npm test
npm run test:emulator
npm run build
npm run smoke:mobile
npm run smoke:static
npm audit
```

The emulator suite starts an isolated Firestore instance and verifies purchase plus live-radar synchronization with separate host/member accounts under the real security rules. The production bundle is written to `dist/`. Firebase Hosting is configured to serve that directory with SPA rewrites.

## Sharing lifecycle

- Any active cloud member can add another member by name and Google email. The new member is **Pending** until Geo Go activates that signed-in account.
- Cloud and nearby sharing can run together. Any cloud member can host a nearby PIN, and guest mutations are committed through that relay into the same cloud cart.
- Both memberships are remembered independently. Reloading restores the cloud listener and reconnects or recreates the saved nearby session.
- **Leave cloud** and **Leave nearby** use separate confirmations. Leaving one channel never silently disconnects the other.
- Cloud hosts can remove cloud access or close the cloud room; nearby hosts can disconnect a nearby device or stop their relay. The latest list remains cached on each device.

The updated membership, lifetime analytics, and activity-log rules must be deployed with the app:

```bash
firebase deploy --only firestore:rules,firestore:indexes,hosting
```

## PWA installation

Build and serve `dist/` from HTTPS (or use localhost during development), open **Sharing**, and select **Install Geo Go**. On Android, Chromium opens its trusted native installer; the user still confirms the browser-owned prompt. On iPhone or iPad, Geo Go shows a three-step guide for Share → Add to Home Screen → Add, including the Safari fallback when the action is unavailable. Once installed, the same row reports that Geo Go is available from the device home screen.

## Browser limitations

Spoken alerts use the browser's Web Speech API and work while the app is active in the foreground. Installed voice names vary by operating system; Geo Go prefers a known female English voice, exposes a manual voice picker, and falls back to the best compatible local voice. Background or locked-screen delivery uses system notifications because browser speech synthesis is not available from service workers. If precise GPS is unavailable, Geo Go clearly labels the location as approximate and pauses 500 m alerts until accuracy improves.
=======
Open the local URL shown in the terminal. For the complete experience, allow precise location and notification permissions when the browser requests them.

Firebase is already configured for this project. No `.env` file, database migration, or seed data is required for local setup.

To create and preview a production build locally:

```bash
npm run build
npm run preview
```

## Features

- **Smart shopping lists:** Add categorized items, set priorities, search and filter the list, and prevent accidental duplicates.
- **Item status tracking:** Mark items as **Bought** or **Cannot find**, and restore them when needed.
- **500 m live radar:** Use precise location data to find nearby shops that match the categories of active shopping items.
- **Maps and directions:** Select a shop, view nearby locations and walking routes, or open the destination in Google Maps.
- **Shopping reminders:** Receive on-screen, spoken, sound, vibration, and system notifications when a matching shop is nearby.
- **Real-time sharing:** Synchronize lists through Firebase cloud rooms or connect to a nearby room using a four-digit PIN.
- **Accounts and invitations:** Sign in with Google, invite members, and manage shared shopping rooms.
- **Live member activity:** See who is currently shopping and follow shared list activity and recent purchases.
- **Analytics:** Explore purchase history with filters, charts, rankings, shopper insights, and CSV export.
- **Installable PWA:** Install Geo Go on supported devices and use locally saved data with service-worker caching.
>>>>>>> theirs
