import { defineConfig } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'edgar-tieout',
    entrypoint: 'dist/worker.js',
    compatibilityDate: '2026-11-01',
    workersDev: true,
    previewUrls: true,
  },
})
