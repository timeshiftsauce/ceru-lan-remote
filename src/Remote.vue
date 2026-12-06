<script setup>
import { computed, onMounted, ref } from 'vue'
import { QRCode, MessagePlugin, Select as TSelect } from 'tdesign-vue-next'
import { displayDefaults } from './display.js'
import { useAction, useView, useViewState } from '@shiqianjiang/ceru-plugin-sdk/vue'

const view = useView()
const popupProps = { attach: () => view.overlay }
const push = useViewState()
const startRemote = useAction('remote.start')
const stopRemote = useAction('remote.stop')
const fetchStatus = useAction('remote.status')
const saveDisplay = useAction('remote.display')

const pending = ref('')
const error = ref('')
const networkChoice = ref('')
const savingDisplay = ref(false)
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
const address = computed(() => shareAddresses.value.includes(networkChoice.value)
  ? networkChoice.value : shareAddresses.value[0])
const addressOptions = computed(() => phoneAddresses.value.map(value => ({ label: value, value })))
const displayOptions = [
  { key: 'translation', title: '显示翻译' },
  { key: 'romanization', title: '显示音译' },
  { key: 'blur', title: '歌词模糊', options: [['auto','按屏幕适配'],[true,'开启'],[false,'关闭']] },
  { key: 'spring', title: '歌词弹簧动效' },
  { key: 'immersive', title: '封面取色歌词' },
  { key: 'leftPanel', title: '桌面歌词页左侧面板' },
  { key: 'autoHide', title: '手机歌词页自动隐藏操作栏' },
  { key: 'pauseCover', title: '暂停时收缩封面' },
  { key: 'renderer', title: '背景渲染器', options: [['mesh','Mesh'],['pixi','Pixi'],['isolation','Isolation'],['titanium','Titanium']] },
  { key: 'backgroundMotion', title: '播放时流动背景' },
]
const groups = [
  { title: '歌词', keys: ['translation', 'romanization', 'immersive', 'blur', 'spring'] },
  { title: '背景', keys: ['renderer', 'backgroundMotion'] },
  { title: '播放界面', keys: ['leftPanel', 'autoHide', 'pauseCover'] },
]
const groupIndex = ref(0)
const visibleOptions = computed(() => groups[groupIndex.value].keys.map(key =>
  displayOptions.find(option => option.key === key)))
