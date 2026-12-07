import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'

const client = await build({ entryPoints: ['src/web/client.ts'], platform: 'browser', target: 'es2023',
  bundle: true, minify: true, write: false, logLevel: 'info' })
const css = await readFile('src/web/style.css', 'utf8')
await Promise.all([
  build({
    entryPoints: ['src/worker.ts'], platform: 'browser', format: 'esm', target: 'es2023',
    outfile: 'dist/worker.js', bundle: true, minify: true, logLevel: 'info',
    define: { __CLIENT__: JSON.stringify(client.outputFiles[0].text), __CSS__: JSON.stringify(css) },
  }),
  build({ entryPoints: ['mcp/server.ts'], platform: 'node', target: 'node24', format: 'esm',
    outfile: 'dist/mcp/server.js', bundle: true, packages: 'external', logLevel: 'info' }),
])
