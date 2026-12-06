<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { buildColorHistogram, createThemeColor } from '@applemusic-like-lyrics/core'
import { Button as VanButton, Cell, CellGroup, Collapse, CollapseItem, Icon, Popup, showToast } from 'vant'
import ModeIcon from './components/ModeIcon.vue'
import ScrollingText from './components/ScrollingText.vue'
import AlbumBackground from './components/AlbumBackground.vue'
import QueueSheet from './components/QueueSheet.vue'
import LyricsPane from './components/LyricsPane.vue'
import brandLogo from './ceru-logo.svg?inline'
import { control, fmt, playing, position, remote, startRemote } from './useRemote'
import { useLyricControls } from './useLyricControls'
import { useLyricsWakeLock } from './useLyricsWakeLock'
import { api } from './api'
import { browserPlayback, observeOutput, returnDesktop, startBrowser } from './browserPlayback'

startRemote()

const modes = [
  { id: 'sequence', label: '列表循环', value: { repeat: 'all', shuffle: false } },
  { id: 'shuffle', label: '随机播放', value: { repeat: 'off', shuffle: true } },
  { id: 'single', label: '单曲循环', value: { repeat: 'one', shuffle: false } },
]

const portraitMedia = window.matchMedia?.(
  '(max-width: 799px) and (orientation: portrait)',
)
const landscapeMedia = window.matchMedia?.(
  '(orientation: landscape) and (max-height: 620px) and (pointer: coarse)',
)
function readLayout() {
  if (landscapeMedia?.matches) return 'landscape'
  if (portraitMedia?.matches ?? (window.innerWidth < 800 && window.innerWidth <= window.innerHeight)) return 'portrait'
  return 'desktop'
}

const queueOpen = ref(false)
const queueButton = ref(null)
const layout = ref(readLayout())
const phoneLayout = computed(() => layout.value !== 'desktop')
const phoneLyrics = ref(false)
const landscapeLyrics = ref(true)
const desktopLyrics = ref(true)
const lyricViews = { portrait: phoneLyrics, landscape: landscapeLyrics, desktop: desktopLyrics }
const lyricsOpen = computed(() => lyricViews[layout.value].value)
const phonePanel = ref('')
const sheet = ref(null)
const sheetContent = ref('device')
const leavingHeight = ref()
watch(phonePanel, (panel) => {
  if (panel) {
    sheetContent.value = panel
    leavingHeight.value = undefined
  } else if (sheet.value?.popupRef) {
    leavingHeight.value = sheet.value.popupRef.offsetHeight + 'px'
  }
}, { flush: 'sync' })
watch(phoneLayout, () => {
  phonePanel.value = ''
})
const lyricsVisible = computed(() => lyricsOpen.value && !queueOpen.value)
const documentVisible = ref(!document.hidden)
const lyricsActive = computed(
  () => lyricsVisible.value && !phonePanel.value && documentVisible.value,
)
useLyricsWakeLock(computed(() => lyricsActive.value && (remote.connected || Boolean(browserPlayback.session))))
const visitedLyrics = ref(false)
const { hidden: controlsHidden, wakeTap, holdLyricLayout } = useLyricControls(
  computed(() => layout.value === 'portrait' && lyricsActive.value && remote.connected && remote.display.autoHide !== false),
)
watch(
  lyricsActive,
  (active) => {
    if (active) visitedLyrics.value = true
  },
  { immediate: true },
)

function updateVisibility() {
  documentVisible.value = !document.hidden
  if (document.hidden) releaseButton()
}
document.addEventListener('visibilitychange', updateVisibility)
const showRemaining = ref(phoneLayout.value)
const root = document.documentElement
const useWebkitFullscreen = !root.requestFullscreen && Boolean(root.webkitRequestFullscreen)
const fullscreenAvailable = useWebkitFullscreen
  ? Boolean(document.webkitFullscreenEnabled && document.webkitExitFullscreen)
  : Boolean(document.fullscreenEnabled && root.requestFullscreen && document.exitFullscreen)
const fullscreenEvent = useWebkitFullscreen ? 'webkitfullscreenchange' : 'fullscreenchange'
const fullscreen = ref(false)
function updateFullscreen() {
  fullscreen.value = Boolean(document.fullscreenElement || document.webkitFullscreenElement)
}
updateFullscreen()
document.addEventListener(fullscreenEvent, updateFullscreen)
async function toggleFullscreen() {
  try {
    if (useWebkitFullscreen) {
      if (document.webkitFullscreenElement) await document.webkitExitFullscreen()
      else await root.webkitRequestFullscreen()
    } else if (document.fullscreenElement) await document.exitFullscreen()
    else await root.requestFullscreen()
  } catch {
    showToast('当前浏览器无法切换全屏')
  }
}
const favoritePending = ref(false)
const modePending = ref(false)
const seekDraft = ref(null)
const seekScrubbing = ref(false)
const volumeDraft = ref(null)
let pressedButton
let volumeTimer
let sendingVolume = false

function pressButton(event) {
  if (!phoneLayout.value || !event.isPrimary || event.button !== 0) return
  releaseButton()
  pressedButton = event.target.closest('button:is(.key, .top-action, .round-action):not(:disabled)')
  pressedButton?.setAttribute('data-pressed', '')
}

function releaseButton(event) {
  if (event && !event.isPrimary) return
  pressedButton?.removeAttribute('data-pressed')
  pressedButton = null
}

function updatePhoneLayout() {
  layout.value = readLayout()
  ++coverChange
  coverMotion?.cancel()
}

portraitMedia?.addEventListener?.('change', updatePhoneLayout)
landscapeMedia?.addEventListener?.('change', updatePhoneLayout)
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', updateVisibility)
  document.removeEventListener(fullscreenEvent, updateFullscreen)
  portraitMedia?.removeEventListener?.('change', updatePhoneLayout)
  landscapeMedia?.removeEventListener?.('change', updatePhoneLayout)
  window.clearTimeout(volumeTimer)
})

