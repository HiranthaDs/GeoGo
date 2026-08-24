import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { defineConfig } from 'vite';

// Exclude host metadata and the worker itself from the worker's precache fingerprint.
const DEPLOYMENT_CONTROL_FILES = new Set(['/service-worker.js', '/_headers', '/_redirects']);

function listBuildFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? listBuildFiles(path) : [path];
  });
}

function buildFingerprint(files, output) {
  // Hash paths as well as bytes so adding, removing, or renaming an asset rolls
  // the cache even when another file happens to have identical contents.
  const hash = createHash('sha256');
  files.forEach(file => {
    hash.update(relative(output, file).split(sep).join('/'));
    hash.update('\0');
    hash.update(readFileSync(file));
    hash.update('\0');
  });
  return hash.digest('hex').slice(0, 12);
}

export default defineConfig({
  // Relative production assets allow the verified dist build to run both at
  // the hosting root and through a repository-root static server/Live Server.
  base: './',
  build: {
    rolldownOptions: {
      output: {
        // Keep large, independently cached libraries out of the application chunk.
        codeSplitting: {
          groups: [
            {
              name: 'firebase',
              test: /node_modules[\\/](@firebase|firebase)[\\/]/,
              priority: 2
            },
            {
              name: 'leaflet',
              test: /node_modules[\\/]leaflet[\\/]/,
              priority: 2
            },
            {
              name: 'peerjs',
              test: /node_modules[\\/](peerjs|eventemitter3|webrtc-adapter)[\\/]/,
              priority: 2
            }
          ]
        }
      }
    }
  },
  plugins: [{
    name: 'copy-pwa-root-assets',
    closeBundle() {
      const root = process.cwd();
      const output = resolve(root, 'dist');
      ['manifest.json'].forEach(file => {
        copyFileSync(resolve(root, file), resolve(output, file));
      });

      const buildFiles = listBuildFiles(output)
        .sort((left, right) => left.localeCompare(right));
      const precacheFiles = buildFiles.filter(file => {
        const url = `/${relative(output, file).split(sep).join('/')}`;
        return !DEPLOYMENT_CONTROL_FILES.has(url);
      });
      const buildAssets = precacheFiles
        .map(file => `/${relative(output, file).split(sep).join('/')}`);
      const cacheVersion = buildFingerprint(precacheFiles, output);
      const serviceWorkerSource = readFileSync(resolve(root, 'service-worker.js'), 'utf8');
      // Reject an unversioned cache name or empty precache if a marker is removed.
      if (!serviceWorkerSource.includes('__GEO_GO_BUILD_VERSION__')
        || !serviceWorkerSource.includes('/* INJECT_PRECACHE */ []')) {
        throw new Error('Service-worker build placeholders are missing.');
      }
      const serviceWorker = serviceWorkerSource
        .replace('__GEO_GO_BUILD_VERSION__', cacheVersion)
        .replace('/* INJECT_PRECACHE */ []', JSON.stringify(buildAssets));
      writeFileSync(resolve(output, 'service-worker.js'), serviceWorker);
    }
  }]
});
