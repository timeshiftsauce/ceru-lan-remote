<script setup>
import { computed, nextTick, ref, shallowRef, Transition, watch } from 'vue'
import { ActionSheet, Empty, Popup, showToast } from 'vant'
import { api } from '../api'
import { control, fmt, remote } from '../useRemote'

const props = defineProps({ show: Boolean, inline: Boolean, coverColor: String })
const emit = defineEmits(['update:show'])
const list = ref(null)
const actionsOpen = ref(false)
const picked = ref(null)
const pendingIndex = ref(null)
const sheetLeaving = ref(false)

function close() {
  emit('update:show', false)
}
const rowHeight = computed(() => (props.inline ? 62 : 58))
const scrollTop = ref(0)
const viewHeight = ref(0)
const buffer = 5
const pageSize = 64
const windowSize = computed(() => Math.ceil(viewHeight.value / rowHeight.value) + buffer * 2)
const start = computed(() =>
  Math.max(
    0,
    Math.min(
      Math.floor(scrollTop.value / rowHeight.value) - buffer,
      remote.queueCount - windowSize.value,
    ),
  ),
)
const end = computed(() => Math.min(remote.queueCount, start.value + windowSize.value))
const pages = shallowRef(new Map())
const pageError = ref(false)
const retry = ref(0)
const paged = computed(() => remote.queueCount > remote.items.length)
const firstPage = computed(() => Math.floor(start.value / pageSize))
const lastPage = computed(() => Math.floor(Math.max(start.value, end.value - 1) / pageSize))

watch(
  () => remote.queueRevision,
  () => {
    pages.value = new Map()
  },
  { flush: 'sync' },
)
watch(
  [() => props.show, paged, () => remote.queueRevision, firstPage, lastPage, retry],
  async ([show, needsPages, revision, first, last], _, onCleanup) => {
    pageError.value = false
    if (!show || !needsPages) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    try {
      for (let page = first; page <= last; page++) {
        if (pages.value.has(page)) continue
        const data = await api.queue(page * pageSize, pageSize, controller.signal)
        if (controller.signal.aborted || data.revision !== revision) return
        const next = new Map(pages.value)
        next.set(page, data.items)
        for (const key of next.keys()) if (key < first - 2 || key > last + 2) next.delete(key)
        pages.value = next
      }
    } catch {
      if (!controller.signal.aborted) pageError.value = true
    }
  },
  { immediate: true },
)
const visibleItems = computed(() => {
  if (!paged.value) return remote.items.slice(start.value, end.value)
  const visible = []
  for (let index = start.value; index < end.value; index++) {
    const item = pages.value.get(Math.floor(index / pageSize))?.[index % pageSize]
    if (item) visible.push(item)
  }
  return visible
})
// Vant keeps the sheet on screen during leave. Keep the rendered window and
// its spacer together even if a new queue revision arrives in that interval.
const queueView = computed(previous => {
  if (!props.show) return sheetLeaving.value ? previous : null
  return {
    items: visibleItems.value,
    count: remote.queueCount,
    currentIndex: remote.currentIndex,
    pageError: pageError.value,
  }
})
function sheetClosed() {
  if (!props.show) sheetLeaving.value = false
}

watch(list, (el, _, onCleanup) => {
  if (!el) return
  const resize = () => {
    viewHeight.value = el.clientHeight
  }
  resize()
  const observer = new ResizeObserver(resize)
  observer.observe(el)
  onCleanup(() => observer.disconnect())
})
function revealCurrent() {
  const el = list.value
  if (!el) return
  viewHeight.value = el.clientHeight
  el.scrollTop = Math.max(0, (remote.currentIndex + 0.5) * rowHeight.value - el.clientHeight / 2)
  scrollTop.value = el.scrollTop
}
watch([() => props.show, () => props.inline], async ([show, inline], [wasOpen, wasInline]) => {
  const resumingSheet = sheetLeaving.value && !inline
  sheetLeaving.value = !inline && !wasInline && wasOpen && !show
  actionsOpen.value = false
  if (show && !resumingSheet) {
    await nextTick()
    if (props.show) revealCurrent()
  }
})
const actions = computed(() =>
  picked.value
    ? [
        { name: '立即播放', key: 'play' },
        { name: '从队列移除', key: 'remove', color: '#f37063' },
      ]
    : [],
)

async function pick(item) {
  if (pendingIndex.value !== null || !remote.connected) return
  const revision = item.revision ?? remote.queueRevision
  if (
    revision === remote.queueRevision &&
    item.index === remote.currentIndex &&
    remote.status === 'playing'
  ) {
    if (!props.inline) close()
    return
  }

  pendingIndex.value = item.index
  try {
    if (await control('play-index', { index: item.index, revision })) {
      if (!props.inline) close()
    }
  } finally {
    pendingIndex.value = null
  }
}

