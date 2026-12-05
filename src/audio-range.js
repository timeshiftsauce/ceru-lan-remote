// Only the output session can supply a resolved media URL. A browser supplies
// a byte range, never an upstream address or headers.
const CHUNK = 256 * 1024

export async function serveAudio(request, media, fetchBytes) {
  if (!media) return new Response(null, { status: 404 })
  const range = request.headers.get('range')
  const match = range && /^bytes=(\d*)-(\d*)$/i.exec(range)
  const invalid = total => new Response(null, {
    status: 416, headers: total == null ? {} : { 'content-range': 'bytes */' + total },
  })
  if (range && (!match || (!match[1] && !match[2]) ||
    match.slice(1).some(value => value && !Number.isSafeInteger(Number(value))))) return invalid()

  let complete
  let validator
  let total
  let type
  async function read(from, to) {
    const headers = { ...media.headers, Range: 'bytes=' + from + '-' + to, 'Accept-Encoding': 'identity' }
    if (validator) headers['If-Range'] = validator
    const result = await fetchBytes(media.url, headers, request.signal)
    const data = new Uint8Array(result.body)
    const h = result.headers
    if (result.status === 416 && total == null) {
      const size = /^bytes \*\/(\d+)$/.exec(h['content-range'])
      total = size ? Number(size[1]) : undefined
      return null
    }
    if (result.status === 200 && total == null && data.length) {
      // A small non-ranging response fits the host's binary response limit.
      complete = data
      total = data.length
    } else {
      const bytes = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(h['content-range'])
      if (result.status !== 206 || !bytes || Number(bytes[1]) !== from ||
        !Number.isSafeInteger(Number(bytes[3])) || Number(bytes[3]) <= Number(bytes[2]) ||
        Number(bytes[2]) !== Math.min(to, Number(bytes[3]) - 1) ||
        data.length !== Number(bytes[2]) - from + 1 || !data.length ||
        (total != null && total !== Number(bytes[3]))) throw Error('音源未提供有效的音频分段')
      total = Number(bytes[3])
    }
    validator ??= h.etag && !h.etag.startsWith('W/') ? h.etag : h['last-modified']
    type ??= /^(audio\/|video\/mp4\b|application\/(ogg|octet-stream)\b)/i.test(h['content-type'] || '')
      ? h['content-type'] : 'application/octet-stream'
    return data
  }
  try {
    const suffix = match && !match[1]
    let offset = Number(match?.[1] || 0)
    const requestedEnd = !suffix && match?.[2] ? Number(match[2]) : Infinity
    if (offset > requestedEnd || (suffix && !Number(match[2]))) return invalid()
    let first = await read(offset, request.method === 'HEAD' || suffix ? offset : Math.min(offset + CHUNK - 1, requestedEnd))
    if (!first || offset >= total) return invalid(total)
    if (suffix) {
      offset = Math.max(0, total - Number(match[2]))
      first = null
    }
    const end = Math.min(requestedEnd, total - 1)
    const headers = {
      'accept-ranges': 'bytes', 'content-type': type, 'content-length': String(end - offset + 1),
      'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    }
    if (range) headers['content-range'] = 'bytes ' + offset + '-' + end + '/' + total
    const body = request.method === 'HEAD' ? null : new ReadableStream({
      async pull(controller) {
        const to = Math.min(end, offset + CHUNK - 1)
        const bytes = complete ? complete.subarray(offset, to + 1) : first ?? await read(offset, to)
        first = null
        controller.enqueue(bytes)
        offset += bytes.length
        if (offset > end) controller.close()
      },
    })
    return new Response(body, { status: range ? 206 : 200, headers })
  } catch {
    return new Response('音源暂时无法提供音频分段', { status: 502 })
  }
}
