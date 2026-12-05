<script setup>
import { computed, onMounted, ref } from 'vue'
import { useAction, useViewState } from '@shiqianjiang/ceru-plugin-sdk/vue'

const push = useViewState()
const startRemote = useAction('remote.start')
const stopRemote = useAction('remote.stop')
const fetchStatus = useAction('remote.status')

const pending = ref('')
const error = ref('')
const copied = ref('')
const allowLan = ref(true)
const local = ref({ running: false, url: '', port: 0, lan: false, lastSeen: '', preview: null })

const current = computed(() => ({ ...local.value, ...push.value }))
const preview = computed(() => current.value.preview || local.value.preview)
const track = computed(() => preview.value?.track)
const brokenArtwork = ref('')
const artwork = computed(() =>
  track.value?.artwork === brokenArtwork.value ? '' : track.value?.artwork || '',
)
const shownError = computed(() => error.value || current.value.error || '')
const statusText = computed(
  () =>
    ({
      playing: '正在播放',
      paused: '已暂停',
      loading: '正在加载',
      ended: '已播完',
      error: '播放出错',
    })[preview.value?.status] || '未在播放',
)

const phoneAddresses = computed(() => {
  if (!current.value.lan) return []
  if (Array.isArray(current.value.lanUrls)) return current.value.lanUrls
  // Older hosts expose only the loopback address until a phone connects.
  if (!current.value.lastSeen) return []
  try {
    const url = new URL(current.value.lastSeen)
    if (url.protocol !== 'http:' || ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return []
    url.port = String(current.value.port)
    return [url.origin]
  } catch {
    return []
  }
})
const shareAddresses = computed(() => phoneAddresses.value.length ? phoneAddresses.value : [current.value.url])

function merge(info) {
  if (info) local.value = { ...local.value, ...info }
}

async function refresh() {
  merge(await fetchStatus())
}

async function run(name, task) {
  if (pending.value) return
  pending.value = name
  error.value = ''
  copied.value = ''
  try {
    merge(await task())
    await refresh()
  } catch (reason) {
    error.value = String(reason.message || reason)
  } finally {
    pending.value = ''
  }
}

function start() {
  return run('start', () => startRemote({ lan: allowLan.value }))
}

function stop() {
  return run('stop', () => stopRemote())
}

function changePort() {
  return run('port', () => startRemote({ lan: allowLan.value, changePort: true }))
}

async function copyAddress(address) {
  if (!address) return
  try {
    await navigator.clipboard.writeText(address)
    copied.value = address
    error.value = ''
  } catch {
    error.value = '复制失败，请选中地址后手动复制'
  }
}

onMounted(async () => {
  try {
    await refresh()
    if (current.value.running) allowLan.value = current.value.lan
  } catch (reason) {
    error.value = String(reason.message || reason)
  }
})
</script>

<template>
  <section class="remote-page">
    <header class="page-header">
      <div class="heading-icon" aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <rect x="7" y="3" width="10" height="18" rx="2.4" />
          <path d="M11 6h2m-2 12h2M4 8.5a5 5 0 0 0 0 7m16-7a5 5 0 0 1 0 7" />
        </svg>
      </div>
      <div>
        <h1>澜音伴屏</h1>
        <p>在同一 Wi-Fi 下，用手机看同步歌词、管理队列，控制电脑上的澜音播放。</p>
      </div>
    </header>

    <div class="cards">
      <section class="card connection" aria-labelledby="connection-title">
        <div class="card-heading">
          <h2 id="connection-title">连接手机</h2>
          <span class="service-status" :class="{ online: current.running }" role="status">
            <i aria-hidden="true" />{{ current.running ? '服务运行中' : '服务未启动' }}
          </span>
        </div>

        <div v-if="current.running" class="access">
          <span class="field-label">{{ phoneAddresses.length ? '局域网 IP 与访问地址' : '本机访问地址' }}</span>
          <div v-for="address in shareAddresses" :key="address" class="address-row">
            <code>{{ address }}</code>
            <button type="button" class="copy" @click="copyAddress(address)">
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path v-if="copied === address" d="m5 12 4 4L19 6" />
                <path
                  v-else
                  d="M8 16H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2m-4 2h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z"
                />
              </svg>
              {{ copied === address ? '已复制' : '复制' }}
            </button>
          </div>
          <p v-if="phoneAddresses.length > 1">在手机浏览器打开与手机同一网络的地址。</p>
          <p v-else-if="phoneAddresses.length">在手机浏览器打开这个地址。</p>
          <p v-else-if="current.lan">
            在手机浏览器输入 <code class="inline">http://电脑的局域网 IP:{{ current.port }}</code
            >。
          </p>
          <p v-else>服务只对本机开放。</p>
        </div>
        <p v-else class="connect-hint">启动服务后，这里会显示伴屏的访问地址。</p>

        <label class="lan-setting">
          <span>局域网访问</span>
          <input v-model="allowLan" type="checkbox" role="switch" :disabled="Boolean(pending)" />
        </label>
        <p v-if="current.running && allowLan !== current.lan" class="setting-note">重启服务后生效。</p>

        <div class="actions">
          <button class="primary" type="button" :disabled="Boolean(pending)" @click="start">
            {{ pending === 'start' ? '正在启动…' : current.running ? '重启服务' : '启动服务' }}
          </button>
          <button
            v-if="current.running"
            class="secondary" type="button" :disabled="Boolean(pending)" @click="changePort"
          >{{ pending === 'port' ? '正在更换…' : '更换端口' }}</button>
          <button
            v-if="current.running"
            class="secondary"
            type="button"
            :disabled="Boolean(pending)"
            @click="stop"
          >
            {{ pending === 'stop' ? '正在停止…' : '停止服务' }}
          </button>
        </div>
        <p v-if="shownError" class="error" role="alert">{{ shownError }}</p>
      </section>

      <section class="card playback" aria-labelledby="playback-title">
        <div class="card-heading">
          <h2 id="playback-title">播放预览</h2>
          <span v-if="track" class="player-status">{{ statusText }}</span>
        </div>
        <div class="track">
          <div class="cover">
            <img
              v-if="artwork"
              :src="artwork"
              alt=""
              referrerpolicy="no-referrer"
              @error="brokenArtwork = artwork"
            />
            <svg
              v-else
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M10 17V5l10-2v12M10 8l10-2" />
              <ellipse cx="7" cy="17" rx="3" ry="2.5" />
              <ellipse cx="17" cy="15" rx="3" ry="2.5" />
            </svg>
          </div>
          <div class="track-copy">
            <h3 :title="track?.title">{{ track?.title || '暂无播放曲目' }}</h3>
            <p v-if="track?.artist" :title="track.artist">{{ track.artist }}</p>
          </div>
        </div>
        <div v-if="preview" class="queue-summary">
          <span>播放队列</span>
          <span
            >{{ preview.count }} 首<template v-if="preview.index >= 0">
              · 当前第 {{ preview.index + 1 }} 首</template
            ></span
          >
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.remote-page {
  --accent: var(--td-brand-color, #16796f);
  --text: var(--td-text-color-primary, #17212a);
  --muted: var(--td-text-color-secondary, #556471);
  --line: var(--td-component-border, #dde5eb);
  --surface: var(--td-bg-color-container, #fff);
  --raised: var(--td-bg-color-secondarycontainer, #f3f6f8);
  width: min(100%, 1232px);
  box-sizing: border-box;
  margin-inline: auto;
  padding: clamp(22px, 4vw, 52px);
  color: var(--text);
}

.page-header {
  display: flex;
  gap: 16px;
  align-items: center;
  margin-bottom: 30px;
}

.heading-icon {
  display: grid;
  flex: 0 0 52px;
  height: 52px;
  place-items: center;
  border-radius: 15px;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, var(--surface));
}

.heading-icon svg {
  width: 27px;
  height: 27px;
}

h1,
h2,
h3,
p {
  margin: 0;
}
h1 {
  font-size: 28px;
  line-height: 1.2;
  letter-spacing: -0.03em;
}
h2 {
  font-size: 17px;
  font-weight: 650;
}
p {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
}
.page-header p {
  margin-top: 6px;
}

.cards {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  align-items: start;
  gap: 20px;
}

.card {
  min-width: 0;
  box-sizing: border-box;
  padding: clamp(16px, 2.1vw, 27px);
  border: 1px solid var(--line);
  border-radius: 18px;
  background: var(--surface);
}

.card-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.service-status,
.player-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 20px;
  padding: 4px 9px;
  color: var(--muted);
  background: var(--raised);
  font-size: 12px;
  white-space: nowrap;
}

.service-status.online {
  color: color-mix(in srgb, #269b73 75%, var(--text));
  background: color-mix(in srgb, #269b73 12%, var(--surface));
}

.service-status i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.access,
.connect-hint {
  margin-top: 20px;
}
.access {
  padding: 13px 14px;
  background: var(--raised);
  border-radius: 12px;
}

.field-label {
  display: block;
  color: var(--muted);
  font-size: 12px;
}
.address-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 4px;
}
code {
  font-family: 'IBM Plex Mono', 'Cascadia Mono', Consolas, monospace;
  font-size: 14px;
  overflow-wrap: anywhere;
  color: var(--text);
  user-select: text;
}
code.inline {
  font-size: 12px;
}
.access p {
  margin-top: 6px;
  font-size: 12px;
}

button {
  min-height: 36px;
  box-sizing: border-box;
  padding: 0 13px;
  border: 1px solid transparent;
  border-radius: 9px;
  font: inherit;
  font-size: 13px;
  font-weight: 550;
  color: var(--text);
  background: transparent;
  cursor: pointer;
}

button:disabled,
input:disabled {
  opacity: 0.55;
  cursor: default;
}
button:focus-visible,
input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.copy {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 5px;
  min-height: 30px;
  padding-inline: 8px;
  border-color: var(--line);
  background: var(--surface);
}
.copy svg {
  width: 15px;
  height: 15px;
}

.lan-setting {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  min-height: 46px;
  margin-top: 12px;
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
}

.lan-setting input {
  box-sizing: border-box;
  position: relative;
  flex: none;
  width: 35px;
  height: 20px;
  margin: 0;
  border: 1px solid var(--line);
  border-radius: 999px;
  appearance: none;
  background: color-mix(in srgb, var(--muted) 24%, var(--surface));
  cursor: pointer;
}

.lan-setting input::before {
  position: absolute;
  content: '';
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #fff;
}

.lan-setting input:checked {
  background: var(--accent);
  border-color: var(--accent);
}
.lan-setting input:checked::before {
  left: 17px;
}
.setting-note {
  font-size: 12px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 13px;
}
.primary {
  color: #fff;
  background: var(--accent);
}
.secondary {
  border-color: var(--line);
}
button:not(:disabled):hover {
  box-shadow: inset 0 0 0 100px #80808016;
}
.error {
  margin-top: 12px;
  color: var(--td-error-color, #b84036);
}

.track {
  display: flex;
  align-items: center;
  gap: 15px;
  margin-top: 22px;
  min-width: 0;
}
.cover {
  flex: 0 0 clamp(64px, 7.5vw, 96px);
  aspect-ratio: 1;
  border-radius: 12px;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--accent) 10%, var(--raised));
  color: var(--accent);
  overflow: hidden;
}
.cover svg {
  width: 34%;
}
.cover img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.track-copy {
  min-width: 0;
}
.track-copy h3,
.track-copy p {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.track-copy h3 {
  font-size: 16px;
  font-weight: 650;
}
.track-copy p {
  margin-top: 4px;
  font-size: 13px;
}
.queue-summary {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  border-top: 1px solid var(--line);
  margin-top: 20px;
  padding-top: 14px;
  color: var(--muted);
  font-size: 13px;
}

@media (max-width: 820px) {
  .cards {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
