// Serves the built app (dist/, made by `vite build`) for the Desktop shortcut.
// It's faster than the dev server: production React, no module-by-module
// loading. It serves what the app needs from the dev server too: the isolation
// headers multi-threaded Stockfish needs, ci-reviews/ for importing reviews,
// and the GitHub routes from github-plugin.ts.
//
//   node scripts/serve.mjs [port]
import { createReadStream, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { githubApi } from '../github-plugin.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const dist = join(root, 'dist')
const port = Number(process.argv[2] ?? 5174)
const api = githubApi(root)

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
}

/** The file under `base` this URL path names, or null if it's outside it or isn't a file. */
function fileIn(base, urlPath) {
  const path = normalize(join(base, decodeURIComponent(urlPath)))
  // `root` comes from a directory URL and already ends in a separator; `dist` doesn't.
  if (!path.startsWith(base.endsWith(sep) ? base : base + sep)) return null
  try {
    const stat = statSync(path)
    return stat.isFile() ? { path, stat } : null
  } catch {
    return null
  }
}

const server = createServer((req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
  // The launcher checks for this to tell this server from a dev server on the same port.
  res.setHeader('X-Game-Review', 'build')

  const urlPath = (req.url ?? '/').split('?')[0]
  if (urlPath.startsWith('/api/github/')) {
    req.url = req.url.slice('/api/github'.length)
    return api(req, res)
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405
    return res.end()
  }

  const file = urlPath.startsWith('/ci-reviews/')
    ? fileIn(root, urlPath)
    : (fileIn(dist, urlPath) ?? (extname(urlPath) ? null : fileIn(dist, '/index.html')))
  if (!file) {
    res.statusCode = 404
    return res.end()
  }

  // Built assets have a content hash in their name, so they never change; the rest is revalidated.
  const hashed = urlPath.startsWith('/assets/')
  res.setHeader('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache')
  const modified = file.stat.mtime.toUTCString()
  res.setHeader('Last-Modified', modified)
  if (!hashed && req.headers['if-modified-since'] === modified) {
    res.statusCode = 304
    return res.end()
  }
  res.setHeader('Content-Type', types[extname(file.path).toLowerCase()] ?? 'application/octet-stream')
  res.setHeader('Content-Length', file.stat.size)
  if (req.method === 'HEAD') return res.end()
  createReadStream(file.path).pipe(res)
})

server.listen(port, 'localhost', () => console.log(`Game review on http://localhost:${port}/`))
