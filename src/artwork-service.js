// Only publish raster images. A remote page can request the current cover by
// revision, but cannot supply a destination URL or retrieve an earlier cover.
function rasterType(bytes) {
  const starts = (...prefix) => prefix.every((byte, i) => bytes[i] === byte)
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(137, 80, 78, 71, 13, 10, 26, 10)) return 'image/png'
  const tag = (offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length))
  if (['GIF87a', 'GIF89a'].includes(tag(0, 6))) return 'image/gif'
  if (tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP') return 'image/webp'
  if (tag(4, 4) === 'ftyp' && ['avif', 'avis'].includes(tag(8, 4))) return 'image/avif'
  return ''
}

export function createArtworkService(ctx, readPlayer, networkCall) {
  let current
  let lastSample = 0
  let revision = Date.now()

  function observe(url, sampledAt) {
    if (!ctx.http?.request || sampledAt < lastSample) return undefined
    lastSample = sampledAt
    if (!/^https?:\/\//i.test(url)) {
      current = undefined
      return undefined
    }
    if (url !== current?.url) current = { url, id: String(++revision) }
    return '/api/artwork?id=' + current.id
  }

  async function download(url) {
    const target = new URL(url)
    if (target.username || target.password) return null
    const { status, body } = await ctx.http.request({
      ...networkCall(),
      url,
      timeoutMs: 5000,
      responseType: 'arraybuffer',
    })
    if (status !== 200 || !body?.byteLength || body.byteLength > 1024 * 1024) return null
    const type = rasterType(new Uint8Array(body))
    return type ? { type, body } : null
  }

  async function read(id) {
    const empty = () => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
    const entry = current
    if (!entry || entry.id !== id) return empty()
    try {
      if ((await ctx.permissions.query({ key: 'cover-read' })).status !== 'granted') return empty()
      if ((await readPlayer()).track?.metadata?.artworkUrl !== entry.url || entry !== current) return empty()
      // Share one download across phones and retain only the current image.
      const pending = (entry.image ??= download(entry.url).catch(() => null))
      const image = await pending
      if (!image && entry.image === pending) entry.image = undefined
      if (!image || entry !== current) return empty()
      return new Response(new Uint8Array(image.body), { headers: {
        'content-type': image.type,
        'cache-control': 'private, max-age=60',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
      } })
    } catch {
      return empty()
    }
  }

  return { observe, read, clear() { current = undefined } }
}