function selectedValue(key) { return current.value.display?.[key] ?? displayDefaults[key] }
function chooseDisplay(option, choice) {
  const entry = option.options.find(([value]) => String(value) === choice)
  if (entry) return setDisplay(option.key, entry[0])
}
async function setDisplay(key, enabled, checkbox) {
  if (savingDisplay.value) return
  savingDisplay.value = true
  try { merge(await saveDisplay({ key, enabled })) }
  catch (reason) {
    if (checkbox) checkbox.checked = selectedValue(key)
    MessagePlugin.error(String(reason.message || reason))
  } finally { savingDisplay.value = false }
}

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
    MessagePlugin.success('访问地址已复制')
    error.value = ''
  } catch {
    MessagePlugin.error('复制失败，请选中地址后手动复制')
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
  <section class="remote-scroll" aria-label="澜音伴屏" tabindex="0">
  <div class="remote-page">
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

        <Transition name="connect-reveal" appear>
        <div v-if="current.running" class="access-reveal">
        <div class="access-clip"><div class="access">
          <div v-if="phoneAddresses.length" class="qr-tile">
            <QRCode :key="address" :value="address" type="svg" :size="140" level="M"
              color="#122020" bg-color="#ffffff" :borderless="true" aria-label="伴屏访问二维码" />
          </div>
          <div class="access-info">
          <h3 v-if="phoneAddresses.length">手机扫码连接</h3>
          <span class="field-label">{{ phoneAddresses.length ? '局域网 IP 与访问地址' : '本机访问地址' }}</span>
          <div class="address-row">
            <TSelect v-if="phoneAddresses.length > 1" class="address-select" :value="address"
              :options="addressOptions" :popup-props="popupProps" :input-props="{ 'aria-label': '二维码的局域网地址' }"
              @change="networkChoice = $event" />
            <code v-else>{{ address }}</code>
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
                <path
                  d="M8 16H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2m-4 2h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z"
                />
              </svg>
              复制
            </button>
          </div>
          <p v-if="phoneAddresses.length > 1">在手机浏览器打开与手机同一网络的地址。</p>
          <p v-else-if="phoneAddresses.length">手机和电脑需连接同一 Wi-Fi。</p>
          <p v-else-if="current.lan">
            在手机浏览器输入 <code class="inline">http://电脑的局域网 IP:{{ current.port }}</code
            >。
          </p>
          <p v-else>服务只对本机开放。</p>
          </div>
        </div></div></div>
        </Transition>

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
        <img v-if="artwork" :key="artwork" :src="artwork" class="ambient-art" alt="" referrerpolicy="no-referrer" />
        <div class="card-heading">
          <h2 id="playback-title">播放预览</h2>
          <span v-if="track" class="player-status">{{ statusText }}</span>
        </div>
        <div class="track">
          <div class="cover">
            <img
              v-if="artwork"
              :key="artwork"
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
      <section class="card display-settings" aria-labelledby="display-title">
        <div class="card-heading"><h2 id="display-title">伴屏显示设置</h2>
          <div class="category-switch" role="group" aria-label="显示设置分类" :style="{ '--index': groupIndex }">
            <button v-for="(group, i) in groups" :key="group.title" type="button"
              :aria-pressed="i === groupIndex" @click="groupIndex = i">{{ group.title }}</button>
          </div>
        </div>
        <div class="preferences-list" :key="groupIndex">
        <div v-for="option in visibleOptions" :key="option.key" class="lan-setting">
          <label :for="'pref-' + option.key">{{ option.title }}</label>
          <TSelect v-if="option.options" class="preference-select" :value="String(selectedValue(option.key))"
            :options="option.options.map(([value, label]) => ({ value: String(value), label }))"
            :popup-props="popupProps" :input-props="{ id: 'pref-' + option.key, 'aria-label': option.title }"
            :disabled="savingDisplay" @change="chooseDisplay(option, $event)" />
          <input v-else :id="'pref-' + option.key" type="checkbox" role="switch" :checked="selectedValue(option.key)"
            :disabled="savingDisplay" @change="setDisplay(option.key, $event.target.checked, $event.target)" />
        </div>
        </div>
      </section>
    </div></div>
  </section>
</template>

<style scoped>
.remote-scroll {
  position: absolute;
  inset: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--td-scrollbar-color, #a0aab280) transparent;
  scrollbar-gutter: stable;
  outline-offset: -2px;
}
.remote-page {
  --accent: var(--td-brand-color, #16796f);
  --text: var(--td-text-color-primary, #17212a);
  --muted: var(--td-text-color-secondary, #556471);
  --line: var(--td-component-border, #dde5eb);
  --surface: var(--td-bg-color-container, #fff);
  --raised: var(--td-bg-color-secondarycontainer, #f3f6f8);
  width: min(100%, 1120px);
  box-sizing: border-box;
  margin-inline: auto;
  padding: clamp(18px, 3vw, 36px);
  color: var(--text);
}

.page-header {
  display: flex;
  gap: 16px;
  align-items: center;
  margin-bottom: 22px;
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
  letter-spacing: 0;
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
@media (hover: hover) {
  button:not(:disabled):hover { box-shadow: inset 0 0 0 100px #80808016; }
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
.remote-page { container-type:inline-size; }
.cards { align-items:stretch; gap:18px; }
.connection { padding:20px; border-radius:8px; }
.display-settings { padding: 20px 0 0; border: 0; border-top:1px solid var(--line); border-radius:0; }
.display-settings { grid-column:1 / -1; }
.access { display:flex; flex-wrap:wrap; align-items:center; gap:18px; border-radius:8px; background:color-mix(in srgb,var(--accent) 5%,var(--raised)); }
.access-info { flex:1 1 155px; min-width:0; }
.access-info h3 { margin:0 0 9px; font-size:16px; }
.qr-tile { display:grid; place-items:center; background:white; padding:12px; border-radius:8px; box-shadow:0 3px 12px #101b2210; }
.qr-tile :deep(svg) { display:block; }
.address-row { flex-wrap:wrap; }
.playback { position:relative; isolation:isolate; overflow:hidden; display:flex; flex-direction:column; justify-content:space-between; background:#243339; color:#fff; border:0; border-radius:12px; }
.playback .ambient-art { position:absolute; z-index:-2; inset:-8%; width:116%; height:116%; object-fit:cover; filter:blur(32px) saturate(.8); opacity:.52; }
.playback::before { content:''; position:absolute; z-index:-1; inset:0; background:linear-gradient(145deg,#17252b33,#101820ce); }
.playback .cover { position:relative; box-shadow:0 6px 20px #0004; overflow:hidden; }
.cover::after { content:''; position:absolute; inset:0; pointer-events:none; border-radius:inherit; box-shadow:inset 0 0 0 1px #ffffff1a; }
.playback .track-copy h3 { font-size:19px; line-height:1.35; }
.playback .track { margin-block:26px; }
.playback .track-copy p,.playback .queue-summary { color:#ffffffbc; }
.playback .queue-summary { border-color:#ffffff38; }
.playback .player-status { color:white; background:#ffffff1f; }
.category-switch { position:relative; isolation:isolate; display:grid; grid-template-columns:repeat(3,1fr); padding:3px; border-radius:8px; background:var(--raised); }
.category-switch::before { content:''; position:absolute; z-index:-1; inset:3px auto 3px 3px; width:calc((100% - 6px)/3); border-radius:6px; background:var(--surface); box-shadow:0 1px 4px #101b221a; transform:translateX(calc(var(--index)*100%)); }
.category-switch button { border:0; padding-inline:12px; min-height:30px; color:var(--muted); }
.category-switch button[aria-pressed=true] { color:var(--text); }
.preferences-list { margin-top:14px; }
.preferences-list .lan-setting { margin:0; min-height:46px; border-top:1px solid color-mix(in srgb,var(--line) 64%,transparent); }
.access-reveal { display:grid; grid-template-rows:1fr; }
.access-clip { min-height:0; overflow:hidden; }
.preference-select { flex:0 1 150px; min-width:0; }
.address-select { flex:1 1 164px; min-width:0; }
.lan-setting input:checked::before { left:2px; transform:translateX(15px); }
@container(max-width:650px) { .cards { grid-template-columns:minmax(0,1fr); } }
@media(prefers-reduced-motion:no-preference) {
  .connect-reveal-enter-active,.connect-reveal-leave-active { transition:grid-template-rows 340ms cubic-bezier(.22,.72,.22,1),opacity 240ms ease,transform 300ms ease; }
  .connect-reveal-enter-from,.connect-reveal-leave-to { grid-template-rows:0fr; opacity:0; transform:translateY(-5px); }
  .category-switch::before { transition:transform .22s ease; }
  .preferences-list { animation:remote-appear .18s ease-out; }
  button,.lan-setting input,.lan-setting input::before { transition:transform .22s ease-out,background-color .18s,box-shadow .18s; }
  button:active:not(:disabled) { transform:scale(.96); }
  @keyframes remote-appear { from { opacity:0; transform:translateY(5px); } to {opacity:1; transform:translateY(0);} }
}
</style>