async function toggleFavorite() {
  if (favoritePending.value || !remote.lyrics?.track) return
  if (remote.favoriteHint) {
    showToast(remote.favoriteHint)
    return
  }
  favoritePending.value = true
  try {
    await control('favorite', {
      track: remote.lyrics.track,
      liked: remote.favorite !== true,
    })
  } finally {
    favoritePending.value = false
  }
}

const outputs = ref([])
const dlnaDevices = computed(() => outputs.value.filter(device => device.kind === 'dlna'))
const localDevices = computed(() => outputs.value.filter(device => device.kind === 'local'))
const expandedOutput = ref('')
const desktopSelected = computed(() => !browserPlayback.session && !browserPlayback.other && !browserPlayback.dlna)
const deviceAddress = window.location.host
const deviceHint = ref('')
const devicePending = ref(false)
const settingsPending = ref(false)
const scanAvailable = ref(false)
const disconnectAvailable = ref(false)
const scanning = ref(false)
function displayOutputs({ items, hint, canScan, canDisconnect, output }) {
  outputs.value = items
  deviceHint.value = hint || ''
  scanAvailable.value = !!canScan
  disconnectAvailable.value = !!canDisconnect
  observeOutput(output)
}
watch([phonePanel, () => remote.devicesRevision, () => remote.connected], async ([panel], _, onCleanup) => {
  if (panel !== 'device') return
  let current = true
  onCleanup(() => { current = false })
  try {
    const result = await api.outputs()
    if (!current) return
    displayOutputs(result)
  } catch {
    if (current) {
      displayOutputs({ items: [], hint: '暂时无法读取澜音的播放设备' })
    }
  }
})

async function scanOutputs() {
  if (scanning.value) return
  scanning.value = true
  try {
    const result = await api.output({ action: 'scan' })
    if (phonePanel.value !== 'device') return
    displayOutputs(result)
    if (!result.items.some(item => item.kind === 'dlna')) showToast('未发现 DLNA 设备')
  } catch (error) { showToast(error.message) }
  finally { scanning.value = false }
}

async function openOutputSettings() {
  if (settingsPending.value) return
  settingsPending.value = true
  try {
    await api.outputSettings()
    showToast(browserPlayback.dlna
      ? '在电脑「播放与音效 → 音频输出」中点当前投屏设备旁的停止按钮'
      : '在电脑「播放与音效 → 音频输出」中点 DLNA 旁的刷新图标')
  } catch (error) { showToast(error.message) }
  finally { settingsPending.value = false }
}

async function selectOutput(kind, device) {
  if (devicePending.value || browserPlayback.busy) return
  devicePending.value = true
  try {
    if (kind === 'browser') {
      if (!browserPlayback.session) await startBrowser(() => position.value)
    } else if (kind === 'disconnect') {
      observeOutput(await api.output({ action: 'disconnect', id: device.id }))
      showToast('已停止投屏')
    } else if (kind === 'local') {
      observeOutput(await api.output({ action: 'local', id: device.id }))
      await returnDesktop()
      showToast('已切换至' + device.name)
    } else {
      await returnDesktop()
      if (kind === 'dlna') {
        observeOutput(await api.output({ action: 'dlna', id: device.id }))
        showToast('已选择 DLNA 设备，投屏由澜音控制')
      } else if (browserPlayback.dlna) {
        observeOutput(await api.output({ action: 'desktop', id: browserPlayback.dlna }))
      }
    }
    phonePanel.value = ''
  } catch (error) { showToast(error.message || '切换播放设备失败') }
  finally { devicePending.value = false }
}
const coverElement = ref(null)
let coverMotion
let coverChange = 0
onBeforeUnmount(() => coverMotion?.cancel())

