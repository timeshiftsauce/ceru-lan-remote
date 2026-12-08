// 离线验收：用模拟宿主跑通 dist/plugin.js 的 Logic 与内置 HTTP 服务。
// 覆盖：路由、状态映射、控制指令、错误分支、启停。
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMockHost, loadArtifact } from './mock-host.mjs'
import { lyricAnnotations } from '../mobile/src/lyricAnnotations.js'

const syllables = [{startTimeMs:26886,text:'ze'}, {startTimeMs:27374,text:'fong'}]
const annotated = {romanization:'ze fong', romanizations:[{text:'ze fong',words:syllables}],
  words:[{startTimeMs:26886,text:'这',romanization:'ze'}, {startTimeMs:27374,text:'风'}], translation:'译文'}
assert.deepEqual(lyricAnnotations(annotated,true,true), {wordReadings:['ze','fong'],romanLyric:'',translatedLyric:'译文'})
assert.deepEqual(lyricAnnotations(annotated,false,false), {wordReadings:['',''],romanLyric:'',translatedLyric:''})
assert.equal(lyricAnnotations({...annotated,words:[]},true,false).romanLyric,'ze fong')

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const plugin = loadArtifact(await readFile(path.join(root, 'dist', 'plugin.js'), 'utf8'))
assert.equal(plugin.manifest.id, 'local.lan-remote', 'manifest id')

const host = createMockHost()
const { actions, viewStates, player, queueItems } = host
const settings = new Map()
host.ctx.storage = { get: async k => settings.get(k), set: async (k, v) => settings.set(k, v), delete: async k => settings.delete(k) }
const lyricLine = { startTimeMs: 12000, endTimeMs: 14000, text: '音源歌词' }
host.ctx.music.tracks = { lyrics: async (track) => ({ track, lines: [lyricLine], offsetMs: 0 }) }
const favoriteWrites = []
const likedIds = new Set(['a'])
let readFails = false
let favoriteLists = 0
let pauseFavoritePage
let elapsedMs = 0
const wallTime = Date.now
Date.now = () => wallTime() + elapsedMs
host.ctx.library = { playlists: {
  async list({ permissionKey, location }) {
    favoriteLists++
    assert.equal(permissionKey, 'favorite-read')
    assert.equal(location, 'local')
    if (readFails) throw new Error('收藏读取暂不可用')
    return { items: [{ name: '澜音我的喜欢', ref: { location, id: 'favorites' } }] }
  },
  async getTracks({ target, permissionKey, cursor }) {
    assert.equal(permissionKey, 'favorite-read')
    assert.equal(target.id, 'favorites')
    if (!cursor) return { items: [{ ref: { ...queueItems[0].ref, providerId: 'another' } }], nextCursor: '2' }
    const items = queueItems.filter(item => likedIds.has(item.ref.id))
    if (pauseFavoritePage) await pauseFavoritePage()
    return { items }
  },
} }
host.ctx.app = {
  operations: { list: async () => [{ name: 'track.like' }] },
  async call(name, input, service) {
    assert.equal(name, 'track.like')
    assert.equal(service.permissionKey, 'favorite-write')
    assert.deepEqual(input.track, {
      ref: { kind: 'track', providerId: 'fixture', id: 'a' },
      title: 'Fixture One', metadata: { artists: ['Fixture A'] },
    })
    favoriteWrites.push(input.liked)
    if (input.liked) likedIds.add(input.track.ref.id)
    else likedIds.delete(input.track.ref.id)
  },
}
let canWriteFavorites = false
let canReadCover = true
const downloaded = []
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jCwAAAABJRU5ErkJggg==', 'base64')
host.ctx.http = { async request(options) {
  assert.equal(options.permissionKey, 'cover-read')
  assert.equal(options.responseType, 'arraybuffer')
  downloaded.push(options.url)
  return { status: 200, body: Uint8Array.from(png).buffer }
} }
host.ctx.permissions.query = async ({key}) =>
  ({status: (key === 'favorite-write' && !canWriteFavorites || key === 'cover-read' && !canReadCover) ? 'denied' : 'granted'})