function openActions(item) {
  if (pendingIndex.value !== null) return
  picked.value = { ...item, revision: remote.queueRevision }
  actionsOpen.value = true
}

async function onSelect(action) {
  const item = picked.value
  if (!item) return
  if (action.key === 'play') {
    await pick(item)
  }
  if (
    action.key === 'remove' &&
    (await control('remove-index', { index: item.index, revision: item.revision }))
  ) {
    showToast('已移除')
  }
}
</script>

<template>
  <component
    :is="inline ? Transition : Popup"
    v-bind="inline ? { name: 'queue-panel' } : {
      show, position: 'bottom', round: true, teleport: 'body',
      class: 'queue-sheet player-sheet', overlayClass: 'player-sheet-overlay',
      style: { '--cover-color': coverColor }, 'aria-label': '播放队列',
      'onUpdate:show': value => emit('update:show', value), onClosed: sheetClosed,
    }"
  >
    <section v-if="queueView" :class="inline ? 'queue-panel' : 'queue-body'" aria-labelledby="queue-title" :inert="!show || undefined">
      <div class="head">
        <span v-if="!inline" class="grab" />
        <h2 id="queue-title">播放队列</h2>
        <p v-if="queueView.count">
          共 {{ queueView.count }} 首<template v-if="queueView.currentIndex >= 0">
            · 当前第 {{ queueView.currentIndex + 1 }} 首</template
          >
        </p>
        <p v-else>队列是空的</p>
      </div>

      <button v-if="queueView.pageError" class="queue-retry" type="button" @click="retry++">
        队列加载失败，点此重试
      </button>
      <div ref="list" class="queue-content" @scroll.passive="scrollTop = $event.target.scrollTop">
        <ul
          v-if="queueView.count"
          class="list"
          :style="{ height: queueView.count * rowHeight + 'px', '--row-height': rowHeight + 'px' }"
        >
          <li
            v-for="item in queueView.items"
            :style="{ transform: 'translateY(' + item.index * rowHeight + 'px)' }"
            :aria-posinset="item.index + 1"
            :aria-setsize="queueView.count"
            :key="item.index"
            class="track"
            :class="{ cur: item.index === queueView.currentIndex }"
            :aria-busy="pendingIndex === item.index"
            @click="pick(item)"
          >
            <button
              type="button"
              class="track-play"
              :aria-label="'播放 ' + item.title"
              :aria-current="item.index === queueView.currentIndex ? 'true' : undefined"
              @click.stop="pick(item)"
            >
              <span class="no">
                <span
                  v-if="item.index === queueView.currentIndex"
                  class="eq"
                  :class="{ paused: remote.status !== 'playing' }"
                >
                  <i /><i /><i />
                </span>
                <template v-else>{{ item.index + 1 }}</template>
              </span>
              <span v-if="inline" class="thumb" aria-hidden="true"
                >♪
                <img
                  v-if="item.artwork"
                  :key="item.artwork"
                  :src="item.artwork"
                  alt=""
                  referrerpolicy="no-referrer"
                  loading="lazy"
                  @error="$event.target.hidden = true"
                />
              </span>
              <span class="box">
                <span class="n">{{ item.title }}</span>
                <span class="a">{{ item.artist || '未知歌手' }}</span>
              </span>
              <span class="d">{{
                pendingIndex === item.index ? '切换中…' : fmt(item.durationMs)
              }}</span>
            </button>
            <button class="del" aria-label="更多操作" @click.stop="openActions(item)">⋯</button>
          </li>
        </ul>

        <Empty v-else image="search" description="在电脑的澜音里点一首，这里就会出现" />
      </div>

      <ActionSheet
        v-model:show="actionsOpen"
        :class="{ 'phone-queue-actions': !inline }"
        :actions="actions"
        teleport="body"
        cancel-text="取消"
        close-on-click-action
        @select="onSelect"
      />
    </section>
  </component>
</template>

