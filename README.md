# Geo Go

Geo Go is a mobile-first shopping-list Progressive Web App with nearby-shop detection, reminders, routes, real-time sharing, and purchase analytics.

**Live hosted app:** [https://geogo-app.vercel.app](https://geogo-app.vercel.app)

**User guide:** [User manual.txt](./User%20manual.txt)

## Run from the Submitted ZIP

These instructions are for a new Windows PC using the renamed GitHub source archive `2433350-artifact.zip`.

### 1. Extract the Project

1. Obtain `2433350-artifact.zip`.
2. Right-click the file and select **Extract All**.
3. Open the extracted folder that directly contains `package.json` and `package-lock.json`.

Do not run the project from inside the compressed ZIP and do not open `index.html` directly.

### 2. Install Node.js and npm

Open PowerShell and install Node.js 22.x:

```powershell
winget install --id OpenJS.NodeJS.22 --exact --source winget --accept-package-agreements --accept-source-agreements
```

Approve the Windows installation prompt, then close and reopen PowerShell. Node.js includes a compatible version of npm; no separate npm installer is required.

Check that both commands work:

```powershell
node --version
npm.cmd --version
```

Node.js must be `v22.12.0` or newer, but below `v23`. The npm command must print a version number.

If `winget` is unavailable, use the [official Node.js installer](https://nodejs.org/en/download), select Node.js 22.x, keep the default options, and then run the npm commands above.

### 3. Install Geo Go Dependencies

The ZIP intentionally excludes `node_modules` because it is generated, very large, and can be recreated from `package-lock.json`.

1. In File Explorer, open the extracted folder that contains `package.json` and `package-lock.json`.
2. Right-click an empty area in that folder and select **Open in Terminal**.
3. Confirm that PowerShell is in the correct folder:

   ```powershell
   Get-Location
   Test-Path .\package.json
   Test-Path .\package-lock.json
   ```

   Both `Test-Path` commands must display `True`. If either displays `False`, open the correct extracted folder before continuing.

4. Confirm that Node.js and npm are available:

   ```powershell
   node --version
   npm.cmd --version
   ```

5. Install the exact locked dependencies:

   ```powershell
   npm.cmd ci
   ```

   Keep the terminal open until npm finishes. The first installation requires internet access and may take several minutes.

6. Confirm that the dependency folder was created:

   ```powershell
   Test-Path .\node_modules
   ```

   The result must display `True`. Geo Go is now ready to start.

`npm.cmd ci` installs all runtime libraries and development tools listed in `package.json` using the exact versions in `package-lock.json`. Do not download `node_modules` or install React or other packages separately.

### 4. Start Geo Go

In the same terminal, run:

```powershell
npm.cmd run dev
```

Open the **Local** URL shown in the terminal, normally [http://localhost:5173](http://localhost:5173). If that port is busy, open the different Local URL displayed by Vite.

Allow location and notification permissions if requested. Press `Ctrl+C` in the terminal to stop the app.

## Optional Verification

After installing the dependencies, these commands can verify the submitted project:

```powershell
npm.cmd test
npm.cmd run build
```

To preview the verified production build, run:

```powershell
npm.cmd run preview
```

Open the URL shown in the terminal, normally [http://localhost:4173](http://localhost:4173), and press `Ctrl+C` when finished.

## Troubleshooting

- **`node` or `npm.cmd` is not recognized:** Close and reopen the terminal. If necessary, restart Windows and repeat the version checks.
- **`package.json` cannot be found:** Open the correct extracted folder before running the npm commands.
- **Dependencies do not install:** Confirm internet access and the required Node.js version, then run `npm.cmd ci` again.
- **Location or notifications do not work:** Use the Local URL, allow the browser permissions, and refresh the page.
- **Environment file:** No `.env` file is required for this submitted version.

Internet access is required to install dependencies and use maps, routes, authentication, cloud sharing, and nearby sharing.
