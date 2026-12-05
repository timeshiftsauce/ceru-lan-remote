import { reactive } from 'vue'
import { showToast } from 'vant'
import { api } from './api'

export const browserPlayback = reactive({
  session: 0, other: 0, busy: false, playing: false, volume: 1, duration: 0, dlna: '',
})
let owner, audio, seq = 0, heartbeat, lastReport = 0, generation = 0
let held, sending = false, dirty = false, seekPending = false, bufferTimer
let lastMediaTime = -1, lastMovement = 0
let nextTrack
let returning = false
// Prime the same audio element in the device button's user gesture (iOS).
const silence = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQIAAAAAAA=='
const key = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')
const local = browserPlayback
const wantsPlayback = () => Boolean(audio && !audio.paused && !audio.ended && !audio.error)
export const browserPosition = () => held?.positionMs ?? Math.round((audio?.currentTime || 0) * 1000)

function state() {
  if (held) return held
  const positionMs = browserPosition()
  const now = performance.now()
  if (positionMs !== lastMediaTime) {
    lastMediaTime = positionMs
    lastMovement = now
  }
  const durationMs = Number.isFinite(audio?.duration) ? Math.round(audio.duration * 1000) : 0
  const wantsPlay = wantsPlayback()
  const buffering = wantsPlay && (now - lastMovement >= 1500 ||
    ((audio.seeking || audio.readyState < 3) && now - lastMovement >= 500))
  return { positionMs, durationMs, ended: Boolean(audio?.ended), buffering, playing: wantsPlay && !buffering }
}
function reset() {
  clearInterval(heartbeat)
  clearTimeout(bufferTimer)
  local.session = 0
  local.playing = false
  local.duration = 0
  held = null
  if (audio) {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
}
export function observeOutput(output) {
  if (!output || output.generation < generation) return
  generation = output.generation
  local.dlna = output.dlna || ''
  if (!local.busy && local.session && output.session !== local.session) reset()
  local.other = output.session !== local.session ? output.session : 0
  if (output.returnRequested && output.session === local.session && !local.busy) {
    void returnDesktop().catch(error => showToast(error.message))
  }
}
async function report(force = false, seek = false) {
  if (!local.session || returning) return
  local.playing = !held && wantsPlayback()
  seekPending ||= seek
  if (!force && Date.now() - lastReport < 950) return
  dirty = true
  if (sending) return
  sending = true
  try {
    while (dirty && local.session) {
      dirty = false
      lastReport = Date.now()
      const jump = seekPending
      seekPending = false
      const result = await api.output({ action: 'sync', owner, session: local.session, seq: ++seq, seek: jump, ...state() })
      observeOutput(result)
    }
  } catch {
    // Direct audio can continue during an outage. Check who owns playback on reconnect.
    void api.state().then(data => observeOutput(data.output)).catch(() => {})
  } finally { sending = false }
}
function getAudio() {
  if (audio) return audio
  audio = new Audio()
  audio.preload = 'auto'
  audio.setAttribute('playsinline', '')
  function update(seek = false) {
    clearTimeout(bufferTimer)
    if (!held) void report(true, seek)
  }
  function buffer() {
    clearTimeout(bufferTimer)
    // A normal seek emits seeking/waiting even for already buffered media.
    // Only stop the silent follower if the browser actually stays stalled.
    state()
    bufferTimer = setTimeout(() => update(), 520)
  }
  audio.addEventListener('waiting', buffer)
  audio.addEventListener('seeking', buffer)
  audio.addEventListener('playing', () => { lastMovement = performance.now(); update() })
  audio.addEventListener('seeked', () => {
    lastMovement = performance.now()
    update(true)
    if (audio.readyState < 3) buffer()
  })
  audio.addEventListener('pause', () => update())
  audio.addEventListener('timeupdate', () => { if (!held) void report() })
  audio.addEventListener('ended', () => {
    if (audio.ended && local.session && !local.busy) void nextTrack?.('ended').catch(error => showToast(error.message))
  })
  audio.addEventListener('error', () => {
    if (local.session && !local.busy) {
      update()
      showToast('浏览器播放中断，澜音已收到暂停请求')
    }
  })
  audio.src = silence
  void audio.play().catch(() => {})
  return audio
}
function until(element, event, ready, start) {
  return new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer)
      element.removeEventListener(event, done)
      element.removeEventListener('error', fail)
      if (error) reject(error)
      else resolve()
    }
    const done = () => { if (ready()) finish() }
    const fail = () => finish(Error('浏览器无法读取或解码这首歌'))
    const timer = setTimeout(() => finish(Error('等待音频加载超时')), 12000)
    element.addEventListener(event, done)
    element.addEventListener('error', fail)
    try {
      const started = start()
      if (started?.then) started.then(done, finish)
      else done()
    } catch (error) { finish(error) }
  })
}
async function loadMedia(element, url, getPosition, play) {
  element.muted = true
  await until(element, 'loadedmetadata', () => element.readyState >= 1, () => {
    element.src = url
    element.load()
  })
  const position = Math.max(0, Math.min(getPosition() / 1000, element.duration || Infinity))
  await until(element, 'seeked', () => !element.seeking && Math.abs(element.currentTime - position) < 0.25, () => {
    if (Math.abs(element.currentTime - position) > 0.05) element.currentTime = position
  })
  if (play) {
    await until(element, 'playing', () => !element.paused && element.readyState >= 3, () => {
      return element.play()
    })
  } else {
    element.pause()
    await until(element, 'canplay', () => element.readyState >= 3, () => {})
  }
}

