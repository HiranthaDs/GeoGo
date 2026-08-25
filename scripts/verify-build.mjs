import { access, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

// Post-build contract test: reject deploys with missing imports, incomplete PWA
// assets, stale cache markers, or Vercel settings that can serve stale content.
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'dist');

function invariant(condition, message) {
    if (!condition) throw new Error(`Build verification failed: ${message}`);
}

const html = await readFile(path.join(output, 'index.html'), 'utf8');
const serviceWorker = await readFile(path.join(output, 'service-worker.js'), 'utf8');
const manifest = JSON.parse(await readFile(path.join(output, 'manifest.json'), 'utf8'));
const vercelConfig = JSON.parse(await readFile(path.join(root, 'vercel.json'), 'utf8'));
const packageConfig = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const requiredHeroImages = [
    { file: 'highpriority.png', width: 1080, height: 1313 },
    { file: 'midpriority.png', width: 638, height: 775 },
    { file: 'cannotfind.png', width: 883, height: 1076 },
    { file: 'gotocart.png', width: 1080, height: 1313 }
];
const moduleUrls = [...html.matchAll(/<script[^>]+type=["']module["'][^>]+src=["']([^"']+)["']/gi)]
    .map(match => match[1]);
const assetFiles = await readdir(path.join(output, 'assets'));
const stylesheetUrls = assetFiles
    .filter(file => file.endsWith('.css'))
    .map(file => `/assets/${file}`);

invariant(stylesheetUrls.length >= 2, 'the build does not contain the application and map stylesheets');
invariant(moduleUrls.length >= 1, 'the generated HTML does not link the application module');
for (const moduleUrl of moduleUrls) {
    const relativePath = moduleUrl.split(/[?#]/, 1)[0].replace(/^\.\//, '').replace(/^\//, '');
    invariant(relativePath.endsWith('.js'), `the application entry is not JavaScript (${moduleUrl})`);
    await access(path.join(output, relativePath));
}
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
for (const required of requiredHeroImages) {
    const relativeUrl = `/assets/hero images/${required.file}`;
    const filePath = path.join(output, 'assets', 'hero images', required.file);
    const png = await readFile(filePath);
    invariant(
        png.length >= 24
            && png[0] === 0x89
            && png[1] === 0x50
            && png[2] === 0x4e
            && png[3] === 0x47,
        `${relativeUrl} is not a PNG file`
    );
    invariant(
        png.readUInt32BE(16) === required.width && png.readUInt32BE(20) === required.height,
        `${relativeUrl} dimensions do not match ${required.width}x${required.height}`
    );
    invariant(serviceWorker.includes(JSON.stringify(relativeUrl)), `${relativeUrl} is missing from the offline precache`);
}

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
const javascriptFiles = assetFiles.filter(file => file.endsWith('.js'));
const referencedHeroImages = new Set();
for (const javascriptFile of javascriptFiles) {
    const filePath = path.join(output, 'assets', javascriptFile);
    const source = await readFile(filePath, 'utf8');
    invariant(!/^\s*<(?:!doctype|html)/i.test(source), `${javascriptFile} contains HTML instead of JavaScript`);

    // Follow emitted relative imports so a stale hash cannot pass verification
    // merely because the top-level HTML entry still exists.
    const importUrls = [...source.matchAll(/(?:from\s*|import\s*\()\s*["'](\.[^"']+)["']/g)]
        .map(match => match[1].split(/[?#]/, 1)[0]);
    for (const importUrl of importUrls) {
        const importedPath = path.resolve(path.dirname(filePath), importUrl);
        invariant(importedPath.startsWith(`${output}${path.sep}`), `${javascriptFile} imports outside dist (${importUrl})`);
        await access(importedPath);
    }

    invariant(serviceWorker.includes(`/assets/${javascriptFile}`), `/assets/${javascriptFile} is missing from the offline precache`);
    requiredHeroImages.forEach(required => {
        if (source.includes(`./assets/hero%20images/${required.file}`)) referencedHeroImages.add(required.file);
    });
}
invariant(
    requiredHeroImages.every(required => referencedHeroImages.has(required.file)),
    `the application bundle is missing encoded hero image paths (${[...referencedHeroImages].join(', ') || 'none found'})`
);

const cacheName = serviceWorker.match(/const CACHE_NAME = '([^']+)'/)?.[1] || '';
invariant(/^geogo-[a-f0-9]{12}$/.test(cacheName), `the service-worker cache name is not build-specific (${cacheName || 'missing'})`);
invariant(!serviceWorker.includes('__GEO_GO_BUILD_VERSION__'), 'the service-worker build version was not injected');

function deploymentHeader(source, key) {
    const rule = vercelConfig.headers?.find(candidate => candidate.source === source);
    return rule?.headers?.find(header => header.key?.toLowerCase() === key.toLowerCase())?.value || '';
}

invariant(vercelConfig.framework === 'vite', 'Vercel is not configured for Vite');
invariant(vercelConfig.buildCommand === 'npm run build', 'Vercel is not configured to run the verified production build');
invariant(vercelConfig.outputDirectory === 'dist', 'Vercel is not configured to publish dist');
invariant(packageConfig.engines?.node === '22.x', 'Vercel does not have a Vite-compatible Node version pinned');
invariant(!vercelConfig.rewrites?.length, 'the hash-routed app must not rewrite missing assets to index.html');
invariant(/nosniff/i.test(deploymentHeader('/(.*)', 'X-Content-Type-Options')), 'Vercel content-type protection is missing');
invariant(/strict-origin-when-cross-origin/i.test(deploymentHeader('/(.*)', 'Referrer-Policy')), 'Vercel referrer protection is missing');
invariant(/no-cache/i.test(deploymentHeader('/', 'Cache-Control')), 'Vercel root HTML caching is unsafe');
invariant(/no-cache/i.test(deploymentHeader('/index.html', 'Cache-Control')), 'Vercel index HTML caching is unsafe');
invariant(/no-cache/i.test(deploymentHeader('/service-worker.js', 'Cache-Control')), 'the service worker must be revalidated on every deploy');
invariant(deploymentHeader('/service-worker.js', 'Service-Worker-Allowed') === '/', 'the service-worker scope header is missing');
invariant(/no-cache/i.test(deploymentHeader('/manifest.json', 'Cache-Control')), 'the web app manifest must be revalidated');
invariant(/immutable/i.test(deploymentHeader('/assets/(.*)', 'Cache-Control')), 'Vercel immutable asset caching is missing');

console.log(`Build verification: PASS (${stylesheetUrls.length} stylesheets, ${javascriptFiles.length} JavaScript assets, cache ${cacheName})`);