async function toggleLyrics() {
  if (!phoneLayout.value) {
    if (queueOpen.value) {
      queueOpen.value = false
      desktopLyrics.value = true
    } else desktopLyrics.value = !desktopLyrics.value
    return
  }
  const cover = coverElement.value
  const before = cover?.getBoundingClientRect()
  const change = ++coverChange
  coverMotion?.cancel()
  lyricViews[layout.value].value = !lyricsOpen.value
  if (!cover?.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  await nextTick()
  if (change !== coverChange || !cover.isConnected || !phoneLayout.value) return
  const after = cover.getBoundingClientRect()
  if (!before.width || !after.width) return
  // Animate the existing decoded cover on its own compositor layer. Capturing
  // its visible rectangle also lets a quick second tap reverse it in place.
  const dx = before.left - after.left
  const dy = before.top - after.top
  const scale = before.width / after.width
  coverMotion = cover.animate([
    { transform: 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + scale + ')' },
    { transform: 'none' },
  ], { duration: 420, easing: 'cubic-bezier(.28,0,.18,1)' })
}

const track = computed(() => remote.track)
const artwork = ref('')
const sampledImage = shallowRef(null)
const coverColor = computed(() => {
  if (!sampledImage.value) return undefined
  try {
    const colors = buildColorHistogram(sampledImage.value, 48)
    if (colors.length) {
      const rgb = createThemeColor(colors, false, true).color.map(Math.round)
      return 'rgb(' + rgb.join(' ') + ')'
    }
  } catch {
    // Browsers with canvas pixel reads disabled can still display the cover.
  }
  return undefined
})

async function loadCover(url) {
  const image = new Image()
  image.referrerPolicy = 'no-referrer'
  if (typeof image.decode === 'function') {
    image.src = url
    await image.decode()
  } else {
    await new Promise((resolve, reject) => {
      image.onload = resolve
      image.onerror = reject
      image.src = url
    })
  }
  return image
}

watch(
  [() => track.value?.artwork, () => track.value?.artworkPath],
  async ([url, localPath], _, onCleanup) => {
    let current = true
    onCleanup(() => { current = false })
    if (url) {
      let readable = false
      try {
        readable = new URL(url, location.href).origin === location.origin || url.startsWith('data:')
      } catch { /* Invalid artwork falls through to the placeholder. */ }
      const sources = !readable && localPath ? [localPath, url] : [url]
      for (const source of sources) {
        try {
          const image = await loadCover(source)
          if (!current) return
          sampledImage.value = readable || source === localPath ? image : null
          artwork.value = source
          return
        } catch {
          if (!current) return
        }
      }
    }
    sampledImage.value = null
    artwork.value = ''
  },
  { immediate: true },
)

function useArtworkFallback(event) {
  if (event.currentTarget.getAttribute('src') === artwork.value) {
    artwork.value = ''
    sampledImage.value = null
  }
}

const playbackMode = computed(() => {
  if (remote.shuffle) return 'shuffle'
  return remote.repeat === 'one' ? 'single' : 'sequence'
})
const statusText = computed(() => {
  if (remote.connecting) return '正在连接澜音'
  if (!remote.connected) return '与电脑断开'
  return (
    {
      playing: '正在播放',
      paused: '已暂停',
      loading: '加载中',
      idle: '未在播放',
      ended: '已播完',
      error: '播放出错',
    }[remote.status] || '未在播放'
  )
})

const title = computed(() => track.value?.title || '暂无播放曲目')
const byline = computed(() => {
  const { artist, album } = track.value || {}
  if (!artist) return album !== title.value ? album : ''
  return album && album !== title.value && album !== artist ? artist + ' · ' + album : artist
})
const duration = computed(() => (browserPlayback.session && browserPlayback.duration) || remote.durationMs)
const audioAvailable = computed(() => Boolean(browserPlayback.session || remote.connected))
const shownPosition = computed(() => {
  const value = seekDraft.value ?? position.value
  return duration.value ? Math.min(duration.value, value) : value
})
const progressPercent = computed(() =>
  duration.value ? (shownPosition.value / duration.value) * 100 : 0,
)
const volume = computed(() => volumeDraft.value ?? Math.round(
  (browserPlayback.session ? browserPlayback.volume : remote.volume) * 100,
))

watch(
  () => track.value,
  (next, previous) => {
    // Polling returns a fresh object even when the same song is still playing.
    if (next?.title !== previous?.title || next?.artwork !== previous?.artwork) {
      seekDraft.value = null
    }
  },
)

async function commitSeek(value) {
  seekDraft.value = value
  await control('seek', value)
  if (seekDraft.value === value) seekDraft.value = null
}

async function flushVolume() {
  clearTimeout(volumeTimer)
  volumeTimer = undefined
  if (sendingVolume) return
  sendingVolume = true
  try {
    while (volumeDraft.value !== null) {
      const value = volumeDraft.value
      await control('volume', value / 100)
      if (volumeDraft.value === value) volumeDraft.value = null
    }
  } finally {
    sendingVolume = false
  }
}

function previewVolume(value) {
  volumeDraft.value = value
  if (!sendingVolume && !volumeTimer) volumeTimer = setTimeout(flushVolume, 90)
}

function commitVolume(value) {
  if (volumeDraft.value === null && value === volume.value) return
  volumeDraft.value = value
  return flushVolume()
}

function stepVolume(delta) {
  return commitVolume(Math.min(100, Math.max(0, volume.value + delta)))
}

async function setMode(mode) {
  if (modePending.value || !remote.connected) return
  if (mode.id === playbackMode.value) {
    if (phonePanel.value === 'mode') phonePanel.value = ''
    return
  }
  modePending.value = true
  try {
    if (await control('mode', mode.value) && phonePanel.value === 'mode') phonePanel.value = ''
  } finally {
    modePending.value = false
  }
}

const shuffleTarget = computed(() => playbackMode.value === 'shuffle' ? modes[0] : modes[1])
const repeatTarget = computed(() => playbackMode.value === 'sequence' ? modes[2] : modes[0])

function activateCover(event) {
  if (queueOpen.value) {
    queueOpen.value = false
    if (!phoneLayout.value && event.detail === 0) nextTick(() => queueButton.value?.focus())
  } else if (phoneLayout.value) toggleLyrics()
}

function openQueue() {
  if (queueOpen.value) {
    queueOpen.value = false
    return
  }
  if (phoneLayout.value && !remote.queueCount) {
    showToast('播放队列是空的')
    return
  }
  queueOpen.value = true
}
</script>

<template>
  <div
    class="app"
    :style="{ '--cover-color': coverColor }"
    :class="{
      'lyrics-mode': lyricsOpen,
      'lyrics-only': !phoneLayout && lyricsVisible && remote.display.leftPanel === false,
      'phone-view': phoneLayout,
      'phone-landscape': layout === 'landscape',
      'desktop-view': !phoneLayout,
      'side-open': lyricsOpen || queueOpen,
      'controls-hidden': controlsHidden,
      'hold-lyric-layout': holdLyricLayout,
    }"
  >
    <div class="ambient" :class="{ flowing: playing && documentVisible && remote.display.backgroundMotion !== false }" aria-hidden="true">
      <Transition name="art">
        <img v-if="artwork" :key="artwork" :src="artwork" referrerpolicy="no-referrer" alt="" />
      </Transition>
      <AlbumBackground :key="remote.display.renderer || 'mesh'" :kind="remote.display.renderer || 'mesh'"
        :image="sampledImage" :playing="playing && remote.display.backgroundMotion !== false" :visible="documentVisible" />
    </div>

    <header v-if="!phoneLayout" class="top">
      <div class="brand">
        <img :src="brandLogo" width="32" height="32" alt="" /><span>澜音伴屏</span>
      </div>
    </header>
    <main
      class="player"
      @pointerdown="pressButton"
      @pointerup="releaseButton"
      @pointerleave="releaseButton"
      @pointercancel="releaseButton"
      @lostpointercapture="releaseButton"
    >
      <div class="now-playing">
        <button
          v-if="!phoneLayout && fullscreenAvailable"
          class="screen-grip"
          type="button"
          :title="fullscreen ? '退出全屏' : '进入全屏'"
          :aria-label="fullscreen ? '退出全屏' : '进入全屏'"
          @click="toggleFullscreen"
        >
          <span />
        </button>
        <div class="artwork-frame">
          <div ref="coverElement" class="artwork" :class="{ resting: !playing && remote.display.pauseCover !== false }">
            <span class="sleeve">
              <Transition name="art">
                <img
                  v-if="artwork"
                  :key="artwork"
                  :src="artwork"
                  alt=""
                  referrerpolicy="no-referrer"
                  draggable="false"
                  @error="useArtworkFallback"
                />
              </Transition>
              <svg
                v-if="!artwork"
                viewBox="0 0 48 48"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                stroke-width="2.2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M18 35V13l20-5v22M18 18l20-5" />
                <ellipse cx="12.5" cy="35" rx="5.5" ry="4" />
                <ellipse cx="32.5" cy="30" rx="5.5" ry="4" />
              </svg>
            </span>
            <button
              v-if="phoneLayout || queueOpen"
              type="button"
              class="cover-action"
              :aria-label="queueOpen ? '关闭播放队列' : lyricsOpen ? '返回封面' : '查看歌词'"
              @click="activateCover"
            />
          </div>
        </div>

        <div class="console">
          <div class="metadata">
            <div class="metadata-copy">
              <p
                v-if="!remote.connected || remote.status === 'loading' || remote.status === 'error'"
                class="status"
                :class="{
                  live: remote.connected && playing,
                  offline: !remote.connected && !remote.connecting,
                }"
                role="status"
              >
                <span aria-hidden="true" />{{ statusText }}
              </p>
              <h1 :title="title">
                <ScrollingText :text="title" :active="documentVisible" />
              </h1>
              <p v-if="byline" class="artist" :title="byline">
                <ScrollingText
                  :text="track?.artist || byline"
                  :active="documentVisible"
                />
              </p>
            </div>
            <div class="song-actions" :class="{ 'has-fullscreen': phoneLayout && fullscreenAvailable }">
              <button
                v-if="remote.favoriteAvailable"
                class="round-action star"
                type="button"
                :aria-label="remote.favorite ? '取消收藏' : '收藏当前歌曲'"
                :aria-pressed="remote.favorite"
                :disabled="!track || !remote.connected || favoritePending"
                @click="toggleFavorite"
              >
                <svg
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  :fill="remote.favorite ? 'currentColor' : 'none'"
                  stroke="currentColor"
                  stroke-width="1.9"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path
                    v-if="phoneLayout"
                    d="m12 2.5 2.6 7.2h7.5l-6 4.6 2.2 7.2-6.3-4.4-6.3 4.4 2.2-7.2-6-4.6h7.5z"
                  />
                  <path
                    v-else
                    d="M12 20.3 3.8 12.2a5.4 5.4 0 0 1 7.6-7.7l.6.6.6-.6a5.4 5.4 0 0 1 7.6 7.7z"
                  />
                </svg>
              </button>
              <button
                v-if="phoneLayout && fullscreenAvailable"
                class="round-action"
                type="button"
                :aria-label="fullscreen ? '退出全屏' : '进入全屏'"
                :title="fullscreen ? '退出全屏' : '进入全屏'"
                @click="toggleFullscreen"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
                  stroke-linecap="round" stroke-linejoin="round">
                  <path :d="fullscreen
                    ? 'M3 8h5V3m8 0v5h5M3 16h5v5m8 0v-5h5'
                    : 'M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5'" />
                </svg>
              </button>
            </div>
          </div>

          <div class="player-controls" :inert="controlsHidden || undefined">
            <div class="control-stack">
              <div class="timeline" :class="{ scrubbing: seekScrubbing }">
                <input
                  class="range"
                  type="range"
                  aria-label="播放进度"
                  :aria-valuetext="fmt(shownPosition) + ' / ' + fmt(duration)"
                  :value="Math.round(shownPosition)"
                  :max="Math.ceil(duration / 1000) * 1000 || 1000"
                  step="1000"
                  :disabled="!audioAvailable || !duration"
                  :style="{ '--progress': progressPercent + '%' }"
                  @pointerdown="seekScrubbing = true"
                  @pointerup="seekScrubbing = false"
                  @lostpointercapture="seekScrubbing = false"
                  @pointercancel="seekScrubbing = false; seekDraft = null"
                  @blur="seekScrubbing = false"
                  @input="seekDraft = $event.target.valueAsNumber"
                  @change="commitSeek(Math.min($event.target.valueAsNumber, duration))"
                />
                <div class="times">
                  <span>{{ fmt(shownPosition) }}</span>
                  <button
                    type="button"
                    class="time-switch"
                    :aria-label="showRemaining ? '显示总时长' : '显示剩余时长'"
                    :title="showRemaining ? '显示总时长' : '显示剩余时长'"
                    @click="showRemaining = !showRemaining"
                  >
                    {{
                      showRemaining
                        ? '−' + fmt(duration - shownPosition)
                        : fmt(duration)
                    }}
                  </button>
                </div>
              </div>

              <div class="transport" aria-label="播放控制" role="group">
                <button
                  v-if="!phoneLayout"
                  type="button"
                  class="key transport-mode"
                  aria-label="随机播放"
                  :title="playbackMode === 'shuffle' ? '关闭随机，回到列表循环' : '随机播放'"
                  :aria-pressed="playbackMode === 'shuffle'"
                  :disabled="!remote.connected || modePending"
                  @click="setMode(shuffleTarget)"
                >
                  <ModeIcon mode="shuffle" />
                </button>
                <button
                  type="button"
                  class="key"
                  aria-label="上一首"
                  :disabled="!remote.connected"
                  @click="control('previous')"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d="M12 6a1 1 0 0 0-1.5-.86l-9 6a1 1 0 0 0 0 1.72l9 6A1 1 0 0 0 12 18v-5l9 5.86A1 1 0 0 0 22.5 18V6a1 1 0 0 0-1.5-.86L12 11z"
                    />
                  </svg>
                </button>
                <button
                  type="button"
                  class="key main"
                  :aria-label="playing ? '暂停' : '播放'"
                  :disabled="!audioAvailable || !track"
                  @click="control('toggle')"
                >
                  <svg v-if="playing" viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="6" y="4" width="4" height="16" rx="1" />
                    <rect x="14" y="4" width="4" height="16" rx="1" />
                  </svg>
                  <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d="M7 5.2c0-.9 1-1.5 1.8-1l11 6.8a1.2 1.2 0 0 1 0 2l-11 6.8c-.8.5-1.8-.1-1.8-1z"
                    />
                  </svg>
                </button>
                <button
                  type="button"
                  class="key"
                  aria-label="下一首"
                  :disabled="!remote.connected"
                  @click="control('next')"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      transform="rotate(180 12 12)"
                      d="M12 6a1 1 0 0 0-1.5-.86l-9 6a1 1 0 0 0 0 1.72l9 6A1 1 0 0 0 12 18v-5l9 5.86A1 1 0 0 0 22.5 18V6a1 1 0 0 0-1.5-.86L12 11z"
                    />
                  </svg>
                </button>
                <button
                  v-if="!phoneLayout"
                  type="button"
                  class="key transport-mode"
                  :aria-label="
                    '循环模式，当前' + modes.find((mode) => mode.id === playbackMode).label
                  "
                  :title="'切换为' + repeatTarget.label"
                  :aria-pressed="playbackMode !== 'shuffle'"
                  :disabled="!remote.connected || modePending"
                  @click="setMode(repeatTarget)"
                >
                  <ModeIcon :mode="playbackMode === 'single' ? 'single' : 'sequence'" />
                </button>
              </div>

              <Teleport defer to="#phone-settings-content" :disabled="!phoneLayout">
                <section class="deck" aria-label="播放设置">
                  <div
                    v-if="phoneLayout && sheetContent === 'mode'"
                    class="modes"
                    role="group"
                    aria-label="播放模式"
                    :aria-busy="modePending"
                  >
                    <button
                      v-for="mode in modes"
                      :key="mode.id"
                      type="button"
                      class="mode"
                      :aria-pressed="playbackMode === mode.id"
                      :aria-disabled="modePending"
                      :disabled="!remote.connected"
                      @click="setMode(mode)"
                    >
                      <ModeIcon :mode="mode.id" />
                      <span>{{ mode.label }}</span>
                    </button>
                  </div>

                  <div v-show="!phoneLayout || sheetContent === 'device'" class="volume">
                    <button
                      type="button"
                      class="vol"
                      :aria-label="phoneLayout ? '降低音量' : '音量设为零'"
                      :title="phoneLayout ? '降低音量' : '音量设为零'"
                      :disabled="!remote.connected"
                      @click="phoneLayout ? stepVolume(-10) : commitVolume(0)"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.7"
                        stroke-linecap="round"
                      >
                        <path v-if="phoneLayout" d="M6 12h12" />
                        <path
                          v-else
                          d="M4 9h4l5-4v14l-5-4H4z"
                          fill="currentColor"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </button>
                    <input
                      class="range vol-slider"
                      type="range"
                      aria-label="音量"
                      :aria-valuetext="volume + '%'"
                      :value="volume"
                      :disabled="!remote.connected"
                      :style="{ '--progress': volume + '%' }"
                      @input="previewVolume($event.target.valueAsNumber)"
                      @change="commitVolume($event.target.valueAsNumber)"
                    />
                    <button
                      type="button"
                      class="vol"
                      :aria-label="phoneLayout ? '提高音量' : '音量设为最大'"
                      :title="phoneLayout ? '提高音量' : '音量设为最大'"
                      :disabled="!remote.connected"
                      @click="phoneLayout ? stepVolume(10) : commitVolume(100)"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.7"
                        stroke-linecap="round"
                      >
                        <path v-if="phoneLayout" d="M6 12h12m-6-6v12" />
                        <g v-else>
                          <path
                            d="M3 9h4l5-4v14l-5-4H3z"
                            fill="currentColor"
                            stroke-linejoin="round"
                          />
                          <path d="M16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />
                        </g>
                      </svg>
                    </button>
                    <output class="pct">{{ volume }}%</output>
                  </div>
                </section>
              </Teleport>
            </div>
          </div>
        </div>
      </div>
      <div
        id="remote-lyrics"
        class="lyrics-stage"
        :class="{ concealed: !lyricsOpen || (!phoneLayout && queueOpen) }"
        :inert="!lyricsVisible || undefined"
        :aria-hidden="!lyricsVisible"
      >
        <LyricsPane
          v-if="visitedLyrics"
          :active="lyricsActive"
          :phone="phoneLayout"
          :wake-tap="wakeTap"
          @seek="commitSeek"
        />
      </div>
      <footer id="view-tools" aria-label="播放器视图" :inert="controlsHidden || undefined">
        <button
          type="button"
          class="top-action lyrics-toggle"
          aria-label="歌词"
          :title="lyricsVisible ? '收起歌词' : '显示歌词'"
          :aria-pressed="lyricsVisible"
          aria-controls="remote-lyrics"
          @click="toggleLyrics"
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path
              d="M5.5 4.5h13a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4.5 3v-3H5.5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z"
            />
            <path d="M7.5 8.5h2v2c0 1-.8 1.8-2 2m5-4h2v2c0 1-.8 1.8-2 2" />
          </svg>
          <span class="queue-label">歌词</span>
        </button>
        <button
          type="button"
          class="top-action device-btn"
          aria-label="播放设备与音量"
          title="切换播放设备"
          :aria-expanded="phonePanel === 'device'"
          aria-haspopup="dialog"
          @click="phonePanel = 'device'"
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            stroke-width="2.1"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M3 7V4.5h18v15h-6M2.5 10A11 11 0 0 1 13 20m-10.5-5a5.5 5.5 0 0 1 5 5" />
            <circle cx="3.5" cy="19.5" r="1.2" fill="currentColor" stroke="none" />
          </svg>
        </button>
        <button
          type="button"
          class="top-action queue-btn"
          ref="queueButton"
          :aria-label="'播放队列，' + remote.queueCount + ' 首'"
          :aria-haspopup="phoneLayout ? 'dialog' : undefined"
          :title="'播放队列 · ' + remote.queueCount + ' 首'"
          :aria-expanded="queueOpen"
          :disabled="!remote.connected"
          @click="openQueue"
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M9 5h12M9 12h12M9 19h12M3 5h.4M3 12h.4M3 19h.4" />
          </svg>
          <span class="queue-label">队列</span>
          <span class="queue-count" aria-hidden="true">{{ remote.queueCount }}</span>
        </button>
        <button
          v-if="phoneLayout"
          type="button"
          class="top-action phone-mode"
          :aria-label="'播放模式，当前' + modes.find(mode => mode.id === playbackMode).label"
          :aria-expanded="phonePanel === 'mode'"
          aria-haspopup="dialog"
          :disabled="!remote.connected"
          @click="phonePanel = 'mode'"
        >
          <ModeIcon :mode="playbackMode" />
        </button>
      </footer>
      <Popup
        ref="sheet"
        :show="Boolean(phonePanel)"
        :lazy-render="false"
        round
        position="bottom"
        :transition="phoneLayout ? 'player-drawer' : 'device-popover'"
        teleport="body"
        class="settings-sheet player-sheet"
        overlay-class="player-sheet-overlay"
        :style="{ '--cover-color': coverColor, height: leavingHeight }"
        aria-labelledby="settings-sheet-title"
        :class="{ 'desktop-output-sheet': !phoneLayout, 'landscape-sheet': layout === 'landscape' }"
        closeable
        @update:show="
          (value) => {
            if (!value) phonePanel = ''
          }
        "
      >
        <h2 id="settings-sheet-title">{{ sheetContent === 'device' ? '播放设备' : '播放模式' }}</h2>
        <div v-if="sheetContent === 'device'" class="output-list" :aria-busy="devicePending">
          <p class="device-connection" :class="{ online: remote.connected }">
            {{ remote.connected ? '已连接' : statusText }} · {{ deviceAddress }}
            <a class="source-link" href="https://github.com/timeshiftsauce/ceru-lan-remote" target="_blank" rel="noreferrer">源码</a>
          </p>
          <div class="playback-targets" role="group" aria-label="播放位置">
            <VanButton class="target" :aria-pressed="desktopSelected" :disabled="devicePending || !remote.connected" @click="selectOutput('desktop')">
              <Icon name="desktop-o" aria-hidden="true" />澜音电脑
              <Icon v-if="desktopSelected" class="target-check" name="checked" aria-hidden="true" />
            </VanButton>
            <VanButton class="target" :aria-pressed="!!browserPlayback.session" :disabled="devicePending || !!browserPlayback.other || !track || !remote.connected" @click="selectOutput('browser')">
              <Icon name="play-circle-o" aria-hidden="true" />此浏览器
              <Icon v-if="browserPlayback.session" class="target-check" name="checked" aria-hidden="true" />
            </VanButton>
          </div>
          <p v-if="browserPlayback.other" class="device-note">另一台浏览器正在播放</p>
          <Collapse v-if="localDevices.length" v-model="expandedOutput" accordion :border="false" class="local-outputs">
            <CollapseItem name="local" tag="button" title="电脑音频输出" icon="volume-o" :value="localDevices.length + ' 个'" center :border="false">
              <Cell v-for="device in localDevices" :key="device.id" tag="button" type="button" clickable :title="device.name"
                :aria-pressed="desktopSelected && !!device.selected" :disabled="devicePending || !remote.connected" @click="selectOutput('local', device)">
                <template #right-icon><Icon v-if="desktopSelected && device.selected" name="checked" aria-hidden="true" /></template>
              </Cell>
            </CollapseItem>
          </Collapse>
          <div class="dlna-heading">
            <h3>DLNA 投屏设备</h3>
            <VanButton v-if="scanAvailable" class="device-settings-link" size="small" icon="replay" :loading="scanning" :disabled="!remote.connected" @click="scanOutputs">扫描设备</VanButton>
            <VanButton v-else class="device-settings-link" size="small" icon="setting-o" :loading="settingsPending" :disabled="!remote.connected" @click="openOutputSettings">电脑设置</VanButton>
          </div>
          <CellGroup v-if="dlnaDevices.length" :border="false" class="cast-outputs">
            <Cell v-for="device in dlnaDevices" :key="device.id" tag="button" type="button" center clickable icon="tv-o"
              :title="device.name" :aria-pressed="browserPlayback.dlna === device.id" :disabled="devicePending || !remote.connected" @click="selectOutput('dlna', device)">
              <template #right-icon><Icon v-if="browserPlayback.dlna === device.id" name="checked" aria-hidden="true" /></template>
            </Cell>
          </CellGroup>
          <Cell v-if="disconnectAvailable && browserPlayback.dlna" tag="button" type="button" icon="stop-circle-o" clickable
            title="停止投屏" :disabled="devicePending || !remote.connected" @click="selectOutput('disconnect', { id: browserPlayback.dlna })" />
          <p v-if="devicePending" class="device-note" role="status">正在切换播放设备…</p>
          <p v-else-if="deviceHint" class="device-note">{{ deviceHint }}</p>
          <p v-else-if="!disconnectAvailable && browserPlayback.dlna" class="device-note">切换前，请在电脑的音频输出设置中停止投屏。</p>
          <p v-else-if="!dlnaDevices.length && remote.connected" class="device-note">{{ scanAvailable ? '点击「扫描设备」查找同一局域网的音箱或电视。' : '在电脑的音频输出设置中扫描附近设备。' }}</p>
        </div>
        <p v-else-if="track">{{ byline }}</p>
        <div id="phone-settings-content"></div>
      </Popup>
      <QueueSheet v-model:show="queueOpen" :inline="!phoneLayout" :cover-color="coverColor" />
    </main>
  </div>