await plugin.activate(host.ctx)

for (const id of ['remote.start', 'remote.stop', 'remote.status']) {
  assert.ok(actions.has(id), '注册动作 ' + id)
}

const op = host.operation
const started = await actions.get('remote.start')({ lan: true }, op())
assert.equal(started.running, true, '服务已启动')
assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+$/, '本机地址')
assert.equal(started.lan, true, '局域网模式')
assert.equal(viewStates.get('remote').running, true, '侧栏状态已推送')

const base = started.url
const get = (p) => fetch(base + p)
const post = (p, body) =>
  fetch(base + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

// ---------------------------------------------------------------- 页面
const page = await get('/')
assert.equal(page.status, 200, 'GET / 200')
assert.match(page.headers.get('content-type') || '', /text\/html/, 'HTML 内容类型')
const html = await page.text()
assert.match(html, /<div id="app">/, 'Vue 挂载点')
assert.ok(html.includes('<title>澜音伴屏</title>'), '页面标题为澜音伴屏')
assert.ok(html.length > 100000, '包含打包后的前端资源')
assert.deepEqual(html.match(/(?:src|href)="(?:https?:)?\/\//g) || [], [], '页面不引用外部资源（离线可用）')

// ---------------------------------------------------------------- 状态
const state = await (await get('/api/state')).json()
assert.equal(state.favorite, true, '初次打开读取已经喜欢的歌曲')
likedIds.delete('a')
host.emit('library.changed', {})
assert.equal((await (await get('/api/state')).json()).favorite, false, '电脑端取消收藏')
const desktopLike = (id, liked, flags = {}) => host.emit('track.like:done', {
  input: { track: { ref: { kind: 'track', providerId: 'fixture', id } }, liked },
  failed: false, prevented: false, ...flags,
})
desktopLike('b', true)
assert.equal((await (await get('/api/state')).json()).favorite, false, '其他歌曲的完成事件不改变当前红心')
desktopLike('a', true)
assert.equal((await (await get('/api/state')).json()).favorite, true, '桌面喜欢完成后实时同步')
desktopLike('a', false, { prevented: true })
desktopLike('a', false, { failed: true })
assert.equal((await (await get('/api/state')).json()).favorite, true)
desktopLike('a', false)
assert.equal((await (await get('/api/state')).json()).favorite, false)
const readsBefore = favoriteLists
elapsedMs += 60000
await Promise.all(Array.from({length: 4}, () => get('/api/state').then(r => r.json())))
assert.equal(favoriteLists, readsBefore, '多个网页共享收藏缓存')
likedIds.add('a') // Simulate a desktop change with no notification.
elapsedMs += 300000
await actions.get('remote.status')()
assert.equal(favoriteLists, readsBefore, '宿主预览不会触发过期缓存校准')
assert.equal((await (await get('/api/state')).json()).favorite, true, '漏发通知由网页活跃期间的核对修复')
assert.equal(favoriteLists, readsBefore + 1)
elapsedMs += 300000
let releasePage
const pageReady = new Promise(ready => {
  pauseFavoritePage = () => new Promise(resolve => { releasePage = resolve; ready() })
})
const pendingState = get('/api/state').then(r => r.json())
await pageReady
likedIds.delete('a')
desktopLike('a', false)
pauseFavoritePage = undefined
releasePage()
assert.equal((await pendingState).favorite, false, '核对期间的取消喜欢优先于旧歌单快照')
assert.equal(state.display.romanization, false)
assert.equal(state.display.translation, false)
await actions.get('remote.display')({key:'romanization',enabled:true}, op())
assert.equal((await (await get('/api/state')).json()).display.romanization, true)
assert.equal(settings.get('remote-lyric-display').romanization, true)
assert.equal(state.favoriteAvailable, true)
assert.match(state.favoriteHint, /允许修改收藏/)
const favorite = (value) => post('/api/control', {action: 'favorite', value: { track: state.lyrics.track, liked: value }})
assert.equal((await favorite(true)).status, 400)
assert.deepEqual(favoriteWrites, [])
canWriteFavorites = true
host.emit('permissions.changed', { keys: ['favorite-write'] })
assert.equal((await (await get('/api/state')).json()).favoriteHint, '')
assert.equal((await (await favorite(true)).json()).state.favorite, true)
readFails = true
assert.equal((await (await favorite(false)).json()).state.favorite, false)
readFails = false
assert.deepEqual(favoriteWrites, [true, false])
const coverPath = state.track.artworkPath
assert.equal((await get('/api/artwork?url=https://example.com/other')).status, 204)
const coverResponses = await Promise.all([get(coverPath), get(coverPath)])
for (const cover of coverResponses) {
  assert.equal(cover.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await cover.arrayBuffer()), png)
}
assert.deepEqual(downloaded, [player.track.metadata.artworkUrl])
canReadCover = false
assert.equal((await get(coverPath)).status, 204, '撤销权限后不能读取缓存')
canReadCover = true
assert.equal(state.status, 'paused', '播放状态')
assert.equal(state.positionMs, 12000, '播放进度')
assert.equal(state.durationMs, 185000, '时长')
assert.equal(state.track.title, 'Fixture One', '当前歌曲')
assert.equal(state.track.artist, 'Fixture A', '歌手')
assert.equal(state.track.album, 'Fixture Album', '专辑名')
assert.equal(state.queue.items.length, 4, '队列长度')
assert.equal(state.queue.currentIndex, 0, '当前曲目下标')
assert.equal(state.queue.items[1].title, 'Fixture Two', '队列项标题')
const lyricPath = '/api/lyrics?track=' + state.lyrics.track
assert.deepEqual((await (await get(lyricPath)).json()).document.lines, [lyricLine], '已播放曲目的歌词可直接读取')

const live = await get('/api/events')
assert.match(live.headers.get('content-type'), /^text\/event-stream/, '实时状态流')
const reader = live.body.getReader()
let buffered = ''
async function nextState() {
  while (true) {
    const separator = buffered.indexOf('\n\n')
    if (separator >= 0) {
      const frame = buffered.slice(0, separator)
      buffered = buffered.slice(separator + 2)
      if (frame.startsWith('data: ')) return JSON.parse(frame.slice(6))
      continue
    }
    const { done, value } = await reader.read()
    assert.equal(done, false, '状态流仍连接')
    buffered += new TextDecoder().decode(value)
  }
}
assert.equal((await nextState()).track.title, 'Fixture One', '连接后发送当前状态')
player.positionMs = 17000
host.emit('player.changed')
assert.equal((await nextState()).positionMs, 17000, '宿主变化推送到浏览器')
const hostLine = {
  ...lyricLine,
  text: '逐字歌词',
  translation: 'Synced lyrics',
  words: [{ text: '逐字', startTimeMs: 12000, endTimeMs: 13000 }],
}
host.emit('lyrics.changed', { track: player.track.ref, lines: [hostLine], offsetMs: 125 })
assert.ok((await nextState()).lyrics.version > state.lyrics.version, '通知网页读取新歌词')
assert.deepEqual((await (await get(lyricPath)).json()).document, { lines: [hostLine], offsetMs: 125 })
// Backgrounded desktops can report the preceding second in getState().
player.status = 'playing'
host.emit('player.progress', { positionMs: 17920, durationMs: player.durationMs })
const progressState = await nextState()
assert.equal(progressState.positionMs, 17920, '同步使用音频进度事件中的实测位置')
const polledProgress = await (await get('/api/state')).json()
assert.equal(polledProgress.positionMs, 17920)
assert.equal(polledProgress.playbackSampledAt, progressState.playbackSampledAt, '重复快照保留原采样时间')
const seekState = await (await post('/api/control', { action: 'seek', value: 9000 })).json()
assert.equal(seekState.state.positionMs, 9000, '主动跳转覆盖先前的进度事件')
assert.equal(seekState.state.seeked, true)
player.status = 'paused'
await reader.cancel()

// ---------------------------------------------------------------- 控制
let res = await post('/api/control', { action: 'toggle' })
assert.equal(res.status, 200, 'toggle 200')
assert.equal(player.status, 'playing', '已开始播放')

res = await post('/api/control', { action: 'next' })
assert.equal(res.status, 200, 'next 200')
assert.equal(player.track.title, 'Fixture Two', '切到下一首')
assert.equal((await get(coverPath)).status, 204, '切歌后旧封面地址失效')
assert.equal((await favorite(true)).status, 400, '旧曲目的收藏点击不会影响新歌')
const originalRef = player.track.ref
player.track.ref = { ...originalRef, scope: undefined, connectionId: 'private' }
const privateState = await (await get('/api/state')).json()
assert.equal(privateState.favoriteAvailable, false)
assert.equal((await post('/api/control', { action: 'favorite', value: { track: privateState.lyrics.track, liked: true } })).status, 400)
assert.deepEqual(favoriteWrites, [true, false])
player.track.ref = originalRef
assert.equal((await (await get(lyricPath)).json()).document, null, '切歌后旧歌词请求不会读到新歌')

res = await post('/api/control', { action: 'previous' })
assert.equal(player.track.title, 'Fixture One', '切回上一首')

res = await post('/api/control', { action: 'seek', value: 65000 })
assert.equal(player.positionMs, 65000, '跳转进度')

res = await post('/api/control', { action: 'volume', value: 0.25 })
assert.equal(player.volume, 0.25, '音量')

for (const [repeat, shuffle] of [['one', false], ['off', true], ['all', false]]) {
  res = await post('/api/control', { action: 'mode', value: { repeat, shuffle } })
  assert.equal(res.status, 200, 'mode 200')
  const state = await (await get('/api/state')).json()
  assert.deepEqual([state.repeat, state.shuffle], [repeat, shuffle], '播放模式读写一致')
}

const originalQueue = queueItems.slice()
res = await post('/api/control', { action: 'play-index', value: { index: 1, revision: state.queue.revision } })
assert.equal(res.status, 200, '点击队列切歌')
const selected = (await res.json()).state
assert.equal(selected.queue.currentIndex, 1, '从原位置播放')
assert.equal(selected.track.title, 'Fixture Two', '显示原曲名')
assert.equal(selected.positionMs, 0, '新曲目从开头播放')
assert.equal(selected.track.artwork, originalQueue[1].metadata.artworkUrl, '保留原封面')
assert.deepEqual(queueItems, originalQueue, '播放队列保留原顺序及数据')
assert.equal(host.musicPlays.length, 0, '正常点歌走 player.play，不往队列里追加')
assert.ok(host.calls.includes('player.play'), '调用了 player.play')

// 失败时不能把原曲目移到末尾。
host.setPlayerPlayError('Permission denied: player.control')
res = await post('/api/control', { action: 'play-index', index: 0 })
assert.equal(res.status, 400, '播放失败返回 400')
assert.match((await res.json()).error, /Permission denied/, '带出宿主错误信息')
assert.equal(host.musicPlays.length, 0, '失败后仍不得追加歌曲')
assert.deepEqual(queueItems, originalQueue, '失败不改队列')
host.setPlayerPlayError(null)

res = await post('/api/control', { action: 'remove-index', index: 1 })
assert.equal(res.status, 200, 'remove 200')
assert.equal(queueItems.length, 3, '队列已移除')
assert.equal(queueItems.some((item) => item.ref.id === 'b'), false, '被移除的是第二项')

res = await post('/api/control', { action: 'play-index', value: { index: 1, revision: state.queue.revision } })
assert.equal(res.status, 400, '队列变化后拒绝旧下标')
assert.match((await res.json()).error, /队列刚刚变化/)

// ---------------------------------------------------------------- 错误分支
res = await post('/api/control', { action: 'nope' })
assert.equal(res.status, 400, '未知操作 400')
assert.match((await res.json()).error, /未知操作/, '未知操作提示')

res = await post('/api/control', { action: 'seek', value: 'abc' })
assert.equal(res.status, 400, '非法进度 400')

res = await post('/api/control', { action: 'play-index', index: 99 })
assert.equal(res.status, 400, '越界下标 400')

res = await post('/api/hello', { origin: 'http://192.168.1.23:51234' })
assert.equal(res.status, 200, 'hello 200')
assert.equal(viewStates.get('remote').lastSeen, 'http://192.168.1.23:51234', '记录手机访问地址')

assert.equal((await get('/favicon.ico')).status, 204, 'favicon 204')
assert.equal((await get('/missing')).status, 404, '未知路径 404')

const extraCount = 5000
for (let index = queueItems.length; index < extraCount; index++) {
  queueItems.push({ ...originalQueue[0], title: 'Track ' + index, ref: { ...originalQueue[0].ref, id: String(index) } })
}
host.emit('queue.changed')
const large = (await (await get('/api/state')).json()).queue
assert.equal(large.count, extraCount)
assert.equal(large.items, undefined, '大队列不随每个进度快照推送')
const tail = await (await get('/api/queue?offset=4990&limit=64')).json()
assert.equal(tail.items.length, 10)
assert.equal(tail.items[9].index, 4999)
assert.equal(tail.items[9].title, 'Track 4999')
assert.equal(tail.revision, large.revision)

// The desktop publishes player.changed even while the queue is unchanged.
const queueReads = () => host.calls.filter(call => call === 'queue.get').length
const readsBeforePlayback = queueReads()
player.track = queueItems[4999]
for (let tick = 0; tick < 4; tick++) {
  host.emit('player.changed', player)
  host.emit('player.progress', { positionMs: tick * 1000, durationMs: player.durationMs })
  const current = (await (await get('/api/state')).json()).queue
  assert.equal(current.currentIndex, 4999, '电脑切歌后更新队列高亮')
}
assert.equal(queueReads(), readsBeforePlayback, '播放同步复用整表')

// Deliver a new queue while the previous get() is still in flight.
const getQueue = host.ctx.queue.get
const pendingQueue = Promise.withResolvers()
const requested = Promise.withResolvers()
host.ctx.queue.get = () => { requested.resolve(); return pendingQueue.promise }
host.emit('queue.changed')
const pageInFlight = get('/api/queue?offset=0&limit=1')
await requested.promise
const changed = { revision: 'replacement', items: [player.track], currentIndex: 0 }
host.emit('queue.changed', changed)
pendingQueue.resolve({ revision: large.revision, items: queueItems, currentIndex: 4999 })
assert.equal((await (await pageInFlight).json()).revision, changed.revision)
const afterChange = (await (await get('/api/state')).json()).queue
assert.deepEqual([afterChange.count, afterChange.currentIndex], [1, 0])
host.ctx.queue.get = async () => { throw Error('player-read revoked') }
host.emit('permissions.changed', { keys: ['player-read'] })
assert.equal((await get('/api/queue')).status, 503, '撤权后不能读取已缓存的队列')
host.ctx.queue.get = getQueue
assert.equal((await get('/api/queue')).status, 200, '失败的读取可在恢复授权后重试')

// ---------------------------------------------------------------- 停止
const stopped = await actions.get('remote.stop')()
assert.equal(stopped.running, false, '服务已停止')
assert.equal(viewStates.get('remote').running, false, '侧栏状态已复位')
let refused = false
try {
  await get('/api/state')
} catch {
  refused = true
}
assert.equal(refused, true, '停止后端口关闭')

const relaunched = createMockHost()
relaunched.ctx.storage = host.ctx.storage
await loadArtifact(await readFile(path.join(root, 'dist', 'plugin.js'), 'utf8')).activate(relaunched.ctx)
const restart = (changePort = false) => relaunched.actions.get('remote.start')({ lan: false, changePort }, op())
assert.equal((await relaunched.actions.get('remote.status')()).display.romanization,true)
assert.equal((await restart()).port, started.port, '插件重新加载后复用上次端口')
await relaunched.actions.get('remote.stop')()
const occupied = createServer()
await new Promise((resolve, reject) => occupied.once('error', reject).listen(started.port, '127.0.0.1', resolve))
try {
  const alternate = await restart()
  assert.notEqual(alternate.port, started.port, '上次端口已占用')
  assert.equal((await restart()).port, alternate.port, '记住冲突处理后的实际端口')
  const manual = await restart(true)
  assert.notEqual(manual.port, alternate.port, '手动换端口')
  assert.equal((await restart()).port, manual.port)
} finally {
  await relaunched.actions.get('remote.stop')()
  await new Promise(resolve => occupied.close(resolve))
}

for (const dispose of host.ctx.effects.disposers) await dispose()

for (const mode of ['supported', 'unsupported-rpc', 'missing-method']) {
  const supported = mode === 'supported'
  const fixture = createMockHost()
  let lookups = 0
  let playlistReads = 0
  let temporarilyUnavailable = false
  fixture.ctx.app = { operations: { list: async () => [{ name: 'track.like' }] } }
  if (mode !== 'missing-method') fixture.ctx.favorites = {
    async isLiked(ref, service) {
      lookups++
      assert.equal(service.permissionKey, 'favorite-read')
      if (!supported) throw new Error('Unsupported RPC method: services.favorites.isLiked')
      if (temporarilyUnavailable) throw new Error('Favorite lookup timed out')
      return ref.id === 'a'
    },
  }
  fixture.ctx.library = { playlists: {
    async list() {
      playlistReads++
      return { items: [{ name: '我的喜欢', ref: { location: 'local', id: 'favorites' } }] }
    },
    async getTracks() {
      return { items: [fixture.queueItems[0]] }
    },
  } }
  await plugin.activate(fixture.ctx)
  const { url } = await fixture.actions.get('remote.start')({ lan: false }, fixture.operation())
  try {
    const readState = async () => (await fetch(url + '/api/state')).json()
    const read = await Promise.all([readState(), readState()])
    assert.deepEqual(read.map(state => state.favorite), [true, true])
    assert.equal(lookups, mode === 'missing-method' ? 0 : 1, '并发网页共享单曲查询')
    assert.equal(playlistReads, supported ? 0 : 1, '仅在宿主缺少方法时读取喜欢歌单')
    if (supported) {
      temporarilyUnavailable = true
      elapsedMs += 31000
      assert.equal((await readState()).favorite, true, '短暂故障继续显示最近状态')
      assert.equal(playlistReads, 0, '单曲查询超时不回退全量读取')
      temporarilyUnavailable = false
      fixture.player.track = fixture.queueItems[1]
      assert.equal((await readState()).favorite, false, '切歌后查询新曲目并保留 false 结果')
      assert.equal(lookups, 3)
      assert.equal(playlistReads, 0)
      fixture.emit('track.like:done', { input: { track: fixture.queueItems[1], liked: true } })
      assert.equal((await readState()).favorite, true, '桌面收藏后立即更新')
      assert.equal(lookups, 3, '收藏事件直接更新当前曲目缓存')
    }
  } finally {
    await fixture.actions.get('remote.stop')()
    for (const dispose of fixture.ctx.effects.disposers) await dispose()
  }
}
console.log('OK 离线验收通过：路由 / 状态 / 控制 / 错误分支 / 启停')
