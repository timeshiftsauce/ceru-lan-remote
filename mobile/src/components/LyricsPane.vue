<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { LyricPlayer } from '@applemusic-like-lyrics/vue'
import '@applemusic-like-lyrics/core/style.css'
import { api } from '../api'
import { lyricAnnotations } from '../lyricAnnotations'
import { playing, position, remote } from '../useRemote'
import { browserPlayback } from '../browserPlayback'

const props = defineProps({ active: Boolean, phone: Boolean, wakeTap: Boolean })
const emit = defineEmits(['seek'])
const hostLyrics = shallowRef(null)
const fallbackPending = ref(false)
const permissionRequired = ref(false)
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
const playerView = ref(null)
const touchLyrics = ref(false)
let press
let highlighted
let feedbackTimer
let suppressTouchClick = false

function clearFeedback() {
  clearTimeout(feedbackTimer)
  highlighted?.removeAttribute('data-remote-pressed')
  highlighted = undefined
}

function updatePointer(event) {
  touchLyrics.value = event.pointerType !== 'mouse'
}

function beginPress(event) {
  updatePointer(event)
  clearFeedback()
  press = undefined
  suppressTouchClick = !event.isPrimary
  if (!touchLyrics.value || suppressTouchClick) return
  highlighted = event.target.closest('[data-amll-role="line-wrapper"]')
  if (!highlighted) return
  highlighted.setAttribute('data-remote-pressed', '')
  press = { id: event.pointerId, x: event.clientX, y: event.clientY, at: performance.now() }
}

function cancelPress() {
  press = undefined
  suppressTouchClick = true
  clearFeedback()
}

function movePress(event) {
  if (press?.id !== event.pointerId) return
  if (Math.max(Math.abs(event.clientX - press.x), Math.abs(event.clientY - press.y)) > 10) cancelPress()
}

function endPress(event) {
  if (press?.id !== event.pointerId) return
  if (performance.now() - press.at >= 450) return cancelPress()
  press = undefined
  feedbackTimer = setTimeout(() => {
    highlighted?.setAttribute('data-remote-pressed', 'fading')
    feedbackTimer = setTimeout(clearFeedback, 240)
  }, 560)
}

watch([() => props.active, () => remote.lyrics?.track], cancelPress)
// Freeze the clock while covered. AMLL's disabled prop stops its own animation loop.
const lyricTime = computed((previous) =>
  props.active ? Math.round(position.value) : (previous ?? 0),
)
let syncFrame = 0
let loadedTrack
let loadedVersion
let lastTimeline
const lyricOptions = { tryAdvanceStartTime: false, resetLineTimestamps: false }

watch(
  [() => props.active, () => remote.lyrics?.track, () => remote.lyrics?.version],
  async ([active, track, version], _, onCleanup) => {
    if (!active) return
    if (track !== loadedTrack) {
      hostLyrics.value = null
      loadedTrack = undefined
    }
    if (!track) fallbackPending.value = false
    if (!track || (hostLyrics.value && track === loadedTrack && version === loadedVersion)) return
    permissionRequired.value = false
    fallbackPending.value = true
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    try {
      const result = await api.lyrics(track, controller.signal)
      if (controller.signal.aborted) return
      hostLyrics.value = result.document
      loadedTrack = track
      loadedVersion = version
      permissionRequired.value = Boolean(result.permissionRequired)
    } catch {
      // A new host event or reopening the pane retries unavailable lyrics.
    } finally {
      if (!controller.signal.aborted) fallbackPending.value = false
    }
  },
  { immediate: true },
)

