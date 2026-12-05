import { serveAudio } from './audio-range.js'

const LEASE_MS = 7000
const validKey = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
const sameTrack = (a, b) => Boolean(a && b && a.providerId === b.providerId &&
  String(a.id) === String(b.id) && a.connectionId === b.connectionId && a.pluginId === b.pluginId)
const recoveryKey = 'browser-output-original-volume'

export function createBrowserOutput(ctx, call, notify, readQueue) {
  const read = () => ctx.player.getState(call('player-read'))
  const control = () => call('player-control')
  let active, pending, timer
  let lastQueueIndex = -1
  let cast = ''
  let devicesRevision = 0
  let generation = Date.now()
  let work = Promise.resolve()
  function serial(task) {
    const result = work.then(task)
    work = result.catch(() => {})
    return result
  }

  function view() {
    return { session: active?.id || 0, generation, dlna: cast, devicesRevision, returnRequested: Boolean(active?.returnRequested) }
  }
  let advertised
  async function supports(method) {
    if (typeof ctx.devices?.[method] !== 'function') return false
    if (!ctx.capabilities?.get) return true
    advertised ??= ctx.capabilities.get('devices').then(result => result.methods || []).catch(() => {
      advertised = undefined
      return []
    })
    return (await advertised).includes(method)
  }
  async function devices(scan = false) {
    if (!ctx.devices || (await ctx.permissions.query({ key: 'outputs' })).status !== 'granted') {
      const hint = '请在澜音的插件权限中允许「控制播放设备」，以查看电脑输出和 DLNA 设备'
      if (scan) throw Error(hint)
      return { items: [], hint }
    }
    const canScan = await supports('refreshDlna')
    if (scan && !canScan) throw Error('请在电脑的音频输出设置中扫描设备')
    const epoch = generation
    const revision = devicesRevision
    let list = await ctx.devices.list(call('outputs'))
    if (scan) {
      const discovered = await ctx.devices.refreshDlna(call('outputs'))
      list = [...list.filter(item => item.kind === 'local'), ...discovered]
    }
    if (generation === epoch && devicesRevision === revision) reflectSelection(list)
    return { items: list.filter(item => item.available && ['local', 'dlna'].includes(item.kind)),
      canScan, canDisconnect: await supports('disconnectDlna'), output: view() }
  }
  function reflectSelection(list) {
    if (!list?.some(item => typeof item.selected === 'boolean')) return false
    const selected = list.find(item => item.kind === 'dlna' && item.selected)?.id || ''
    if (cast !== selected) {
      cast = selected
      generation++
      pending = null
      notify()
    }
    return true
  }

  async function devicesChanged(list) {
    devicesRevision++
    const epoch = generation
    // The desktop unmutes its player when the user disconnects the renderer.
    if (!reflectSelection(list) && cast) {
      const state = await read().catch(() => null)
      if (epoch === generation && state?.track && state.muted === false) {
        cast = ''
        generation++
      }
    }
    notify()
  }

  function checkCastStopped(state) {
    if (cast && (!state.track || state.muted)) throw Error('请在电脑的「DLNA 投屏设备」中点当前设备旁的停止按钮，再选择输出')
  }

  async function disconnectCast(id, state) {
    if (!id) return
    if (!(await supports('disconnectDlna'))) {
      checkCastStopped(state || await read())
    } else if (!(await ctx.devices.disconnectDlna(id, call('outputs')))) {
      await devices()
      throw Error('投屏设备已变化，请重新选择')
    }
    if (cast === id) {
      cast = ''
      generation++
      pending = null
      notify()
    }
  }

  async function browserSource(ref, result) {
    if (!result?.ok) throw Error(result?.error?.message || '音源未能解析这首歌')
    if (!/^ceru-media:\/\//i.test(result.url)) return result
    if ((await ctx.permissions.query({ key: 'source-audio' })).status !== 'granted')
      throw Error('请在澜音的伴屏权限中允许调用音源插件服务')
    const serviceId = 'browser-audio.' + ref.providerId
    const providers = (await ctx.plugins.list()).filter(plugin =>
      plugin.services.some(service => service.id === serviceId))
    const provider = providers.length === 1 ? providers[0] : providers.find(p => p.pluginId === ref.pluginId)
    if (!provider) throw Error('此曲目使用桌面媒体流，请更新音源和伴屏至支持浏览器接力的版本')
    if (!Number.isSafeInteger(result.expiresAt) || result.expiresAt <= Date.now())
      throw Error('音源未提供有效的临时播放凭据，请重新选择曲目')
    const service = await ctx.plugins.use(provider.pluginId, serviceId)
    const media = await service?.open({ trackId: ref.id, expiresAt: result.expiresAt })
    if (!media?.url) throw Error('音源的临时播放地址已失效，请重新选择曲目')
    const url = new URL(media.url)
    if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
        url.username || url.password) throw Error('音源未提供有效的本机音频地址')
    return { url: url.href, expiresAt: result.expiresAt }
  }

  async function prepare(input) {
    if (!validKey(input.owner) || !validKey(input.ticket)) throw Error('无效的浏览器会话')
    const session = active
    const epoch = generation
    if (session && input.owner !== session.owner) throw Error('另一台浏览器正在播放，请先切回澜音')
    const player = await read()
    if (!(await supports('disconnectDlna'))) checkCastStopped(player)
    let item = player.track
    const pick = input.pick || 'current'
    if (pick !== 'current') {
      if (!session || (input.session != null && input.session !== session.id)) throw Error('浏览器播放已结束')
      const queue = await readQueue(pick === 'index')
      if (!queue.items?.length || (input.revision != null && input.revision !== queue.revision))
        throw Error('播放队列已变化，请重新选择')
      const i = queue.items.findIndex(row => sameTrack(row.ref, session.media.ref))
      let index
      if (pick === 'index') index = input.index
      else if (pick === 'ended' && player.repeat === 'one') index = i
      else if (['next', 'previous', 'ended'].includes(pick)) {
        const length = queue.items.length
        const step = player.shuffle && length > 1 ? 1 + Math.floor(Math.random() * (length - 1)) : pick === 'previous' ? -1 : 1
        if (pick === 'ended' && !player.shuffle && player.repeat === 'off' && i === length - 1) return { ended: true }
        index = (i + step + length) % length
      }
      item = Number.isInteger(index) && queue.items[index]
    }
    if (!item?.ref) throw Error('没有可在浏览器播放的曲目')
    const result = await browserSource(item.ref, await ctx.music.tracks.resolve(item.ref, undefined, call('music-control')))
    if (!/^https?:\/\//i.test(result.url))
      throw Error('此音源未提供浏览器可读取的音频地址')
    const url = new URL(result.url)
    if (url.username || url.password) throw Error('不支持此音频地址')
    const loopback = /^(localhost|127\..*|\[::1\])$/i.test(url.hostname)
    if (loopback && (await ctx.permissions.query({ key: 'audio-private' })).status !== 'granted')
      throw Error('此音源使用电脑本地地址，请在澜音中允许插件访问局域网音频')
    if (loopback && (await ctx.permissions.query({ key: 'audio-read' })).status !== 'granted')
      throw Error('请在澜音中允许插件分段读取音频')
    if (generation !== epoch || active !== session || (pending && pending.until > Date.now() && pending.owner !== input.owner))
      throw Error('播放设备已变化，请重试')
    pending = { owner: input.owner, ticket: input.ticket, track: item, ref: item.ref, url: url.href,
      headers: result.requestHeaders || {}, expiresAt: result.expiresAt, until: Date.now() + 60000, pick,
      durationMs: Number(item.durationMs ?? item.metadata?.durationMs) || 0 }
    return { direct: loopback || Object.keys(pending.headers).length ? '' : url.href,
      proxy: '/api/audio/' + pending.ticket, playing: pick !== 'current' || player.status === 'playing',
      positionMs: pick === 'current' ? player.positionMs : 0 }
  }

  function sample(input) {
    if (!Number.isSafeInteger(input.positionMs) || input.positionMs < 0 ||
      input.positionMs > 86400000 || typeof input.playing !== 'boolean') throw Error('播放进度无效')
    const durationMs = Number.isSafeInteger(input.durationMs) && input.durationMs > 0 && input.durationMs <= 86400000
      ? input.durationMs : 0
    return { positionMs: input.positionMs, playing: input.playing, ended: input.ended === true,
      buffering: input.buffering === true, durationMs, sampledAt: Date.now() }
  }
  function leader() {
    if (!active) return null
    return { track: active.media.track, positionMs: active.positionMs, sampledAt: active.sampledAt,
      durationMs: active.durationMs || active.media.durationMs,
      status: active.playing ? 'playing' : active.ended ? 'ended' : active.buffering ? 'loading' : 'paused' }
  }
  async function align(session, precise, phase = 'sync') {
    let state = await read()
    if (state.volume !== 0) await ctx.player.setVolume(0, control())
    const changed = !sameTrack(state.track?.ref, session.media.ref)
    const desktopDuration = (!changed && state.durationMs) || session.media.durationMs
    const duration = session.durationMs && desktopDuration
      ? Math.min(session.durationMs, desktopDuration) : session.durationMs || desktopDuration
    // A heartbeat has no authority to reselect a song. The desktop may crossfade
    // early, or the stream duration may differ from the catalog's metadata.
    if ((phase === 'sync' && (changed || session.ended)) ||
        (phase === 'release' && session.ended)) {
      if (state.status === 'playing') await ctx.player.pause(control())
      if (!changed && duration > 0) {
        const parkedAt = Math.min(session.positionMs, Math.max(0, duration - 750))
        if (Math.abs(state.positionMs - parkedAt) > 1500) await ctx.player.seek(parkedAt, control())
      }
      return
    }
    if (changed) {
      await ctx.player.play(session.media.ref, control())
      state = await read()
      if (!sameTrack(state.track?.ref, session.media.ref)) throw Error('澜音未切换到目标曲目')
    }
    if (!session.playing && state.status === 'playing') await ctx.player.pause(control())
    if (precise || changed || Math.abs(state.positionMs - session.positionMs) > 1500)
      await ctx.player.seek(session.positionMs, control())
    if (session.playing && state.status !== 'playing') await ctx.player.play(undefined, control())
  }

  async function release(session, forcePause) {
    if (!session || session !== active) return
    if (forcePause) session.playing = false
    let failed
    try {
      await align(session, true, 'release')
    } catch (error) {
      // Never restore an audible desktop playing an unrelated track.
      await ctx.player.pause(control())
      if (!forcePause) failed = error
    }
    await ctx.player.setVolume(session.volume, control())
    active = null
    generation++
    pending = null
    clearTimeout(timer)
    await ctx.storage?.delete(recoveryKey)
    notify()
    if (failed) throw failed
  }
  function arm(session) {
    clearTimeout(timer)
    const deadline = session.deadline = Date.now() + LEASE_MS
    timer = setTimeout(() => {
      void serial(async () => {
        if (active === session && session.deadline === deadline) await release(session, true)
      }).catch(() => { if (active === session) arm(session) })
    }, LEASE_MS)
  }

  async function command(input) {
    if (input.action === 'scan') return devices(true)
    if (input.action === 'prepare') return prepare(input)
    if (input.action === 'reclaim') {
      const session = active
      if (!session || input.session !== session.id) throw Error('播放设备已变化')
      session.returnRequested = true
      notify()
      // The owner silences its speaker and supplies its final position before
      // the desktop is made audible. A lost owner is parked by the lease timer.
      const deadline = Date.now() + LEASE_MS + 1000
      while (active === session && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 150))
      if (active === session) throw Error('正在等待播放中的浏览器交接，请稍后重试')
      return view()
    }
    return serial(async () => {
      if (input.action === 'disconnect' || (input.action === 'desktop' && !active)) {
        const id = input.id || (input.action === 'desktop' ? cast : '')
        if (id && id !== cast) throw Error('投屏设备已变化，请重新选择')
        await disconnectCast(id)
        return view()
      }
      if (input.action === 'local' || input.action === 'dlna') {
        if (input.action === 'dlna' && active) throw Error('请先切回澜音')
        const { items, hint } = await devices()
        const target = items.find(item => item.kind === input.action && item.id === input.id)
        if (!target) throw Error(hint || '此输出设备已不可用，请重新选择')
        if (cast === target.id) return view()
        if (cast && !(await supports('disconnectDlna'))) checkCastStopped(await read())
        await ctx.devices.select(target.id, call('outputs'))
        generation++
        pending = null
        cast = target.kind === 'dlna' ? target.id : ''
        notify()
        return view()
      }
      if (input.action === 'cancel') {
        if (pending?.owner === input.owner && pending.ticket === input.ticket) pending = null
        return view()
      }
      if (input.action === 'commit') {
        if (active?.owner === input.owner && active.media.ticket === input.ticket) return view()
        const next = pending
        if (!next || next.owner !== input.owner || next.ticket !== input.ticket || next.until < Date.now())
          throw Error('音频准备已过期')
        const prev = active
        if (prev && prev.owner !== input.owner) throw Error('播放设备已变化')
        const state = await read()
        if (next.pick === 'current' && (!sameTrack(state.track?.ref, next.ref) ||
          (state.status === 'playing') !== input.playing))
          throw Error('准备期间澜音的播放状态已变化，请重试')
        const original = prev?.volume ?? state.volume
        const current = { id: ++generation, owner: input.owner, volume: original,
          media: next, seq: 0, ...sample(input) }
        if (cast) await disconnectCast(cast, state)
        if (!prev) await ctx.storage?.set(recoveryKey, original)
        active = current
        pending = null
        try {
          await align(current, true, 'commit')
        } catch (error) {
          if (prev) {
            active = prev
            arm(prev)
            if (prev.ended) await align(prev, true)
            else await align(prev, true, 'commit')
          } else {
            try {
              await ctx.player.setVolume(original, control())
              active = null
              await ctx.storage?.delete(recoveryKey)
            } finally { if (active) arm(active) }
          }
          throw error
        }
        cast = ''
        arm(current)
        notify()
        return view()
      }
      const session = active
      if (!session || session.owner !== input.owner || session.id !== input.session)
        throw Error('浏览器播放会话已结束')
      if (input.action === 'return' || input.action === 'sync') {
        if (!Number.isSafeInteger(input.seq) || input.seq <= session.seq) return view()
        const state = sample(input)
        const precise = state.playing !== session.playing || input.seek === true
        Object.assign(session, state, { seq: input.seq })
        arm(session)
        if (input.action === 'return') await release(session, false)
        else await align(session, precise)
        return view()
      }
      throw Error('未知播放设备操作')
    })
  }
  function audio(request, ticket) {
    const entry = active?.media.ticket === ticket ? active.media :
      pending?.ticket === ticket && pending.until >= Date.now() ? pending : null
    if (entry?.expiresAt && entry.expiresAt <= Date.now()) return new Response(null, { status: 410 })
    return serveAudio(request, entry, (url, headers, signal) => {
      const options = call('audio-read')
      return ctx.http.request({ ...options, operation: { ...options.operation, signal },
        url, headers, responseType: 'arraybuffer' })
    })
  }
  return {
    view, leader, devices, devicesChanged, command, audio,
    queueIndex(queue, ref) {
      if (!queue || !ref) return -1
      if (sameTrack(queue.items[queue.currentIndex]?.ref, ref)) return queue.currentIndex
      if (!sameTrack(queue.items[lastQueueIndex]?.ref, ref)) {
        lastQueueIndex = queue.items.findIndex(item => sameTrack(item.ref, ref))
      }
      return lastQueueIndex
    },
    desktopControl: task => serial(() => {
      if (active) throw Error('请在正在播放的浏览器中操作或切回澜音')
      return task()
    }),
    recover: () => serial(async () => {
      const volume = await ctx.storage?.get(recoveryKey)
      if (typeof volume !== 'number' || active) return
      if ((await read()).volume === 0) {
        await ctx.player.pause(control())
        await ctx.player.setVolume(volume, control())
      }
      await ctx.storage.delete(recoveryKey)
    }),
    stop: () => serial(async () => {
      generation++
      pending = null
      try { await release(active, true) }
      finally {
        clearTimeout(timer)
        active = null
        cast = ''
      }
    }),
  }
}
