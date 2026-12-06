import { computed, reactive, ref, watch } from 'vue'
import { showToast } from 'vant'
import { api } from './api'
import { clearSystemMedia, updateSystemMedia } from './mediaSession'
import { browserControl, browserPlayback, browserPosition, observeOutput } from './browserPlayback'

/** 页面共用的一份远端播放状态。 */
export const remote = reactive({
  connected: false,
  connecting: true,
  status: 'idle',
  positionMs: 0,
  durationMs: 0,
  volume: 0,
  muted: false,
  repeat: 'off',
  shuffle: false,
  track: null,
  lyrics: null,
  items: [],
  favorite: null,
  showTranslation: false,
  display: {},
  showRomanization: false,
  favoriteAvailable: false,
  favoriteHint: '',
  queueCount: 0,
  queueRevision: null,
  currentIndex: -1,
  syncAt: 0,
  positionCorrection: 0,
  timelineRevision: 0,
  devicesRevision: 0,
  outputSession: 0,
})

// A fallback state read can trail the audio by a full background update (1 s).
// The correction window exceeds that error so interpolation always moves forward.
const CORRECTION_MS = 1800
const SEEK_THRESHOLD_MS = 1250
const clock = ref(0)
let started = false
let timer = 0
let latestRefresh = 0
let latestSample = 0
let lastPushedAt = 0
let transitMs = 0

function positionAt(now) {
  if (remote.status !== 'playing') return remote.positionMs
  const elapsed = Math.max(0, now - remote.syncAt)
  const correction = remote.positionCorrection * Math.max(0, 1 - elapsed / CORRECTION_MS)
  const current = Math.max(0, remote.positionMs + elapsed + correction)
  return remote.durationMs ? Math.min(current, remote.durationMs) : current
}

function apply(data) {
  if (data.sampledAt && data.sampledAt <= latestSample) return
  latestSample = data.sampledAt || latestSample
  observeOutput(data.output)
  remote.devicesRevision = data.output?.devicesRevision || 0
  const now = performance.now()
  const status = data.status || 'idle'
  const sameTrack = data.lyrics?.track != null && data.lyrics.track === remote.lyrics?.track
  const sampleAge = Math.max(0, Number(data.sentAt - data.playbackSampledAt) || 0)
  const sampledPosition = Math.max(0, Number(data.positionMs) || 0)
  const measured = status === 'playing' ? sampledPosition + sampleAge + transitMs : sampledPosition
  const drift = positionAt(now) - measured
  const continuous = sameTrack && remote.connected && !data.seeked
  const correction =
    continuous &&
    status === 'playing' &&
    remote.status === 'playing' &&
    Math.abs(drift) <= SEEK_THRESHOLD_MS
      ? drift
      : 0
  if (!continuous || (!correction && Math.abs(drift) > SEEK_THRESHOLD_MS)) remote.timelineRevision++
  remote.connected = true
  remote.connecting = false
  remote.status = status
  remote.positionMs = measured
  remote.positionCorrection = correction
  remote.durationMs = Number(data.durationMs) || Number(data.track && data.track.durationMs) || 0
  remote.volume = Number(data.volume) || 0
  remote.muted = Boolean(data.muted)
  remote.repeat = data.repeat || 'off'
  remote.shuffle = Boolean(data.shuffle)
  remote.track = data.track || null
  remote.outputSession = data.output?.session || 0
  remote.lyrics = data.lyrics || null
  const queue = data.queue || {}
  remote.favorite = data.favorite ?? null
  remote.showTranslation = data.display?.translation === true
  remote.display = data.display || {}
  remote.showRomanization = data.display?.romanization === true
  remote.favoriteAvailable = Boolean(data.favoriteAvailable)
  remote.favoriteHint = data.favoriteHint || ''
  remote.items = Array.isArray(queue.items) ? queue.items : []
  remote.queueCount = queue.count ?? remote.items.length
  remote.queueRevision = queue.revision ?? null
  remote.currentIndex = Number.isInteger(queue.currentIndex) ? queue.currentIndex : -1
  remote.syncAt = now
  clock.value = now
}

