// Production server for the static LMC site. Serves dist/ from memory, applies
// dist/_headers and dist/_redirects, and has no dependencies.
import { createServer } from "node:http"
import { readdir, readFile } from "node:fs/promises"
import { extname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { brotliCompress, gzip } from "node:zlib"

const canonicalHost = "leadmycompany.com"
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
  ".webp": "image/webp",
}
const compressible = new Set([".html", ".css", ".js", ".txt", ".xml", ".svg"])

function parseHeaders(text) {
  const rules = []
  for (const line of text.split("\n")) {
    if (!line.trim()) continue
    if (!/^\s/.test(line)) rules.push({ prefix: line.trim().replace(/\*$/, ""), headers: {} })
    else {
      const split = line.indexOf(":")
      rules.at(-1).headers[line.slice(0, split).trim().toLowerCase()] = line.slice(split + 1).trim()
    }
  }
  return rules
}

export async function createSiteServer(directory) {
  const root = resolve(directory)
  const files = new Map()
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith("_") && entry.parentPath === root) continue
    const path = join(entry.parentPath, entry.name)
    const name = `/${relative(root, path).split(sep).join("/")}`
    const extension = extname(name)
    const body = await readFile(path)
    files.set(name.replace(/(^|\/)index\.html$/, "$1"), {
      type: types[extension] ?? "application/octet-stream",
      body,
      br: compressible.has(extension) ? await promisify(brotliCompress)(body) : null,
      gzip: compressible.has(extension) ? await promisify(gzip)(body) : null,
    })
  }
  const rules = parseHeaders(await readFile(join(root, "_headers"), "utf8"))
  const redirects = new Map((await readFile(join(root, "_redirects"), "utf8")).split("\n").filter(line => line.trim())
    .map(line => { const [from, to, status] = line.trim().split(/\s+/); return [from, { to, status: Number(status) }] }))

  return createServer((request, response) => {
    let url
    try { url = new URL(request.url, "http://site.invalid") } catch { response.writeHead(400).end(); return }
    const path = url.pathname
    const host = (request.headers.host ?? "").toLowerCase().replace(/:\d+$/, "")
    if (path === "/health") { response.writeHead(200, { "content-type": "text/plain" }).end("ok"); return }

    const headers = {}
    for (const rule of rules) if (path.startsWith(rule.prefix)) Object.assign(headers, rule.headers)
    // Only the real domain may appear in search results, never a preview address.
    if (host !== canonicalHost) headers["x-robots-tag"] = "noindex, nofollow"

    if (!["GET", "HEAD"].includes(request.method)) { response.writeHead(405, { ...headers, allow: "GET, HEAD" }).end(); return }
    if (host === `www.${canonicalHost}`) { response.writeHead(301, { ...headers, location: `https://${canonicalHost}${path}${url.search}` }).end(); return }
    const redirect = redirects.get(path)
    if (redirect) { response.writeHead(redirect.status, { ...headers, location: redirect.to + url.search }).end(); return }

    const found = files.get(path)
    const file = found ?? files.get("/404.html")
    if (!found) delete headers["cache-control"]
    headers["cache-control"] ??= found ? "public, max-age=300" : "no-store"
    headers["content-type"] = file.type
    let body = file.body
    if (file.br) {
      headers.vary = "Accept-Encoding"
      const accepted = request.headers["accept-encoding"] ?? ""
      const encoding = /\bbr\b/.test(accepted) ? "br" : /\bgzip\b/.test(accepted) ? "gzip" : null
      if (encoding) { body = file[encoding]; headers["content-encoding"] = encoding }
    }
    let status = found ? 200 : 404
    // Safari plays audio and video only from a server that answers byte ranges.
    if (file.type === "video/mp4" || file.type === "audio/mpeg") {
      headers["accept-ranges"] = "bytes"
      const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "")
      if (range && (range[1] || range[2])) {
        const size = body.length
        const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
        const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
        if (start > end) { response.writeHead(416, { ...headers, "content-range": `bytes */${size}` }).end(); return }
        status = 206
        headers["content-range"] = `bytes ${start}-${end}/${size}`
        body = body.subarray(start, end + 1)
      }
    }
    headers["content-length"] = body.length
    response.writeHead(status, headers)
    response.end(request.method === "HEAD" ? undefined : body)
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await createSiteServer(fileURLToPath(new URL("./dist", import.meta.url)))
  const port = Number(process.env.PORT ?? 3000)
  server.listen(port, "0.0.0.0", () => console.log(`LMC site listening on ${port}`))
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => { server.close(() => process.exit(0)); server.closeIdleConnections() })
}
