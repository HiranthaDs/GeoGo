# Geo Go

Geo Go is a grocery shopping PWA I made to help families manage their shopping lists. Users can share lists, find nearby shops, get reminders, view routes, and check their purchase history.

**Live app:** [https://geogo-app.vercel.app](https://geogo-app.vercel.app)

**User manual:** [User manual.txt](./User%20manual.txt)

## Main features

- Add, search, filter, complete, and restore grocery items.
- Find nearby shops using location and geofencing.
- View routes and open walking directions.
- Receive in-app and voice reminders, with optional system notifications.
- Share a list using a nearby PIN or a signed-in family room.
- View purchase history and analytics.

## How to run the project

These steps are for Windows. If you received the project as a ZIP file, extract it before starting.

### 1. Extract the project

Open the extracted folder and make sure it contains:

```text
package.json
package-lock.json
index.html
src
public
```

Do not run the project from inside the ZIP file, and do not open `index.html` directly in the browser.

### 2. Check Node.js and npm

Open Command Prompt or PowerShell and run:

```powershell
node --version
npm --version
```

This project needs Node.js 22.12.0 or a newer 22.x version. npm is included with Node.js.

If Node.js is not installed, install it with Winget:

```powershell
winget install --id OpenJS.NodeJS.22 --exact --source winget --accept-package-agreements --accept-source-agreements
```

If Winget is not available, download Node.js 22.x from [the official Node.js website](https://nodejs.org/en/download).

After installing Node.js, close the terminal, open it again, and repeat the version checks.

### 3. Open the project folder in a terminal

Open the extracted folder in File Explorer. Right-click an empty area and select **Open in Terminal**.

You can also move to the folder manually:

```powershell
cd "C:\path\to\project-folder"
```

Make sure the terminal is in the folder that directly contains `package.json` and `package-lock.json`.

### 4. Install the packages

Run:

```powershell
npm ci
```

This needs an internet connection. It installs the versions saved in `package-lock.json` and creates a clean `node_modules` folder.

### 5. Start the project

Run:

```powershell
npm run dev
```

Vite will show a Local URL, normally:

```text
http://localhost:5173/
```

Open the exact Local URL shown in the terminal. Vite may use a different port if `5173` is already being used.

If PowerShell says that `npm.ps1` cannot be loaded, use these commands instead:

```powershell
npm.cmd ci
npm.cmd run dev
```

## Running the project later

After the packages have been installed, only this command is normally needed:

```powershell
npm run dev
```

Run `npm ci` again only if `node_modules` was deleted, the project dependencies changed, or the project was copied to another computer.

To stop the project, return to the terminal and press `Ctrl + C`.

## Other commands

Run the tests:

```powershell
npm test
```

Create a production build:

```powershell
npm run build
```

Preview the production build:

```powershell
npm run preview
```

Open the Local URL shown by Vite, normally [http://localhost:4173](http://localhost:4173).

## Important notes

- Use a current Chrome or Edge browser on `localhost` or HTTPS.
- Location permission is needed for live radar, distances, and proximity alerts.
- Notification permission is optional. In-app alerts can still work if it is denied.
- Internet access is needed to install packages and use maps, shop searches, routes, sign-in, and sharing.
- A Google account is only needed for cloud sharing.
- No `.env` file is needed to run this project. The Firebase web configuration is already included.

## Troubleshooting

- **`node` or `npm` is not recognised:** Close and reopen the terminal after installing Node.js. If it still does not work, restart Windows and check the versions again.
- **PowerShell blocks `npm.ps1`:** Use `npm.cmd ci` and `npm.cmd run dev`.
- **`package.json` cannot be found:** The terminal is in the wrong folder. Open the folder that directly contains `package.json`.
- **Package installation fails:** Check the internet connection, confirm that Node.js is 22.12.0 or newer within 22.x, and run `npm ci` again.
- **The app does not open on port 5173:** Open the exact Local URL shown in the terminal because Vite may have selected another port.
- **Location does not work:** Use the localhost URL, allow precise location in the browser and Windows settings, then refresh the page.
- **Notifications do not work:** Allow notifications in the browser site settings, check the device volume or focus mode, and refresh the page.