async function refresh() {
  const request = ++latestRefresh
  const pushedAt = lastPushedAt
  const startedAt = performance.now()
  try {
    const data = await api.state()
    if (request === latestRefresh) {
      const hostMs = Math.max(0, Number(data.sentAt - data.sampledAt) || 0)
      transitMs = Math.min(300, Math.max(0, performance.now() - startedAt - hostMs) / 2)
      apply(data)
    }
  } catch {
    if (request === latestRefresh && pushedAt === lastPushedAt) remote.connected = false
  } finally {
    if (request === latestRefresh) remote.connecting = false
  }
}

export async function control(action, value) {
  try {
    if (await browserControl(action, value, () => position.value)) return true
    const result = await api.control(action, value)
    if (result.state) apply(result.state)
    else await refresh()
    return true
  } catch (error) {
    showToast(error.message || '伴屏指令失败')
    await refresh()
    return false
  }
}

/** 进度条和歌词使用同一单调时钟，播放器的微小采样误差会逐步消化。 */
export const position = computed(() => {
  const now = clock.value
  return browserPlayback.session ? browserPosition() : positionAt(now)
})

export const playing = computed(() => browserPlayback.session ? browserPlayback.playing : remote.status === 'playing')

function canControlSystemMedia() {
  return !browserPlayback.other && (browserPlayback.session
    ? remote.outputSession === browserPlayback.session
    : remote.connected && !remote.outputSession && !browserPlayback.dlna)
}

function systemAction(name, details) {
  if (!canControlSystemMedia() || browserPlayback.busy) return
  const transport = { play: 'play', pause: 'pause', nexttrack: 'next', previoustrack: 'previous' }
  if (transport[name]) return void control(transport[name])
  const duration = browserPlayback.session ? browserPlayback.duration : remote.durationMs
  const offset = (details.seekOffset ?? 10) * 1000
  const current = browserPlayback.session ? browserPosition() : positionAt(performance.now())
  const target = name === 'seekto' ? details.seekTime * 1000 :
    current + (name === 'seekforward' ? offset : -offset)
  if (duration > 0 && Number.isFinite(target)) void control('seek', Math.round(Math.max(0, Math.min(duration, target))))
}

export function startRemote() {
  if (started) return
  started = true
  let pageActive = true
  const syncMedia = () => {
    if (!pageActive || !remote.track || !canControlSystemMedia()) return clearSystemMedia()
    const local = browserPlayback.session
    updateSystemMedia(remote.track, playing.value, local ? browserPosition() : positionAt(performance.now()),
      local ? browserPlayback.duration : remote.durationMs, systemAction)
  }
  const stopMediaWatch = watch([() => remote.syncAt, () => remote.connected, () => browserPlayback.session,
    () => browserPlayback.other, () => browserPlayback.playing, () => browserPlayback.duration], syncMedia)
  let events
  if (typeof EventSource === 'function') {
    events = api.events()
    events.onmessage = (event) => {
      lastPushedAt = Date.now()
      apply(JSON.parse(event.data))
    }
    events.onerror = () => {
      if (lastPushedAt) {
        lastPushedAt = 0
        if (!document.hidden) void refresh()
      }
    }
  }
  void refresh()
  void api.hello(window.location.origin).catch(() => {})
  const clockTimer = window.setInterval(() => {
    if (browserPlayback.session || remote.status === 'playing') clock.value = performance.now()
  }, 80)
  const schedule = () => {
    timer = window.setTimeout(
      async () => {
        if (!document.hidden && Date.now() - lastPushedAt > 4000) await refresh()
        schedule()
      },
      document.hidden ? 8000 : 1500,
    )
  }
  schedule()
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refresh()
  })
  window.addEventListener('pageshow', () => { pageActive = true; syncMedia() })
  window.addEventListener('pagehide', (event) => {
    pageActive = false
    clearSystemMedia()
    if (event.persisted) return
    stopMediaWatch()
    events?.close()
    window.clearTimeout(timer)
    window.clearInterval(clockTimer)
  })
}

export function fmt(ms) {
  if (!ms || ms < 0 || !Number.isFinite(ms)) return '0:00'
  const total = Math.floor(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return m + ':' + (s < 10 ? '0' + s : s)
}
