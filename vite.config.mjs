import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { defineConfig } from 'vite';

function listBuildFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? listBuildFiles(path) : [path];
  });
}

export default defineConfig({
  // Relative production assets allow the verified dist build to run both at
  // the hosting root and through a repository-root static server/Live Server.
  base: './',
  build: {
    rolldownOptions: {
      output: {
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

      const buildAssets = listBuildFiles(output)
        .map(file => `/${relative(output, file).split(sep).join('/')}`)
        .filter(file => file !== '/service-worker.js');
      const serviceWorker = readFileSync(resolve(root, 'service-worker.js'), 'utf8')
        .replace('/* INJECT_PRECACHE */ []', JSON.stringify(buildAssets));
      writeFileSync(resolve(output, 'service-worker.js'), serviceWorker);
    }
  }]
});
