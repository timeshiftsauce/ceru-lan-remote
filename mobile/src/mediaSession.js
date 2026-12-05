const system = navigator.mediaSession
const actions = ['play', 'pause', 'nexttrack', 'previoustrack', 'seekto', 'seekforward', 'seekbackward']
let installed = false
let registered = []
let lastMetadata, lastTimeline

export function updateSystemMedia(track, playing, positionMs, durationMs, dispatch) {
  if (!system) return
  if (!installed) {
    for (const name of actions) {
      try {
        system.setActionHandler(name, details => dispatch(name, details))
        registered.push(name)
      } catch { /* Each platform supports a different set of transport controls. */ }
    }
    installed = true
  }
  const cover = track.artworkPath || track.artwork
  const fields = { title: track.title, artist: track.artist, album: track.album,
    artwork: cover ? [{ src: cover }] : [] }
  const key = JSON.stringify(fields)
  if (lastMetadata !== key && typeof MediaMetadata === 'function') {
    try { system.metadata = new MediaMetadata(fields) }
    catch { system.metadata = new MediaMetadata({ ...fields, artwork: [] }) }
    lastMetadata = key
    lastTimeline = null
  }
  system.playbackState = playing ? 'playing' : 'paused'
  const now = performance.now()
  const expected = lastTimeline && lastTimeline.position + (lastTimeline.playing ? now - lastTimeline.time : 0)
  if (lastTimeline && lastTimeline.playing === playing && lastTimeline.duration === durationMs &&
      Math.abs(positionMs - expected) < 250) return
  try {
    if (Number.isFinite(durationMs) && durationMs > 0) system.setPositionState?.({
      duration: durationMs / 1000, playbackRate: 1,
      position: Math.max(0, Math.min(durationMs, positionMs)) / 1000,
    })
    else system.setPositionState?.()
  } catch { /* Some browsers expose transport controls without a timeline. */ }
  lastTimeline = { position: positionMs, duration: durationMs, time: now, playing }
}

export function clearSystemMedia() {
  if (!installed) return
  installed = false
  for (const name of registered) system.setActionHandler(name, null)
  registered = []
  lastMetadata = lastTimeline = undefined
  system.metadata = null
  system.playbackState = 'none'
  try { system.setPositionState?.() } catch { /* No timeline support. */ }
}
