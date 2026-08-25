# Geo Go

Geo Go is a mobile-first shopping-list Progressive Web App designed for both personal and group shopping. It brings the shopping list, nearby shop discovery, reminders, navigation, shared activity, and purchase insights together in one place.

When the live radar is started, Geo Go matches active shopping items with relevant shops within 500 metres. Users can compare nearby shops, select a destination, preview a route, and open walking directions in Google Maps. Visual alerts and supported device features such as voice, sound, vibration, and system notifications help users remember what they need when a matching shop is nearby.

Geo Go also makes group shopping easier. Members can share a list through a cloud room or a four-digit PeerJS room, see who is currently shopping, mark items as **Bought** or **Cannot find**, follow recent activity, and review purchase analytics. The app can also be installed on supported phones and computers for a more app-like experience.

**Live app:** [https://geogo-app.vercel.app](https://geogo-app.vercel.app)

## Features

- Categorized shopping items with high and medium priorities
- Search and filters for quickly finding list items
- **Bought** and **Cannot find** item states
- Matching shop discovery within 500 metres
- Nearby shop selection, route preview, and Google Maps directions
- Visual, voice, sound, vibration, and system alerts where supported
- Real-time cloud rooms and four-digit PeerJS sharing
- Live shopper presence, room activity, and recent purchases
- Purchase analytics with CSV export
- Installable Progressive Web App support

## Run locally

You need Node.js 22.12 or later in the Node 22 release line. npm is included with Node.js.

```bash
git clone https://github.com/HiranthaDs/GeoGo.git
cd GeoGo
npm install
npm run dev
```

Open the **Local** URL printed by Vite, normally [http://localhost:5173](http://localhost:5173). If that port is already being used, Vite will automatically select another one. Press `Ctrl+C` to stop the server.

To open the development server from another device on the same network, use:

```bash
npm start
```

The network address uses plain HTTP, so browser location and notification features may require an HTTPS deployment when testing from another device.

## Production build

```bash
npm run build
npm run preview
```

The verified production files are created in the `dist` folder. Use the production preview when testing PWA installation or offline caching.

## Tests

```bash
npm test
```

This runs the project's default automated test suite.

## Technologies

Geo Go is built with JavaScript, Vite, Tailwind CSS, Firebase Authentication, Cloud Firestore, Leaflet, OpenStreetMap, CARTO, Overpass, OSRM, PeerJS, WebRTC, Chart.js, and standard Progressive Web App APIs.

## Browser support

Geo Go works best in a modern browser over HTTPS or localhost. Location access is needed for the nearby-shop radar. Voice, vibration, notifications, and PWA installation depend on browser and device support. Maps, shop search, routing, synchronization, and PeerJS connections require internet access.
