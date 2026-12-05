// 模拟澜音宿主：只实现本插件用到的 ctx 成员，用来离线跑 dist/plugin.js。
import assert from 'node:assert/strict'
import http from 'node:http'
import { Readable } from 'node:stream'

export function createMockHost() {
  const TRACKS = [
    { id: 'a', title: 'Fixture One', artist: 'Fixture A', ms: 185000 },
    { id: 'b', title: 'Fixture Two', artist: 'Fixture B', ms: 210000 },
    { id: 'c', title: 'Fixture Three', artist: 'Fixture C', ms: 96000 },
    { id: 'd', title: 'Fixture Four', artist: 'Fixture D', ms: 240000 },
  ]

  const entity = (row) => ({
    ref: { providerId: 'fixture', kind: 'track', id: row.id, scope: 'provider' },
    title: row.title,
    subtitle: row.artist,
    durationMs: row.ms,
    playable: true,
    capabilities: ['play'],
    metadata: {
      artists: [row.artist],
      album: { title: 'Fixture Album' },
      artworkUrl: 'https://img.invalid/' + row.id + '.jpg',
    },
  })

  const queueItems = TRACKS.map(entity)
  const player = {
    status: 'paused',
    track: queueItems[0],
    positionMs: 12000,
    durationMs: 185000,
    volume: 0.6,
    muted: false,
    repeat: 'all',
    shuffle: false,
  }

  const calls = []
  const actions = new Map()
  const viewStates = new Map()
  const musicPlays = []
  const events = new Map()
  let playerPlayError = null
  let queueRevision = 1

  const currentIndex = () =>
    queueItems.findIndex((item) => player.track && item.ref.id === player.track.ref.id)

  const playAt = (index) => {
    const item = queueItems[index]
    if (!item) return
    player.track = item
    player.durationMs = item.durationMs || 0
    player.positionMs = 0
    player.status = 'playing'
  }

  function startFakeServer(handler, port = 0) {
    const server = http.createServer(async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = chunks.length ? Buffer.concat(chunks) : undefined
      const request = new Request('http://127.0.0.1' + req.url, {
        method: req.method,
        headers: req.headers,
        body: body && body.length ? body : undefined,
        duplex: 'half',
      })
      const response = await handler(request)
      res.statusCode = response.status
      response.headers.forEach((value, key) => res.setHeader(key, value))
      if (!response.body) {
        res.end()
        return
      }
      const stream = Readable.fromWeb(response.body)
      res.on('close', () => stream.destroy())
      stream.pipe(res)
    })
    return new Promise((resolve, reject) => {
      server.once('error', error => {
        if (!port || error.code !== 'EADDRINUSE') return reject(error)
        server.once('error', reject)
        server.listen(0, '127.0.0.1')
      })
      server.once('listening', () => {
        const { port } = server.address()
        resolve({
          url: 'http://127.0.0.1:' + port,
          port,
          close: () => new Promise((done) => server.close(() => done())),
        })
      })
      server.listen(port, '127.0.0.1')
    })
  }

  const ctx = {
    plugin: { id: 'local.lan-remote' },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    effects: {
      disposers: [],
      add(dispose) {
        ctx.effects.disposers.push(dispose)
      },
    },
    actions: { register(id, handler) { actions.set(id, handler) } },
    permissions: {
      async query() { return { status: 'granted' } },
      async request() { return { status: 'granted' } },
      async getGranted() { return [] },
      async requestGroup() { return { status: 'granted', grants: [] } },
    },
    server: { serve(handler, options) { return startFakeServer(handler, options?.port) } },
    events: {
      on(name, listener) {
        events.set(name, listener)
        return () => events.delete(name)
      },
    },
    music: {
      async play(ref, call) {
        calls.push('music.play')
        musicPlays.push({ ref, call })
        if (!ref) throw new Error('无效的播放请求')
        const index = queueItems.findIndex((item) => item.ref.id === ref.id)
        playAt(index < 0 ? 0 : index)
      },
    },
    player: {
      async getState() {
        calls.push('player.getState')
        return { ...player }
      },
      async play(ref) {
        calls.push('player.play')
        if (playerPlayError) throw new Error(playerPlayError)
        if (!ref) {
          player.status = 'playing'
          return
        }
        const index = queueItems.findIndex((item) => item.ref.id === ref.id)
        playAt(index < 0 ? 0 : index)
      },
      async pause() {
        calls.push('player.pause')
        player.status = 'paused'
      },
      async next() {
        calls.push('player.next')
        playAt((currentIndex() + 1) % queueItems.length)
      },
      async previous() {
        calls.push('player.previous')
        playAt((currentIndex() - 1 + queueItems.length) % queueItems.length)
      },
      async seek(ms) {
        calls.push('player.seek')
        player.positionMs = ms
      },
      async setVolume(volume) {
        calls.push('player.setVolume')
        player.volume = volume
      },
      async setMode(mode) {
        calls.push('player.setMode')
        // Match the desktop player, which stores one of sequence, random and single.
        if (mode.shuffle === true) {
          player.repeat = 'off'
          player.shuffle = true
        } else if (mode.repeat === 'one') {
          player.repeat = 'one'
          player.shuffle = false
        } else if (mode.repeat === 'all' || mode.shuffle === false) {
          player.repeat = 'all'
          player.shuffle = false
        }
        if (typeof mode.muted === 'boolean') player.muted = mode.muted
      },
    },
    queue: {
      async get() {
        calls.push('queue.get')
        return { items: queueItems.slice(), currentIndex: currentIndex(), revision: 'rev-' + queueRevision }
      },
      async remove(refs) {
        calls.push('queue.remove')
        for (const ref of refs) {
          const index = queueItems.findIndex((item) => item.ref.id === ref.id)
          if (index >= 0) queueItems.splice(index, 1)
        }
        return { items: queueItems.slice(), currentIndex: currentIndex(), revision: 'rev-' + ++queueRevision }
      },
    },
    ui: {
      views: { async setState(viewId, state) { viewStates.set(viewId, state) } },
      pages: {},
      async notify() {},
    },
  }

  return {
    ctx,
    actions,
    viewStates,
    player,
    queueItems,
    calls,
    musicPlays,
    emit(name, value) {
      events.get(name)?.(value)
    },
    setPlayerPlayError(message) {
      playerPlayError = message
    },
    operation: () => ({ id: 'fixture-op', deadlineAt: Date.now() + 20000, signal: new AbortController().signal }),
  }
}

export function loadArtifact(code, pathLabel = 'dist/plugin.js') {
  const artifact = { exports: {} }
  new Function('exports', 'module', code)(artifact.exports, artifact)
  const plugin = artifact.exports
  assert.equal(typeof plugin.activate, 'function', pathLabel + ' 含 activate 入口')
  return plugin
}
