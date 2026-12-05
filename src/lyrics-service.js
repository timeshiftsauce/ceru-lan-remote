function trackKey(ref) {
  if (!ref?.providerId || ref.id == null) return ''
  return JSON.stringify([ref.providerId, String(ref.id), ref.connectionId || ''])
}

function project(document) {
  if (!document) return null
  return { lines: document.lines, offsetMs: document.offsetMs, plainText: document.plainText }
}

export function createLyricsService(ctx, readPlayer, lyricsCall) {
  let current = null
  let hostLyrics = null
  let lastSample = 0
  let revision = 0
  let version = 0

  function snapshot(ref, sampledAt) {
    const key = trackKey(ref)
    if (sampledAt >= lastSample) {
      lastSample = sampledAt
      if (!key) current = null
      else if (current?.key !== key) current = { key, revision: ++revision,
        document: trackKey(hostLyrics?.track) === key ? project(hostLyrics) : null }
    }
    return key && current?.key === key ? { track: current.revision, version } : null
  }

  async function readFallback(ref) {
    if (!ctx.music?.tracks?.lyrics) return { document: null }
    const { status } = await ctx.permissions.query({ key: 'lyrics-read' })
    if (status !== 'granted') return { document: null, permissionRequired: true }
    try {
      return { document: project(await ctx.music.tracks.lyrics(ref, lyricsCall())) }
    } catch {
      return { document: null }
    }
  }

  async function read(requestedTrack) {
    const entry = current
    if (!entry || entry.revision !== requestedTrack) return { document: null }
    const ref = (await readPlayer()).track?.ref
    if (current !== entry || trackKey(ref) !== entry.key) return { document: null }
    if (entry.document) return { document: entry.document }

    const request = (entry.fallback ??= readFallback(ref).catch(() => ({ document: null })))
    const fallback = await request
    if (!fallback.document && entry.fallback === request) entry.fallback = undefined
    if (current !== entry) return { document: null }
    return entry.document ? { document: entry.document } : fallback
  }

  function update(document) {
    hostLyrics = document
    if (current && trackKey(document?.track) === current.key) {
      current.document = project(document)
      version++
    }
  }

  function matches(ref, revision) {
    return current != null && current.revision === revision && current.key === trackKey(ref)
  }
  return { snapshot, read, update, matches }
}