<style scoped>
.queue-sheet {
  inset-inline: 0;
  width: auto;
  height: 74vh;
  height: 74svh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.queue-sheet,
:global(.van-action-sheet.phone-queue-actions) {
  max-height: calc(100dvh - var(--phone-safe-top));
  padding: 0 var(--phone-safe-right) var(--phone-safe-bottom) var(--phone-safe-left);
}
.queue-sheet .track.cur {
  background: #ffffff19;
}
.queue-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.head {
  flex: none;
  padding: 4px 18px 10px;
}
.grab {
  display: block;
  width: 38px;
  height: 4px;
  border-radius: 2px;
  background: #ffffff4d;
  margin: 8px auto 12px;
}
.head h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
}
.head p {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--dim);
}
.queue-content {
  flex: 1;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: #ffffff4d transparent;
  touch-action: pan-y pinch-zoom;
}
@supports selector(::-webkit-scrollbar) {
  .queue-content {
    scrollbar-width: auto;
    scrollbar-color: auto;
  }
  .queue-content::-webkit-scrollbar { width: 8px; }
  .queue-sheet .queue-content::-webkit-scrollbar { width: 5px; }
  .queue-content::-webkit-scrollbar-track { background: transparent; }
  .queue-content::-webkit-scrollbar-button { display: none; }
  .queue-content::-webkit-scrollbar-thumb {
    border-radius: 8px;
    background: #ffffff4d;
  }
  @media (hover: hover) {
    .queue-content::-webkit-scrollbar-thumb:hover { background: #ffffff80; }
  }
}
.list {
  position: relative;
  list-style: none;
  margin: 0;
  padding: 0 10px 18px;
}
.track {
  position: absolute;
  top: 0;
  inset-inline: 10px;
  height: var(--row-height);
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px;
  border-radius: 12px;
  cursor: pointer;
}
.queue-retry {
  padding: 10px;
  background: transparent;
  border: 0;
}
.track-play {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  text-align: left;
  padding: 0;
  background: transparent;
  border: 0;
}
.thumb {
  display: grid;
  place-items: center;
  position: relative;
  flex: none;
  width: 42px;
  height: 42px;
  border-radius: 6px;
  overflow: hidden;
  background: #ffffff14;
  color: #fffa;
}
.thumb img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.queue-panel {
  grid-area: 2 / 2 / 5 / 3;
  z-index: 1;
  min-width: 0;
  min-height: 0;
  margin: 0 var(--side-margin, 8%) 0 0;
  border-radius: 20px;
  background: #11131840;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.queue-panel-enter-active, .queue-panel-leave-active {
  transition: transform 220ms ease-out, opacity 220ms ease-out;
}
.queue-panel-leave-active { pointer-events: none; }
.queue-panel-enter-from, .queue-panel-leave-to {
  opacity: 0;
  transform: translateY(5px);
}
.queue-panel .head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 20px 24px 16px;
  border-bottom: 1px solid #ffffff1a;
}
.queue-panel .list {
  padding: 8px 12px;
}
.queue-panel .track:hover {
  background: #ffffff12;
}
.queue-panel .track.cur {
  background: #ffffff20;
}
.queue-panel .eq i {
  background: white;
}
@media (prefers-reduced-motion: reduce) {
  .queue-panel-enter-active, .queue-panel-leave-active, .queue-sheet.van-popup {
    transition-duration: 1ms;
  }
}
.track:active {
  background: #ffffff0d;
}
.track.cur {
  background: linear-gradient(90deg, #20263a, #181c26);
}
.no {
  width: 22px;
  flex: none;
  text-align: right;
  color: var(--dim);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.track.cur .no {
  color: var(--accent);
}
.eq {
  display: inline-flex;
  gap: 2px;
  align-items: flex-end;
  height: 12px;
}
.eq i {
  width: 3px;
  background: var(--accent);
  border-radius: 2px;
  animation: eq 0.9s ease-in-out infinite;
}
.eq i:nth-child(2) {
  animation-delay: 0.15s;
}
.eq i:nth-child(3) {
  animation-delay: 0.3s;
}
.eq.paused i {
  animation: none;
  height: 5px;
}
.eq.paused i:nth-child(2) {
  height: 9px;
}
.eq.paused i:nth-child(3) {
  height: 6px;
}
@keyframes eq {
  0%,
  100% {
    height: 4px;
  }
  50% {
    height: 12px;
  }
}
.box {
  min-width: 0;
  flex: 1;
  display: grid;
  gap: 2px;
}
.n {
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.track.cur .n {
  font-weight: 600;
}
.queue-sheet .n {
  font-size: clamp(14px, calc(28 * var(--rpx)), 18px);
}
.queue-sheet .a {
  font-size: clamp(12px, calc(23 * var(--rpx)), 15px);
}
.queue-sheet .head h2 {
  font-size: clamp(17px, calc(34 * var(--rpx)), 23px);
}
.a {
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.d {
  flex: none;
  font-size: 11.5px;
  color: var(--dim);
  font-variant-numeric: tabular-nums;
}
.del {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 0;
  background: transparent;
  color: var(--dim);
  font-size: 17px;
  cursor: pointer;
}
</style>
