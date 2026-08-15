import { access, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'dist');

function invariant(condition, message) {
    if (!condition) throw new Error(`Build verification failed: ${message}`);
}

const html = await readFile(path.join(output, 'index.html'), 'utf8');
const serviceWorker = await readFile(path.join(output, 'service-worker.js'), 'utf8');
const manifest = JSON.parse(await readFile(path.join(output, 'manifest.json'), 'utf8'));
const moduleUrls = [...html.matchAll(/<script[^>]+type=["']module["'][^>]+src=["']([^"']+)["']/gi)]
    .map(match => match[1]);
const assetFiles = await readdir(path.join(output, 'assets'));
const stylesheetUrls = assetFiles
    .filter(file => file.endsWith('.css'))
    .map(file => `/assets/${file}`);

invariant(stylesheetUrls.length >= 2, 'the build does not contain the application and map stylesheets');
invariant(moduleUrls.length >= 1, 'the generated HTML does not link the application module');
invariant(html.includes('id="geo-go-boot-loader"'), 'the generated HTML is missing the styled startup screen');
invariant(/rel=["']manifest["'][^>]+href=["']\.\/manifest\.json["']/i.test(html), 'the manifest link is not portable across hosting paths');
invariant(manifest.start_url === './' && manifest.scope === './', 'the web app manifest is not scope-relative');
invariant(manifest.icons?.every(icon => String(icon.src).startsWith('./')), 'the web app manifest contains a root-bound icon');
invariant(manifest.icons?.every(icon => icon.type === 'image/png'), 'the installable app icons must use PNG assets');
invariant(html.includes('./assets/apple-touch-icon.png'), 'the generated HTML is missing its dedicated Apple touch icon');

const requiredInstallIcons = [
    { sizes: '192x192', purpose: 'any', width: 192 },
    { sizes: '512x512', purpose: 'any', width: 512 },
    { sizes: '192x192', purpose: 'maskable', width: 192 },
    { sizes: '512x512', purpose: 'maskable', width: 512 }
];
for (const required of requiredInstallIcons) {
    const icon = manifest.icons.find(candidate => (
        candidate.sizes === required.sizes
        && String(candidate.purpose || 'any').split(/\s+/).includes(required.purpose)
    ));
    invariant(icon, `the manifest is missing its ${required.sizes} ${required.purpose} icon`);
    const iconPath = path.join(output, String(icon.src).replace(/^\.\//, ''));
    const png = await readFile(iconPath);
    invariant(png.subarray(1, 4).toString('ascii') === 'PNG', `${icon.src} is not a PNG file`);
    invariant(
        png.readUInt32BE(16) === required.width && png.readUInt32BE(20) === required.width,
        `${icon.src} dimensions do not match its ${required.sizes} declaration`
    );
}
await access(path.join(output, 'assets', 'Logo.png'));
await access(path.join(output, 'assets', 'app-icon.png'));
await access(path.join(output, 'assets', 'apple-touch-icon.png'));

let foundApplicationStyles = false;
for (const url of stylesheetUrls) {
    const relativePath = url.replace(/^\//, '');
    const filePath = path.join(output, relativePath);
    await access(filePath);
    const fileStats = await stat(filePath);
    invariant(fileStats.size > 5000, `${url} is unexpectedly small`);
    const css = await readFile(filePath, 'utf8');
    invariant(!css.includes('@tailwind'), `${url} still contains uncompiled Tailwind directives`);
    if (css.includes('.btn-primary') && css.includes('.app-page') && css.includes('.mobile-bottom-nav')) {
        foundApplicationStyles = true;
    }
    invariant(serviceWorker.includes(url), `${url} is missing from the offline precache`);
}

invariant(foundApplicationStyles, 'the generated CSS is missing the Geo Go design system');
invariant(serviceWorker.includes("const CACHE_NAME = 'geogo-v20'"), 'the service-worker cache version is stale');

console.log(`Build verification: PASS (${stylesheetUrls.length} stylesheets, ${moduleUrls.length} application module)`);