</template>

<style scoped>
.output-list {
  --van-cell-background: transparent;
  --van-cell-text-color: inherit;
  --van-cell-border-color: #ffffff1a;
  --van-cell-value-color: var(--muted);
  --van-cell-right-icon-color: var(--muted);
  --van-cell-horizontal-padding: 14px;
  --van-cell-group-background: transparent;
  --van-collapse-item-content-padding: 0 0 4px;
  --van-collapse-item-content-background: transparent;
  --van-collapse-item-duration: 260ms;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: #ffffff40 transparent;
}
.settings-sheet .device-connection, .settings-sheet .device-note {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}
.device-connection::before {
  content: '';
  display: inline-block;
  width: 6px; height: 6px;
  margin: 0 7px 2px 1px;
  border-radius: 50%; background: currentColor;
}
.device-connection.online::before { background: #b6e6cd; }
.source-link { float: right; color: inherit; text-underline-offset: 2px; }
.playback-targets {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px; margin: 17px 0 10px;
}
.target.van-button {
  height: 76px; padding: 12px 14px; border-radius: 13px;
  border: 1px solid #ffffff1a; color: var(--fg); background: #ffffff08;
}
.target[aria-pressed='true'] { background: #ffffff17; border-color: #ffffff59; }
.target :deep(.van-button__content) { justify-content: flex-start; }
.target :deep(.van-button__text) {
  display: flex; flex-direction: column; align-items: start; gap: 6px;
  font-size: 14px; font-weight: 600; line-height: 20px;
}
.target .van-icon { font-size: 22px; }
.target .target-check {
  position: absolute; top: 11px; right: 11px;
  font-size: 16px; color: #c5eed7;
}
.local-outputs, .cast-outputs {
  overflow: hidden; border-radius: 12px;
  background: #ffffff0a; box-shadow: inset 0 0 0 1px #ffffff10;
}
.output-list :deep(button.van-cell) {
  border: 0; min-height: 46px;
  text-align: start; color: inherit; overflow-wrap: anywhere;
}
.output-list :deep(.van-cell__left-icon) {
  margin-inline-end: 10px; font-size: 18px;
}
.local-outputs :deep(.van-cell__value) {
  flex: none; margin-inline-start: 8px; font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.local-outputs :deep(.van-collapse-item__title) { font-weight: 550; }
.local-outputs :deep(.van-collapse-item__content) { border-top: 1px solid #ffffff1a; }
.local-outputs :deep(.van-collapse-item__content .van-cell) {
  padding-inline-start: 42px; color: var(--muted); line-height: 20px; align-items: center;
}
.output-list :deep(button:focus-visible) { outline-offset: -3px; }
.dlna-heading {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  margin: 16px 0 4px;
}
.dlna-heading h3 { font-size: 13px; font-weight: 600; margin: 0; color: var(--muted); }
.device-settings-link.van-button {
  background: transparent; color: var(--fg); border: 0; padding: 0 4px;
}
.settings-sheet .device-note { margin: 7px 1px 0; }
.cast-outputs :deep(.van-icon-checked) { margin-inline-start: 8px; color: #c5eed7; }
@media (hover: hover) {
  .output-list :deep(button:hover:enabled) { background-color: #ffffff1c; }
}
@media (prefers-reduced-motion: reduce) {
  .output-list { --van-collapse-item-duration: 1ms; }
}
.now-playing {
  display: contents;
}
.lyrics-stage.concealed {
  visibility: hidden;
  pointer-events: none;
}
.phone-view .lyrics-stage.concealed {
  position: absolute;
  inset: 0;
}
.time-switch {
  color: inherit;
  background: none;
  border: 0;
  padding: 0;
  font: inherit;
}
.app {
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template-rows: auto 1fr;
  min-height: 100vh;
  min-height: 100svh;
  padding: calc(env(safe-area-inset-top) + 16px) max(24px, env(safe-area-inset-right))
    calc(env(safe-area-inset-bottom) + 24px) max(24px, env(safe-area-inset-left));
}

.ambient {
  --art-fade-duration: 800ms;
  position: fixed;
  z-index: -1;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  background: radial-gradient(ellipse at 24% 26%, #26443f 0%, #1e2a29 32%, #12181a 72%);
}

.ambient img {
  position: absolute;
  inset: -10%;
  width: 120%;
  height: 120%;
  object-fit: cover;
  filter: blur(66px) saturate(1.1);
  opacity: 0.58;
}

.ambient img {
  animation: album-drift 32s ease-in-out infinite alternate paused;
}
.ambient.flowing img {
  animation-play-state: running;
}
@keyframes album-drift {
  0% {
    transform: scale(1.06) translate(-2%, 1%) rotate(-3deg);
  }
  100% {
    transform: scale(1.16) translate(3%, -2%) rotate(4deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .ambient img {
    animation: none;
  }
}
.ambient::after {
  position: absolute;
  z-index: 2;
  content: '';
  inset: 0;
  transition: background-color 650ms ease;
  background:
    linear-gradient(113deg, #0e15152b 10%, #1016199c 65%, #101619e8),
    linear-gradient(0deg, #111719b8, transparent 90%);
}

.top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: min(100%, 1080px);
  margin-inline: auto;
}

.top-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.lyrics-toggle[aria-pressed='true'] {
  color: var(--accent);
  border-color: #b3e6ce46;
  background: #a1dcc524;
}

.player-tools {
  display: flex;
  justify-content: center;
  margin-top: 6px;
}

.brand,
.top-action {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
}

.brand {
  font-weight: 650;
  letter-spacing: 0.035em;
}

.brand img {
  border-radius: 10px;
  box-shadow: 0 6px 20px #0004;
}

.top-action {
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid #ffffff29;
  border-radius: 12px;
  background: #1018175c;
  white-space: nowrap;
}

.top-action svg {
  width: 18px;
  height: 18px;
}

.queue-count {
  min-width: 23px;
  padding: 2px 5px;
  border-radius: 6px;
  background: #ffffff14;
  color: var(--muted);
  text-align: center;
  font-size: 12px;
}

.player {
  display: grid;
  align-content: center;
  justify-items: center;
  gap: 26px;
  width: 100%;
  max-width: 1080px;
  min-width: 0;
  margin-inline: auto;
  padding-block: 22px 0;
}

.artwork-frame {
  display: grid;
  place-items: center;
  width: 100%;
  min-width: 0;
  min-height: 0;
}

.artwork {
  position: relative;
  display: block;
  isolation: isolate;
  width: min(83vw, 350px);
  width: min(83vw, 350px, max(205px, 42svh));
  max-width: 100%;
  aspect-ratio: 1;
  padding: 0;
  border: 0;
  border-radius: 14px;
  background: none;
}

.cover-action {
  position: absolute;
  z-index: 3;
  inset: 0;
  padding: 0;
  border: 0;
  border-radius: inherit;
  background: transparent;
}

.sleeve {
  display: grid;
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  place-items: center;
  border-radius: inherit;
  background:
    radial-gradient(ellipse at 22% 10%, #577d70, transparent 74%),
    linear-gradient(140deg, #344e49, #233634 64%, #182a2b);
  box-shadow:
    0 23px 47px -12px #040808aa,
    0 1px 1px #ffffff28 inset;
  color: #d6ede0b8;
}

.artwork .sleeve {
  transform: scale(1);
  transition: transform 650ms cubic-bezier(0.22, 1.3, 0.32, 1);
  transition-timing-function: linear(
    0,
    0.16 6%,
    0.52 14%,
    0.87 23%,
    1.044 32%,
    1.075 40%,
    1.016 56%,
    0.988 70%,
    1.003 85%,
    1
  );
}
.artwork.resting .sleeve {
  transform: scale(0.9);
}
@media (prefers-reduced-motion: reduce) {
  .artwork .sleeve {
    transition: none;
  }
}

.sleeve::after {
  position: absolute;
  z-index: 2;
  content: '';
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 0 1px #fff2;
  pointer-events: none;
}

.sleeve img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.sleeve svg {
  width: 24%;
}

.console {
  width: min(100%, 400px);
  min-width: 0;
}

.metadata {
  min-width: 0;
}
.metadata-copy {
  display: contents;
}

.status,
.artist,
.metadata h1 {
  margin: 0;
}

.status {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--muted);
  font-size: 13px;
}

.status span {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #b5c0bc;
}

.status.live {
  color: var(--accent);
}

.status.live span {
  background: var(--accent);
  box-shadow: 0 0 12px #b2efce80;
}

.status.offline span {
  background: #ffb094;
}

.metadata h1 {
  margin-top: 7px;
  font-size: clamp(27px, 7vw, 50px);
  font-weight: 720;
  letter-spacing: -0.045em;
  line-height: 1.18;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}

.artist {
  margin-top: 6px;
  overflow: hidden;
  color: var(--muted);
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
}

.timeline {
  margin-top: 13px;
}

.range {
  --slider-fill: var(--fg);
  --slider-track: #ffffff2d;
  width: 100%;
  height: 28px;
  margin: 0;
  padding: 0;
  display: block;
  border-radius: 6px;
  appearance: none;
  background: none;
  color: var(--slider-fill);
  cursor: pointer;
  touch-action: pan-y;
}

.range::-webkit-slider-runnable-track {
  height: 5px;
  border-radius: 5px;
  background: linear-gradient(
    to right,
    var(--slider-fill) 0 var(--progress),
    var(--slider-track) var(--progress) 100%
  );
}

.range::-moz-range-track {
  height: 5px;
  border-radius: 5px;
  background: var(--slider-track);
}

.range::-moz-range-progress {
  height: 5px;
  border-radius: 5px;
  background: var(--slider-fill);
}

.range::-webkit-slider-thumb {
  appearance: none;
  width: 13px;
  height: 13px;
  margin-top: -4px;
  border: 0;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 1px 6px #0006;
}

.range::-moz-range-thumb {
  width: 13px;
  height: 13px;
  border: 0;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 1px 6px #0006;
}

.times {
  display: flex;
  justify-content: space-between;
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.transport {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: clamp(18px, 6vw, 36px);
  margin-top: 10px;
}

.key {
  display: grid;
  width: 52px;
  height: 52px;
  place-items: center;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 50%;
  background: transparent;
}

.key svg {
  width: 29px;
  height: 29px;
  fill: currentColor;
}

.key.main {
  width: 66px;
  height: 66px;
  border: 1px solid #ffffffad;
  background: #e5f4eb;
  color: #172520;
  box-shadow: 0 10px 27px #0005;
}

.key.main svg {
  width: 31px;
  height: 31px;
}

.deck {
  display: grid;
  gap: 6px;
  margin-top: 20px;
  padding-top: 12px;
  border-top: 1px solid #ffffff24;
}

.modes {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border: 1px solid #ffffff24;
  border-radius: 13px;
  background: #1119185c;
}

.mode {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 0;
  min-height: 44px;
  padding: 0 4px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  white-space: nowrap;
}

.mode[aria-pressed='true'] {
  border-color: #b3e6ce46;
  background: #a1dcc524;
  color: #dcfbed;
  font-weight: 650;
}

.mode[aria-disabled='true'] {
  cursor: wait;
}

.mode svg,
.vol svg {
  width: 17px;
  height: 17px;
  flex: none;
}

.volume {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto 36px;
  align-items: center;
  gap: 6px;
}

.vol {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--muted);
}

.vol-slider {
  --slider-fill: #bbd3c7;
}

.pct {
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

:where(.top-action, .mode, .key, .vol) {
  transition:
    background-color 150ms,
    color 150ms,
    scale 150ms;
}

:where(.top-action, .mode, .key, .vol):not(:disabled):active {
  scale: 0.96;
}

@media (hover: hover) {
  .top-action:hover,
  .key:not(.main):hover,
  .vol:hover,
  .mode[aria-pressed='false']:hover {
    background: #ffffff16;
    color: var(--fg);
  }

  .key.main:hover {
    background: #f5fff9;
  }
}

.art-enter-active {
  z-index: 1;
  transition: opacity var(--art-fade-duration, 1s) ease-in-out;
}

.art-leave-active {
  transition: opacity calc(var(--art-fade-duration, 1s) / 2) ease-out
    calc(var(--art-fade-duration, 1s) / 2);
}

.art-enter-from,
.art-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .ambient::after,
  .art-enter-active,
  .art-leave-active,
  :where(.top-action, .mode, .key, .vol) {
    transition: none;
  }
}
</style>
<style scoped src="./desktop.css"></style>
<style scoped src="./phone.css"></style>