const lines = computed(() => {
  const source = hostLyrics.value?.lines || []
  const offset = Number(hostLyrics.value?.offsetMs) || 0
  return source.map((line, index) => {
    const startTime = Math.max(0, line.startTimeMs + offset)
    const nextStart = source[index + 1]?.startTimeMs
    const wordEnd = line.words?.reduce((end, word) => Math.max(end, word.endTimeMs || 0), 0)
    const singleUntimedWord =
      line.words?.length === 1 &&
      wordEnd === nextStart &&
      line.words[0].startTimeMs === line.startTimeMs
    const timedWords = wordEnd > line.startTimeMs && !singleUntimedWord
    let endMs = line.endTimeMs
    // A number of LRC providers fill each missing end with the next line's start.
    // Retain real timings. A long un-timed interval otherwise masks AMLL's interlude.
    if (!endMs || endMs === nextStart) {
      endMs = timedWords ? wordEnd : nextStart
      if (!timedWords && (nextStart == null || nextStart - line.startTimeMs >= 12000)) {
        endMs = line.startTimeMs + 5000
      }
    }
    const endTime = Math.max(startTime, endMs + offset)
    const notes = lyricAnnotations(line, remote.showRomanization, remote.showTranslation)
    const words = line.words?.length
      ? line.words.map((word, i) => ({
          word: word.text,
          startTime: Math.max(0, word.startTimeMs + offset),
          endTime: singleUntimedWord ? endTime : Math.max(0, word.endTimeMs + offset),
          romanWord: notes.wordReadings[i],
          obscene: false,
        }))
      : [{ word: line.text, startTime, endTime, romanWord: '', obscene: false }]
    return {
      words,
      startTime,
      endTime,
      translatedLyric: notes.translatedLyric,
      romanLyric: notes.romanLyric,
      isBG: Boolean(line.isBackground),
      isDuet: Boolean(line.isDuet),
    }
  })
})

const emptyMessage = computed(() => {
  if (fallbackPending.value) return '正在加载歌词…'
  if (permissionRequired.value) return '请在澜音中允许插件读取歌词'
  return '暂无歌词'
})

// AMLL manages manual scroll and auto-follow. Force a jump only after a host seek
// or track discontinuity, including a change received while the pane was covered.
watch(
  [() => props.active, () => remote.timelineRevision, playerView],
  ([active, revision, view]) => {
    cancelAnimationFrame(syncFrame)
    if (!active || !view || revision === lastTimeline) return
    syncFrame = requestAnimationFrame(() => {
      view.lyricPlayer?.setCurrentTime(lyricTime.value, true)
      lastTimeline = revision
    })
  },
  { flush: 'post' },
)

function seekLine(event) {
  if (props.wakeTap) return
  if (touchLyrics.value && suppressTouchClick) return
  if (!props.active || (!remote.connected && !browserPlayback.session) || loadedTrack !== remote.lyrics?.track) return
  const ms = event.line.getLine().startTime
  if (!Number.isFinite(ms)) return
  playerView.value?.lyricPlayer?.resetScroll()
  emit('seek', Math.max(0, remote.durationMs ? Math.min(remote.durationMs, ms) : ms))
}

onBeforeUnmount(() => {
  cancelAnimationFrame(syncFrame)
  clearFeedback()
})
</script>

<template>
  <section
    class="lyrics-pane"
    :class="{ 'phone-lyrics': phone, 'touch-lyrics': touchLyrics, 'wake-tap': wakeTap }"
    aria-label="同步歌词"
    @pointerover.capture="updatePointer"
    @pointerdown.capture="beginPress"
    @pointermove.capture="movePress"
    @pointerup.capture="endPress"
    @pointercancel.capture="cancelPress"
    @contextmenu.capture="touchLyrics && $event.preventDefault()"
  >
    <LyricPlayer
      v-if="lines.length"
      ref="playerView"
      class="lyrics-player"
      :style="remote.display.immersive ? { '--amll-lp-color': 'color-mix(in srgb, var(--cover-color, white) 30%, white)' } : undefined"
      :lyric-lines="lines"
      :current-time="lyricTime"
      :disabled="!active"
      :playing="active && playing"
      :optimize-options="lyricOptions"
      @line-click="seekLine"
      :enable-spring="remote.display.spring !== false && !reducedMotion"
      :enable-blur="(typeof remote.display.blur === 'boolean' ? remote.display.blur : !phone) && !reducedMotion"
      :enable-scale="phone && !reducedMotion"
      :align-position="phone ? 0.2 : 0.28"
      align-anchor="center"
    />
    <div v-else-if="hostLyrics?.plainText" class="plain-lyrics">{{ hostLyrics.plainText }}</div>
    <p v-else class="lyrics-message" role="status">{{ emptyMessage }}</p>
  </section>
