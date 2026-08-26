# Geo Go

Geo Go is a mobile-first shopping-list Progressive Web App (PWA). It provides categorized shopping lists, nearby-shop detection, routes, reminders, real-time sharing, live shopping activity, and purchase analytics.

- Live app: [https://geogo-app.vercel.app](https://geogo-app.vercel.app)
- GitHub `dev` branch: [https://github.com/HiranthaDs/GeoGo/tree/dev](https://github.com/HiranthaDs/GeoGo/tree/dev)
- User guide: [User manual.txt](./User%20manual.txt)

## Requirements

- Node.js 22.12.0 or later in the Node 22 release line (`22.x`)
- npm, which is installed with Node.js
- A current browser such as Chrome, Edge, Firefox, or Safari
- Internet access to install dependencies and use online app features
- Git only if using setup method 2

Check the installed versions in a terminal:

```powershell
node --version
npm --version
```

The Node.js version must be at least `v22.12.0` and lower than `v23.0.0`. The instructions below use Windows PowerShell, but the same `npm` commands work in macOS and Linux terminals.

Choose only one of the following setup methods.

## 1. Run the downloaded GitHub ZIP (campus submission)

This is the recommended method for campus assessment. The submitted file is the unchanged `GeoGo-dev.zip` archive downloaded from the GitHub `dev` branch. Git software is not required to run it.

1. Obtain `GeoGo-dev.zip` using either source:

   - For campus assessment, download the submitted ZIP from the campus portal.
   - To obtain the same archive directly, open the [Geo Go `dev` branch](https://github.com/HiranthaDs/GeoGo/tree/dev), select **Code**, then **Download ZIP**, or use the [direct ZIP link](https://github.com/HiranthaDs/GeoGo/archive/refs/heads/dev.zip).

2. Right-click `GeoGo-dev.zip` and select **Extract All**. Do not run the project from inside the compressed ZIP preview.
3. Open the extracted `GeoGo-dev` folder.
4. Confirm that the folder directly contains `package.json` and `package-lock.json`.
5. Right-click an empty area in that folder and select **Open in Terminal**.
6. Install the exact dependency versions recorded in the lockfile:

   ```powershell
   npm ci
   ```

7. Start the development server:

   ```powershell
   npm run dev
   ```

8. Open the **Local** URL displayed in the terminal, normally [http://localhost:5173](http://localhost:5173).
9. Press `Ctrl+C` in the terminal to stop the server.

The GitHub ZIP does not contain Git history, the `.git` directory, ignored AI-assistant metadata, local configuration, caches, or `node_modules`. The `npm ci` command recreates `node_modules` from `package-lock.json`.

## 2. Run with Git clone

This method requires Git, Node.js, npm, and internet access.

1. Open a terminal in the parent folder where the project should be downloaded.
2. Clone the `dev` branch and enter the project folder:

   ```powershell
   git clone --branch dev --single-branch https://github.com/HiranthaDs/GeoGo.git
   cd GeoGo
   ```

3. Install the dependencies and start the app:

   ```powershell
   npm ci
   npm run dev
   ```

4. Open the **Local** URL displayed in the terminal, normally [http://localhost:5173](http://localhost:5173).
5. Press `Ctrl+C` to stop the server.

Both setup methods use only files committed and pushed to the remote `dev` branch. Local-only, ignored, and uncommitted files are not included in the GitHub ZIP or a Git clone.

## Important startup notes

- Always extract a ZIP before using it.
- Run every command from the folder that contains `package.json`.
- Run `npm ci` before starting the project for the first time.
- Do not double-click `index.html`; Geo Go must be served through Vite.
- A separate `.env` file is not required for the submitted project.
- If port 5173 is already occupied, Vite selects another port. Open the exact **Local** URL printed in the terminal.

If PowerShell reports that `npm.ps1` cannot be loaded because script execution is disabled, use the Windows command shim instead:

```powershell
npm.cmd ci
npm.cmd run dev
```

## Prepare the campus submission ZIP

1. Make sure every final project file is committed and pushed to the GitHub `dev` branch. A GitHub ZIP contains only the files already pushed to that branch.
2. Open the [Geo Go `dev` branch](https://github.com/HiranthaDs/GeoGo/tree/dev).
3. Select **Code**, then **Download ZIP**, or use the [direct `dev` branch ZIP link](https://github.com/HiranthaDs/GeoGo/archive/refs/heads/dev.zip).
4. Keep the downloaded `GeoGo-dev.zip` file as the campus submission. Do not add `.git`, `node_modules`, local `.env` files, AI-assistant metadata, or caches to it.
5. Before submitting, extract a test copy and follow method 1 from step 3 to verify that the downloaded archive works independently.
6. Upload the verified `GeoGo-dev.zip` file to the campus portal.

Confirm that the GitHub ZIP contains `README.md`, `User manual.txt`, `package.json`, `package-lock.json`, `src`, `public`, `styles`, all root configuration files, and the other required project assets. Keep `package-lock.json`; it allows the assessor to reproduce the exact dependency versions with `npm ci`.

## Build and test

Run the automated test suite:

```powershell
npm test
```

Create and verify a production build:

```powershell
npm run build
```

The generated production files are placed in `dist`.

Preview the production build:

```powershell
npm run preview
```

Open the URL displayed by Vite, normally [http://localhost:4173](http://localhost:4173). Press `Ctrl+C` to stop the preview server.

## Open on another device

To expose the development server to another device on the same local network, run:

```powershell
npm start
```

Open the **Network** URL displayed by Vite on the other device. If Windows Firewall asks for permission, allow Node.js on **Private networks** only.

The LAN address normally uses plain HTTP. Browsers may block location, notifications, Google sign-in, and PWA installation on a non-secure LAN address. Use the live HTTPS app for complete feature testing.

## Main features

- Shopping items with High, Medium, and Low priorities
- Search plus status and priority filters
- Bought, Cannot find, restore, and delete actions
- Matching-shop discovery within 500 metres
- Shop selection, route preview, and Google Maps walking directions
- Visual, voice, sound, vibration, and system alerts where supported
- Device-only, four-digit nearby, cloud, and hybrid sharing
- Live shopper presence and room activity
- Purchase analytics, lifetime history, and CSV export
- Installable PWA with cached application files and offline device data

See [User manual.txt](./User%20manual.txt) for complete feature instructions.

## Common commands

| Command | Purpose |
| --- | --- |
| `npm ci` | Install the exact locked dependencies |
| `npm run dev` | Start the local development server |
| `npm start` | Start development with a LAN Network URL |
| `npm test` | Run the automated test suite |
| `npm run build` | Build and verify the production files |
| `npm run preview` | Preview the production build |

## Project structure

| Path | Purpose |
| --- | --- |
| `index.html` | Application shell and shared dialogs |
| `src/` | Application logic, services, routes, and views |
| `styles/` | Main application styling |
| `public/` | Icons, logo, and interface images |
| `scripts/` | Build verification and smoke-test scripts |
| `tests/` | Automated tests |
| `dist/` | Generated production build |
| `service-worker.js` | PWA caching and notification worker |
| `firebase.json` and `firestore.rules` | Firebase configuration and access rules |

## Configuration and browser permissions

The project includes the public Firebase web configuration required by the submitted app, so a separate `.env` file is not needed.

Google sign-in, cloud rooms, maps, nearby-shop searches, routes, and PeerJS connections require internet access. Location, notifications, speech, vibration, and application installation depend on browser permissions and device support. Use `http://localhost` or an HTTPS deployment for features that require a secure browser context.

## Troubleshooting

### `node` or `npm` is not recognized

Install Node.js 22.x, close and reopen the terminal, then run `node --version` and `npm --version` again.

### `npm.ps1` cannot be loaded

Use `npm.cmd ci` and `npm.cmd run dev`. This avoids changing the Windows execution policy.

### The normal port is busy

Vite automatically displays a different **Local** URL. Open the exact URL shown in the terminal.

### Location or Google sign-in does not work

Use `http://localhost` or the live HTTPS app, allow the required browser permissions, and do not open the app using a `file://` address.

### No nearby shops appear

Add an active item, select its correct category, allow precise location access, and confirm internet access. Shop results also depend on the available OpenStreetMap data.

## Technologies

JavaScript, Vite, Tailwind CSS, Firebase Authentication, Cloud Firestore, Leaflet, OpenStreetMap, CARTO, Overpass, OSRM, PeerJS, WebRTC, Chart.js, and Progressive Web App APIs.

## License

ISC