export async function startBrowser(getDesktopPosition, pick = 'current', value = {}) {
  if (local.busy) throw Error('正在切换播放设备')
  local.busy = true
  const old = local.session
  let previous
  let ticket
  nextTrack = next => startBrowser(getDesktopPosition, next)
  let replacing = false
  let committed = false
  try {
    owner ||= key()
    ticket = key()
    const element = getAudio()
    // Park the desktop while the next URL resolves. Loading need not wait for
    // the heartbeat response; the session id scopes any late reports.
    if (pick === 'ended') void report(true)
    const media = await api.output({ action: 'prepare', owner, ticket, session: old, pick, index: value.index, revision: value.revision })
    if (media.ended) { element.pause(); await report(true, true); return }
    if (old) {
      previous = state()
      held = { ...previous, playing: false }
      element.pause()
      if (pick !== 'ended') await report(true, true)
    }
    replacing = true
    const position = pick === 'current' ? getDesktopPosition : () => 0
    if (media.direct) {
      try { await loadMedia(element, media.direct, position, media.playing) }
      catch { await loadMedia(element, media.proxy, position, media.playing) }
    } else await loadMedia(element, media.proxy, position, media.playing)
    const commit = () => api.output({ action: 'commit', owner, ticket,
      positionMs: Math.round(element.currentTime * 1000), playing: media.playing,
      durationMs: Number.isFinite(element.duration) ? Math.round(element.duration * 1000) : 0 })
    let result
    try { result = await commit() } catch (error) {
      if (error.httpStatus) throw error
      result = await commit()
    }
    committed = true
    local.session = result.session
    seq = 0
    held = null
    lastMovement = performance.now()
    local.playing = wantsPlayback()
    local.duration = Number.isFinite(element.duration) ? Math.round(element.duration * 1000) : 0
    element.volume = local.volume
    element.muted = false
    clearInterval(heartbeat)
    heartbeat = setInterval(() => void report(), 1000)
    observeOutput(result)
  } catch (error) {
    if (ticket && !committed) void api.output({ action: 'cancel', owner, ticket }).catch(() => {})
    if (replacing && old && !committed) {
      held = previous
      await api.output({ action: 'return', owner, session: old, seq: ++seq, ...previous }).catch(() => {})
      reset()
    } else if (!old) reset()
    throw error
  } finally {
    local.busy = false
    // A short clip can finish while its commit is in flight.
    if (committed && audio.ended) void nextTrack('ended').catch(error => showToast(error.message))
  }
}
export async function returnDesktop() {
  if (local.busy) return
  if (!local.session) {
    if (local.other) observeOutput(await api.output({ action: 'reclaim', session: local.other }))
    return
  }
  local.busy = true
  returning = true
  const final = state()
  held = final
  audio.muted = true
  audio.pause()
  try {
    const result = await api.output({ action: 'return', session: local.session, owner, seq: ++seq, ...final })
    reset()
    observeOutput(result)
  } catch (error) {
    held = null
    const data = await api.state().catch(() => null)
    if (data && data.output?.session !== local.session) reset()
    else {
      audio.muted = false
      if (final.playing) await audio.play()
    }
    throw error
  } finally { returning = false; local.busy = false }
}
export async function browserControl(action, value, getPosition) {
  if (!local.session || !['toggle', 'play', 'pause', 'seek', 'volume', 'next', 'previous', 'play-index'].includes(action)) return false
  if (local.busy) throw Error('正在切换播放设备')
  if (['toggle', 'play', 'pause'].includes(action)) {
    if (action === 'play' || (action === 'toggle' && audio.paused)) await audio.play()
    else audio.pause()
  } else if (action === 'seek') audio.currentTime = value / 1000
  else if (action === 'volume') {
    audio.volume = value
    local.volume = audio.volume
    if (Math.abs(value - audio.volume) > 0.01) showToast('请使用设备音量键调节')
  } else await startBrowser(getPosition, action === 'play-index' ? 'index' : action, value)
  return true
}

window.addEventListener('pagehide', () => {
  if (!local.session) return
  const body = { action: 'return', owner, session: local.session, seq: ++seq,
    positionMs: browserPosition(), playing: false }
  audio.pause()
  navigator.sendBeacon?.('/api/output', new Blob([JSON.stringify(body)], { type: 'application/json' }))
  reset()
})