</template>

<style scoped>
.lyrics-pane {
  position: relative;
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  overscroll-behavior: contain;
  mask-image: linear-gradient(transparent, #000 12%, #000 86%, transparent);
}

.lyrics-player {
  --amll-lp-font-size: clamp(27px, 3.35vw, 51px);
  --amll-lp-color: #fff;
  width: 100%;
  height: 100%;
  min-height: 0;
}

.lyrics-player :deep(.amll-lyric-player.dom) {
  font-family: -apple-system, 'SF Pro Display', Inter, 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-weight: 650;
  line-height: 1.32;
  letter-spacing: -0.024em;
  mix-blend-mode: normal;
}

.lyrics-player :deep([class*='lyricSubLine']) {
  font-size: 0.52em;
  font-weight: 500;
  letter-spacing: normal;
}

/* AMLL prepares the bright layer two lines ahead. Hide the original immediately
   during that swap so both layers don't light up the same waiting lyric. */
.lyrics-player :deep(
  [data-amll-role='line-wrapper']:has([class*='_gradientMask'])
  ~ [data-amll-role='line-wrapper']
  [data-amll-role='line']:not([class*='_gradientMask'])
  > [data-amll-role='main']:not([aria-hidden])
) {
  transition-property: none;
}

.lyrics-player :deep([class*='interludeDots']) {
  box-sizing: content-box;
  pointer-events: none;
}
.touch-lyrics {
  --amll-lp-hover-bg-color: transparent;
  -webkit-touch-callout: none;
}
.touch-lyrics :deep([data-amll-role='line-wrapper']) {
  transition-property: opacity, filter;
}
.touch-lyrics :deep([data-amll-role='line-wrapper']::before) {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: rgb(255 255 255 / 10%);
  pointer-events: none;
  opacity: 0;
}
.touch-lyrics :deep([data-remote-pressed]::before) {
  opacity: 1;
  transition: opacity 100ms ease-out;
}
.touch-lyrics :deep([data-remote-pressed='fading']::before) {
  opacity: 0;
  transition: opacity 240ms ease-out;
}
.touch-lyrics.wake-tap :deep([data-remote-pressed]::before) {
  opacity: 0;
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .touch-lyrics :deep([data-remote-pressed]::before) {
    transition: none;
  }
}
@media (hover: none), (pointer: coarse) {
  .lyrics-pane {
    --amll-lp-hover-bg-color: transparent;
  }
}
.plain-lyrics {
  overflow: auto;
  padding: 24px 12px;
  color: var(--fg);
  font-size: clamp(17px, 2.5vw, 24px);
  line-height: 1.65;
  white-space: pre-wrap;
}

.lyrics-message {
  place-self: center;
  margin: 0;
  color: var(--muted);
  text-align: center;
}

.phone-lyrics {
  mask-image: linear-gradient(transparent, #000 6%, #000 86%, transparent);
}
.phone-lyrics .lyrics-player {
  --amll-lp-font-size: var(--phone-lyric-size, clamp(26px, min(9.2vw, 4.6svh), 43px));
}
.phone-lyrics .lyrics-player :deep(.amll-lyric-player.dom) {
  --lyric-line-padding-x: var(--lyric-line-inset);
  --amll-lp-line-padding-x: var(--lyric-line-padding-x);
  --amll-lp-line-width-aspect: 1;
  font-weight: 700;
  line-height: 1.35;
}
.phone-lyrics .lyrics-player :deep([class*='lyricLineWrapper']) {
  padding-block: 0.55em;
}
.phone-lyrics .plain-lyrics {
  padding-inline: var(--lyric-line-inset);
}
</style>
