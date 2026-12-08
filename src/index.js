import { definePlugin } from '@shiqianjiang/ceru-plugin-sdk'
import { renderPage } from './page.js'
import { createStateFeed } from './state-feed.js'
import { createLyricsService } from './lyrics-service.js'
import { createArtworkService } from './artwork-service.js'
import { loadDisplay, validDisplay } from './display.js'
import { createBrowserOutput } from './browser-output.js'

/**
 * 每次调用都带一个合成 OperationContext：宿主用它做超时与取消。
 * 说明：局域网请求没有真实用户操作，宿主 3.0.x 接受这种后台操作。
 */
function call(permissionKey, timeoutMs = 15000) {
  return {
    permissionKey,
    operation: {
      id: 'lan-remote-' + Math.random().toString(36).slice(2) + Date.now().toString(36),
      deadlineAt: Date.now() + timeoutMs,
      signal: new AbortController().signal,
    },
  }
}

/** 读取播放状态与队列。 */
const READ = () => call('player-read')
/** 播放器控制：暂停、切歌、进度、音量、模式。 */
const CONTROL = () => call('player-control')

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS })
}

export default definePlugin((ctx) => {
  /** @type {{ url: string, port: number, lanUrls?: readonly string[], close: () => Promise<void> } | null} */
  let handle = null
  let lan = false
  let starting = false
  let lastPort = 0
  const portKey = 'remote-last-port'
  let lastSeen = ''
  let lastError = ''
  let preview = null
  let display = loadDisplay()
  const displayKey = 'remote-lyric-display'
  let displayWrite = Promise.resolve(ctx.storage?.get(displayKey)).then(saved => {
    display = loadDisplay(saved)
  }).catch(() => {})
  let lastSampledAt = 0
  let playbackTrack = null
  let progress = null
  const feed = createStateFeed(() => snapshot(feed.hasListeners()), updatePreview)
  const output = createBrowserOutput(ctx, call, () => { if (handle) void feed.update() }, readQueue)
  const readPlayback = () => output.leader() || ctx.player.getState(READ())
  const lyrics = createLyricsService(ctx, readPlayback, () => call('lyrics-read'))
  const artwork = createArtworkService(ctx, readPlayback, () => call('cover-read'))

  function trackView(track) {
    if (!track) return null
    const meta = track.metadata || {}
    const artists = Array.isArray(meta.artists) ? meta.artists.filter(Boolean) : []
    return {
      title: String(track.title || ''),
      artist: artists.length ? artists.join(' / ') : String(track.subtitle || ''),
      album: typeof meta.album === 'string' ? meta.album : String(meta.album?.title || ''),
      artwork: String(meta.artworkUrl || ''),
      durationMs: Number(track.durationMs ?? meta.durationMs ?? 0) || 0,
      providerId: String((track.ref && track.ref.providerId) || ''),
    }
  }

  function queueItemView(item, index) {
    const view = trackView(item)
    return {
      index,
      title: view?.title || '未知曲目',
      artist: view?.artist || '',
      artwork: view?.artwork || '',
      durationMs: view?.durationMs || 0,
    }
  }

  let favoriteSupported = false
  let favoriteGranted = false
  let favoriteReadable = false
  function emptyFavorites() {
    return { keys: null, changes: new Map(), pending: null, checkedAt: 0, retryAt: 0, current: null }
  }
  let favorites = emptyFavorites()
  let hasFavoriteLookup = typeof ctx.favorites?.isLiked === 'function'
  let lastFavorite
  function recordFavorite(ref, liked) {
    const key = JSON.stringify([ref.providerId, ref.id])
    if (hasFavoriteLookup) {
      if (favorites.current?.key === key) favorites.current = { key, liked, checkedAt: Date.now() }
      return
    }
    if (!favorites.keys || favorites.pending) favorites.changes.set(key, liked)
    if (favorites.keys) {
      if (liked) favorites.keys.add(key)
      else favorites.keys.delete(key)
    }
  }
  const playlists = ctx.library?.playlists
  async function* pages(read) {
    let cursor
    const seen = new Set()
    do {
      const page = await read(cursor)
      yield page.items
      cursor = page.nextCursor
      if (cursor && seen.has(cursor)) throw new Error('收藏歌单分页异常')
      seen.add(cursor)
    } while (cursor)
  }
  async function loadFavoriteKeys() {
    let target
    for await (const items of pages(cursor => playlists.list({ location: 'local', cursor, ...call('favorite-read') }))) {
      for (const row of items) {
        if (row.ref.location !== 'local' || !['我的喜欢', '澜音我的喜欢'].includes(row.name)) continue
        if (target) return null
        target = row.ref
      }
    }
    if (!target) return null
    const keys = new Set()
    for await (const items of pages(cursor => playlists.getTracks({ target, cursor, ...call('favorite-read') }))) {
      for (const { ref } of items) {
        if (canFavorite(ref)) keys.add(JSON.stringify([ref.providerId, ref.id]))
      }
    }
    return keys
  }
  async function readFavorite(ref, track, webActive) {
    if (!track || !canFavorite(ref)) return null
    if (favoriteReadable) {
      const key = JSON.stringify([ref.providerId, ref.id])
      const cache = favorites
      const now = Date.now()
      if (hasFavoriteLookup) {
        if (webActive && (cache.current?.key !== key ||
          (!cache.current.pending && now - cache.current.checkedAt >= 30000))) {
          const entry = { key, liked: cache.current?.key === key ? cache.current.liked : null, checkedAt: now }
          cache.current = entry
          entry.pending = Promise.resolve().then(() => ctx.favorites.isLiked(ref, call('favorite-read')))
            .then(liked => { if (typeof liked === 'boolean') entry.liked = liked })
            .catch(error => {
              if (String(error?.message ?? error) === 'Unsupported RPC method: services.favorites.isLiked') {
                hasFavoriteLookup = false
              }
            })
            .finally(() => { entry.pending = null })
        }
        if (cache.current?.key === key) await cache.current.pending
        // A like event can replace the entry while the host lookup is pending.
        // Read the latest entry for this track after the request settles.
        if (cache !== favorites) return readFavorite(ref, track, webActive)
        if (hasFavoriteLookup) {
          const liked = cache.current?.key === key ? cache.current.liked : null
          return liked ?? (lastFavorite?.track === track ? lastFavorite.liked : null)
        }
      }
      if (webActive && playlists?.getTracks && now >= cache.retryAt && (!cache.keys || now - cache.checkedAt >= 300000)) {
        if (!cache.pending && cache.keys) cache.changes.clear()
        cache.pending ??= loadFavoriteKeys().then(keys => {
          if (!keys) {
            cache.keys = null
            return
          }
          for (const [id, liked] of cache.changes) {
            if (liked) keys.add(id)
            else keys.delete(id)
          }
          cache.keys = keys
          cache.changes.clear()
          cache.checkedAt = Date.now()
        }).catch(() => {}).finally(() => {
          cache.pending = null
          cache.retryAt = Date.now() + 30000
        })
        await cache.pending
      }
      if (cache !== favorites) return readFavorite(ref, track, webActive)
      if (cache.changes.has(key)) return cache.changes.get(key)
      if (cache.keys) return cache.keys.has(key)
    }
    return lastFavorite?.track === track ? lastFavorite.liked : null
  }
  function canFavorite(ref) {
    return favoriteSupported && ref?.kind === 'track' && ref.scope === 'provider' &&
      !ref.connectionId && !['local', 'private'].includes(ref.providerId) &&
      /^[\w.-]{1,128}$/.test(ref.providerId) && typeof ref.id === 'string' &&
      ref.id.length > 0 && ref.id.length <= 512
  }

  let queueCache
  function rememberQueue(queue) {
    queueCache = Array.isArray(queue?.items) ? Promise.resolve(queue) : undefined
  }

  async function readQueue(refresh = false) {
    // Playback heartbeats and page requests share one queue until its contents change.
    if (refresh || !queueCache) queueCache = ctx.queue.get(READ())
    const pending = queueCache
    try {
      const queue = await pending
      if (pending === queueCache) return queue
    } catch (error) {
      if (pending === queueCache) {
        queueCache = undefined
        throw error
      }
    }
    // A newer event or read can arrive while the original RPC is in flight.
    if (queueCache) return readQueue()
    throw Error('播放队列已变化，请重试')
  }

  async function snapshot(webActive = false) {
    const sampledAt = Math.max(Date.now(), lastSampledAt + 1)
    lastSampledAt = sampledAt
    const desktop = await ctx.player.getState(READ())
    const desktopReadAt = Date.now()
    let queue = null
    try { queue = await readQueue() } catch { /* A player can be available without a queue. */ }
    const leader = output.leader()
    const player = leader ? { ...desktop, ...leader } : desktop
    const track = trackView(player.track)
    const artworkPath = artwork.observe(track?.artwork, sampledAt)
    if (artworkPath) track.artworkPath = artworkPath
    const lyricState = lyrics.snapshot(player.track?.ref, sampledAt)
    if (sampledAt === lastSampledAt) playbackTrack = leader ? null : lyricState?.track ?? null
    // The desktop's background state clock updates once per second. Progress
    // events carry the audio element's own position and time of observation.
    const liveProgress = !leader && player.status === 'playing' && progress &&
      progress.track === lyricState?.track && desktopReadAt - progress.at <= 2500 &&
      (!player.durationMs || !progress.durationMs || Math.abs(progress.durationMs - player.durationMs) <= 1000)
      ? progress : null
    const entries = Array.isArray(queue?.items) ? queue.items : []
    const favorite = await readFavorite(player.track?.ref, lyricState?.track, webActive)
    return {
      sampledAt,
      playbackSampledAt: leader?.sampledAt ?? liveProgress?.at ?? desktopReadAt,
      sentAt: Date.now(),
      status: player.status,
      positionMs: liveProgress?.positionMs ?? Math.max(0, Number(player.positionMs) || 0),
      durationMs: Math.max(0, Number(player.durationMs) || 0),
      volume: Number(player.volume) || 0,
      muted: Boolean(player.muted),
      output: output.view(),
      repeat: player.repeat || 'off',
      shuffle: Boolean(player.shuffle),
      track,
      lyrics: lyricState,
      display,
      favorite,
      favoriteAvailable: canFavorite(player.track?.ref),
      favoriteHint: !favoriteGranted ? '请在澜音的插件权限中允许修改收藏' : '',
      queue: {
        currentIndex: output.queueIndex(queue, player.track?.ref),
        revision: queue?.revision,
        count: entries.length,
        items: entries.length <= 200 ? entries.map(queueItemView) : undefined,
      },
    }
  }

  function positiveMs(value) {
    const ms = Number(value)
    if (!Number.isFinite(ms)) throw new Error('进度参数无效')
    return Math.min(Math.max(Math.round(ms), 0), 24 * 60 * 60 * 1000)
  }

  async function runControl(body) {
    const action = String((body && body.action) || '')
    // 客户端约定 { action, value }；对象型参数（播放模式）放在 value 里。
    const options = body.value && typeof body.value === 'object' ? body.value : body
    if (['toggle', 'play', 'pause'].includes(action)) {
      const player = await ctx.player.getState(READ())
      if (action === 'pause' || (action === 'toggle' && player.status === 'playing')) {
        if (player.status !== 'paused' && player.track) await ctx.player.pause(CONTROL())
      } else if (player.track) {
        if (player.status !== 'playing') await ctx.player.play(undefined, CONTROL())
      } else {
        return { ok: true, note: '队列里还没有歌曲' }
      }
    } else if (action === 'next') {
      await ctx.player.next(CONTROL())
    } else if (action === 'previous') {
      await ctx.player.previous(CONTROL())
    } else if (action === 'seek') {
      await ctx.player.seek(positiveMs(body.value), CONTROL())
    } else if (action === 'volume') {
      const volume = Number(body.value)
      if (!Number.isFinite(volume)) throw new Error('音量参数无效')
      await ctx.player.setVolume(Math.min(Math.max(volume, 0), 1), CONTROL())
    } else if (action === 'favorite') {
      const { track } = await readPlayback()
      const ref = track?.ref
      if (!ref || !lyrics.matches(ref, options.track)) throw new Error('当前曲目已变化，请重试')
      if (typeof options.liked !== 'boolean') throw new Error('收藏参数无效')
      if (!canFavorite(ref)) throw new Error('伴屏暂不支持收藏这首歌')
      if ((await ctx.permissions.query({ key: 'favorite-write' })).status !== 'granted') {
        throw new Error('请在澜音的插件权限中允许修改收藏')
      }
      const artists = Array.isArray(track.metadata?.artists) ? track.metadata.artists : []
      await ctx.app.call('track.like', {
        track: {
          ref: { kind: 'track', providerId: ref.providerId, id: ref.id },
          title: String(track.title || '').slice(0, 512),
          metadata: { artists: artists.slice(0, 32).map(artist => String(artist).slice(0, 256)) },
        },
        liked: options.liked,
      }, call('favorite-write'))
      lastFavorite = { track: options.track, liked: options.liked }
      if (favoriteReadable) recordFavorite(ref, options.liked)
    } else if (action === 'mode') {
      const mode = {}
      if (['off', 'one', 'all'].includes(options.repeat)) mode.repeat = options.repeat
      if (typeof options.shuffle === 'boolean') mode.shuffle = options.shuffle
      if (!Object.keys(mode).length) throw new Error('播放模式参数无效')
      await ctx.player.setMode(mode, CONTROL())
    } else if (action === 'play-index' || action === 'remove-index') {
      const queue = await readQueue(true)
      if (options.revision != null && queue.revision !== options.revision) {
        throw new Error('播放队列刚刚变化，请重新选择')
      }
      const index = Number(options.index ?? options.value)
      const item = Number.isInteger(index) ? (queue.items || [])[index] : undefined
      if (!item || !item.ref) throw new Error('这首歌已不在队列中')
      // Keep the original queue entry, including provider metadata and its position.
      if (action === 'play-index') await ctx.player.play(item.ref, CONTROL())
      else {
        const before = queueCache
        const updated = await ctx.queue.remove([item.ref], CONTROL())
        if (queueCache === before) rememberQueue(updated)
      }
    } else {
      throw new Error('未知操作：' + action)
    }
    return { ok: true }
  }

  async function bodyJson(request) {
    try {
      const text = await request.text()
      if (!text) return {}
      const data = JSON.parse(text)
      return data && typeof data === 'object' ? data : {}
    } catch {
      return {}
    }
  }

  async function handleRequest(request) {
    const url = new URL(request.url)
    const path = url.pathname
    if (path.startsWith('/api/audio/') && ['GET', 'HEAD'].includes(request.method)) {
      return output.audio(request, path.slice('/api/audio/'.length))
    }
    if (path === '/api/outputs' && request.method === 'GET') {
      try { return json(await output.devices()) }
      catch { return json({ items: [], hint: '暂时无法读取澜音的播放设备' }) }
    }
    if (path === '/api/output' && request.method === 'POST') {
      try { return json(await output.command(await bodyJson(request))) }
      catch (error) { return json({ error: String(error?.message || error) }, 409) }
    }
    if (path === '/api/output-settings' && request.method === 'POST') {
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json({ error: '请求格式无效' }, 415)
      try {
        const opened = await ctx.router.push({ name: 'settings' })
        if (!opened && (await ctx.router.current())?.name !== 'settings') throw Error()
        return json({ ok: true })
      } catch { return json({ error: '请在电脑上打开澜音设置，选择「播放与音效」' }, 409) }
    }
    if (request.method === 'GET' && (path === '/' || path === '/index.html')) {
      return new Response(renderPage(), {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      })
    }
    if (request.method === 'GET' && path === '/api/state') {
      try {
        return json(await snapshot(true))
      } catch (error) {
        return json({ error: String((error && error.message) || error) }, 500)
      }
    }
    if (request.method === 'GET' && path === '/api/queue') {
      try {
        const queue = await readQueue()
        const offset = Math.max(0, Math.trunc(Number(url.searchParams.get('offset')) || 0))
        const limit = Math.min(128, Math.max(1, Math.trunc(Number(url.searchParams.get('limit')) || 80)))
        const items = queue.items.slice(offset, offset + limit).map((item, i) => queueItemView(item, offset + i))
        return json({ revision: queue.revision, offset, items })
      } catch {
        return json({ error: '读取队列失败' }, 503)
      }
    }
    if (request.method === 'GET' && path === '/api/events') {
      if (!hasFavoriteLookup && Date.now() - favorites.checkedAt >= 30000) favorites.checkedAt = 0
      return feed.open()
    }
    if (request.method === 'GET' && path === '/api/artwork') {
      return artwork.read(url.searchParams.get('id'))
    }
    if (request.method === 'GET' && path === '/api/lyrics') {
      try {
        return json(await lyrics.read(Number(url.searchParams.get('track'))))
      } catch {
        return json({ error: '读取歌词失败' }, 503)
      }
    }
    if (request.method === 'POST' && path === '/api/hello') {
      const body = await bodyJson(request)
      const origin = String(body.origin || '').slice(0, 120)
      if (origin) {
        lastSeen = origin
        await publish()
      }
      return json({ ok: true })
    }
    if (request.method === 'POST' && path === '/api/control') {
      const body = await bodyJson(request)
      try {
        const result = ['favorite', 'remove-index', 'mode'].includes(body.action)
          ? await runControl(body) : await output.desktopControl(() => runControl(body))
        if (body.action === 'seek') progress = null
        const state = await snapshot(true).catch(() => null)
        if (state && body.action === 'seek') state.seeked = true
        if (state) feed.send(state)
        return json({ ...result, state })
      } catch (error) {
        const message = String((error && error.message) || error)
        ctx.log.warn('伴屏指令失败', { action: String(body && body.action), message })
        return json({ error: message }, 400)
      }
    }
    if (path === '/favicon.ico') return new Response(null, { status: 204 })
    return new Response('Not found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }

  async function publish() {
    try {
      await ctx.ui.views.setState('remote', {
        running: Boolean(handle),
        url: handle ? handle.url : '',
        lanUrls: handle?.lanUrls ?? null,
        port: handle ? handle.port : 0,
        lan,
        lastSeen,
        error: lastError,
        preview,
        display,
      })
    } catch {
      // 侧栏没有打开时忽略：页面打开后会主动调用 remote.status 拉一次。
    }
  }

  function playbackPreview(state) {
    return {
      status: state.status,
      track: state.track,
      count: state.queue.count,
      index: state.queue.currentIndex,
    }
  }

  function updatePreview(state) {
    if (!handle) return
    const next = playbackPreview(state)
    if (JSON.stringify(next) === JSON.stringify(preview)) return
    preview = next
    void publish()
  }

  async function stopServer() {
    favorites = emptyFavorites()
    const current = handle
    handle = null
    await output.stop().catch(() => ctx.log.warn('停止浏览器播放时未能恢复电脑音量，将在下次启动时重试'))
    preview = null
    feed.close()
    artwork.clear()
    playbackTrack = null
    progress = null
    queueCache = undefined
    if (current) {
      try {
        await current.close()
      } catch {
        // 已经关闭
      }
    }
    lan = false
  }

  async function ensureGrant(key, operation) {
    const { status } = await ctx.permissions.query({ key })
    if (status === 'granted') return true
    if (
      status === 'denied' ||
      status === 'restricted' ||
      status === 'unavailable' ||
      status === 'undeclared'
    ) {
      return false
    }
    const result = await ctx.permissions.request({ key, intent: operation && operation.userIntent })
    return result.status === 'granted'
  }

  async function startServer(useLan, operation, changePort) {
    if (starting) throw new Error('正在启动，请稍候')
    starting = true
    try {
      const required = [
        ['remote-serve', '「在本机运行网络服务」'],
        ...(useLan ? [['remote-lan', '「允许局域网设备访问插件服务」']] : []),
        ['player-read', '「读取播放状态和队列」'],
        ['player-control', '「控制播放和播放队列」'],
        ['music-control', '「控制其他音源的队列曲目」'],
      ]
      const missing = []
      for (const [key, label] of required) {
        const granted = await ensureGrant(key, operation)
        if (!granted) missing.push(label)
      }
      if (missing.length) {
        throw new Error('缺少插件权限：' + missing.join('、') + '。请在插件权限里允许后重试')
      }
      // 已授权的音源可补齐打开伴屏前就已开始播放的歌曲。
      await ensureGrant('lyrics-read', operation).catch(() => false)
      await ensureGrant('cover-read', operation).catch(() => false)
      await ensureGrant('audio-read', operation).catch(() => false)
      await ensureGrant('audio-private', operation).catch(() => false)
      await ensureGrant('source-audio', operation).catch(() => false)
      await ensureGrant('outputs', operation).catch(() => false)
      const operations = await ctx.app?.operations?.list().catch(() => [])
      favoriteSupported = Boolean(operations?.some(item => item.name === 'track.like'))
      favoriteReadable = (hasFavoriteLookup || !!playlists?.getTracks) && await ensureGrant('favorite-read', operation).catch(() => false)
      await displayWrite
      favoriteGranted = favoriteSupported && await ensureGrant('favorite-write', operation).catch(() => false)
      lastFavorite = undefined
      const saved = lastPort || await ctx.storage?.get(portKey)
      const previous = Number.isInteger(saved) && saved > 0 && saved <= 65535 ? saved : 0
      await stopServer()
      await output.recover()
      const listen = port => ctx.server.serve(handleRequest, {
        lan: useLan, port,
        permissionKey: 'remote-serve',
        ...(useLan ? { lanPermissionKey: 'remote-lan' } : {}),
      })
      // The host falls back to a free port on EADDRINUSE and returns the actual binding.
      let started = await listen(changePort ? 0 : previous)
      if (changePort && started.port === previous) {
        await started.close()
        started = await listen(previous === 65535 ? 49152 : previous + 1)
      }
      handle = started
      lastPort = started.port
      lan = useLan
      lastError = ''
      try { await ctx.storage?.set(portKey, lastPort) }
      catch { lastError = '服务已启动，但本次端口未能保存' }
      void feed.update()
      await publish()
      return { running: true, url: started.url, lanUrls: started.lanUrls ?? null, port: started.port, lan }
    } catch (error) {
      lastError = String((error && error.message) || error)
      await publish()
      throw error
    } finally {
      starting = false
    }
  }

  async function statusSnapshot() {
    await displayWrite
    return {
      display,
      running: Boolean(handle),
      url: handle ? handle.url : '',
      lanUrls: handle?.lanUrls ?? null,
      port: handle ? handle.port : 0,
      lan,
      lastSeen,
      error: lastError,
    }
  }

  ctx.actions.register('remote.start', async (input, operation) => {
    const useLan = !(input && input.lan === false)
    return startServer(useLan, operation, input?.changePort === true)
  })

  ctx.actions.register('remote.display', async (input) => {
    if (!validDisplay(input?.key, input?.enabled))
      throw Error('无效的显示设置')
    const save = displayWrite.then(async () => {
      const next = { ...display, [input.key]: input.enabled }
      await ctx.storage.set(displayKey, next)
      display = next
    })
    displayWrite = save.catch(() => {})
    await save
    await publish()
    if (handle) await feed.update()
    return { display }
  })

  ctx.actions.register('remote.stop', async () => {
    if (starting) throw Error('服务正在切换，请稍候')
    starting = true
    try {
      await stopServer()
      await publish()
      return { running: false }
    } finally { starting = false }
  })

  ctx.actions.register('remote.status', async () => {
    const info = await statusSnapshot()
    try {
      const now = await snapshot()
      return { ...info, preview: playbackPreview(now) }
    } catch (error) {
      info.error = String((error && error.message) || error)
      return info
    }
  })

  // 插件关闭或禁用时释放端口，避免端口被上一次运行占用。
  ctx.effects.add(() => stopServer())
  void output.recover().catch(() => {})
  for (const event of ['player.changed', 'player.progress', 'queue.changed']) {
    const off = ctx.events?.on(
      event,
      (data) => {
        if (event === 'player.progress' && handle && !output.view().session && playbackTrack != null &&
            Number.isFinite(data?.positionMs) && data.positionMs >= 0) {
          progress = { track: playbackTrack, at: Date.now(), positionMs: data.positionMs, durationMs: data.durationMs }
        } else if (event === 'player.changed') {
          progress = null
        }
        if (event === 'queue.changed' && (handle || queueCache)) rememberQueue(data)
        if (handle) void feed.update()
      },
      READ(),
    )
    if (off) ctx.effects.add(off)
  }
  const offLyrics = ctx.events?.on('lyrics.changed', (document) => {
    lyrics.update(document)
    if (handle) void feed.update()
  }, READ())
  if (offLyrics) ctx.effects.add(offLyrics)
  const offDevices = ctx.events?.on('devices.changed', (list) => {
    if (handle) void output.devicesChanged(list)
  }, call('outputs'))
  if (offDevices) ctx.effects.add(offDevices)
  const offFavorite = ctx.events?.on('track.like:done', ({ input, failed, prevented }) => {
    if (!handle || !favoriteReadable || failed || prevented) return
    const ref = input?.track?.ref
    if (!ref || typeof input.liked !== 'boolean') return
    recordFavorite(ref, input.liked)
    void feed.update()
  })
  if (offFavorite) ctx.effects.add(offFavorite)
  const offLibrary = ctx.events?.on('library.changed', () => {
    favorites = emptyFavorites()
    if (handle && favoriteReadable) void feed.update()
  }, call('favorite-read'))
  if (offLibrary) ctx.effects.add(offLibrary)
  const offPermissions = ctx.events?.on('permissions.changed', async ({ keys }) => {
    if (keys.includes('player-read')) queueCache = undefined
    if (!favoriteSupported || !keys.some(key => key === 'favorite-write' || key === 'favorite-read')) return
    favorites = emptyFavorites()
    lastFavorite = undefined
    favoriteReadable = (hasFavoriteLookup || !!playlists?.getTracks) && (await ctx.permissions.query({ key: 'favorite-read' })).status === 'granted'
    favoriteGranted = (await ctx.permissions.query({ key: 'favorite-write' })).status === 'granted'
    if (handle) void feed.update()
  }, READ())
  if (offPermissions) ctx.effects.add(offPermissions)

  ctx.log.info('在侧栏打开「澜音伴屏」即可启动伴屏服务')
})
