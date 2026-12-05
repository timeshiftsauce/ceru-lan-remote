import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createMockHost, loadArtifact } from './mock-host.mjs'

const plugin = loadArtifact(await readFile(new URL('../dist/plugin.js', import.meta.url), 'utf8'))
const host = createMockHost()
const { ctx, player } = host
const saved = new Map()
ctx.storage = {
  get: async key => saved.get(key) ?? null,
  set: async (key, value) => saved.set(key, value),
  delete: async key => saved.delete(key),
}
let mediaUrl = 'https://audio.example.test/one'
let expiresAt
let upstream
ctx.music.tracks = { resolve: async () => ({ ok: true, url: mediaUrl, expiresAt }) }
const raw = Buffer.alloc(1024 * 1024 + 99)
for (let n = 0; n < raw.length; n++) raw[n] = n % 251
ctx.http = { async request({ headers, url }) {
  assert.equal(url, upstream || mediaUrl)
  const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range)
  const from = Number(a), end = Math.min(Number(b), raw.length - 1)
  assert.ok(end - from < 1024 * 1024)
  if (from > end) return { status: 416, headers: { 'content-range': 'bytes */' + raw.length } }
  return { status: 206, headers: { 'content-range': 'bytes ' + from + '-' + end + '/' + raw.length,
    'content-type': 'audio/mpeg' }, body: raw.subarray(from, end + 1) }
} }
const dlna = { id: 'dlna:test', name: '客厅', kind: 'dlna', available: true }
const speaker = { id: 'local:test', name: '桌面音箱', kind: 'local', available: true }
let selected
ctx.devices = {
  list: async () => [dlna, speaker, { ...speaker, id: 'local:gone', available: false }],
  select: async id => { selected = id; player.muted = id === dlna.id },
}
let settingsRoute
ctx.router = { push: async target => { settingsRoute = target; return true } }
await plugin.activate(ctx)
const { url } = await host.actions.get('remote.start')({ lan: false }, host.operation())
const owner = 'b'.repeat(32)
const ticket = 'c'.repeat(32)
const submit = async (action, fields = {}) => {
  const response = await fetch(url + '/api/output', { method: 'POST', body: JSON.stringify({ owner, action, ...fields }) })
  const result = await response.json()
  if (!response.ok) throw Error(result.error)
  return result
}
const snap = () => fetch(url + '/api/state').then(r => r.json())
try {
  player.status = 'playing'
  const volume = player.volume
  mediaUrl = 'ceru-local://track/unavailable'
  await assert.rejects(submit('prepare', { ticket }), /音频地址/)
  assert.equal(player.volume, volume)
  assert.equal(player.status, 'playing')
  mediaUrl = 'ceru-media://00000000-0000-4000-8000-000000000000'
  expiresAt = Date.now() + 60000
  let services = []
  let address
  ctx.plugins = {
    list: async () => services,
    use: async (id, service) => {
      assert.equal(id, 'example.source')
      assert.equal(service, 'browser-audio.fixture')
      return { open: async input => {
        assert.deepEqual(input, { trackId: player.track.ref.id, expiresAt })
        return address
      } }
    },
  }
  await assert.rejects(submit('prepare', { ticket }), /支持浏览器接力/)
  services = [{pluginId: 'example.source', services: [{id:'browser-audio.fixture'}]}]
  await assert.rejects(submit('prepare', { ticket }), /已失效/)
  address = {url:'https://example.test/private-audio'}
  await assert.rejects(submit('prepare', { ticket }), /本机音频地址/)
  const query = ctx.permissions.query
  let denied = 'source-audio'
  ctx.permissions.query = async arg => arg.key === denied ? {status:'denied'} : query(arg)
  await assert.rejects(submit('prepare', { ticket }), /调用音源插件服务/)
  address = {url:'http://127.0.0.1:15999/test-track'}
  denied = 'audio-private'
  await assert.rejects(submit('prepare', { ticket }), /局域网音频/)
  ctx.permissions.query = query
  upstream = address.url
  const bridged = await submit('prepare', { ticket })
  assert.equal(bridged.direct, '')
  assert.ok(!JSON.stringify(bridged).includes('127.0.0.1'))
  const segment = await fetch(url + bridged.proxy, {headers:{Range:'bytes=1000-1999'}})
  assert.equal(segment.status, 206)
  assert.deepEqual(Buffer.from(await segment.arrayBuffer()), raw.subarray(1000,2000))
  assert.equal(player.volume, volume)
  await submit('cancel', { ticket })
  assert.equal((await fetch(url + bridged.proxy)).status, 404)
  upstream = undefined
  expiresAt = undefined
  mediaUrl = 'https://audio.example.test/one'
  const ready = await submit('prepare', { ticket })
  assert.equal(player.volume, volume)
  assert.equal(ready.direct, mediaUrl)
  assert.equal((await fetch(url + ready.proxy, { method: 'HEAD' })).headers.get('content-length'), String(raw.length))
  for (const [range, from, end] of [['bytes=0-1', 0, 1], ['bytes=50-', 50, raw.length - 1],
    ['bytes=-27', raw.length - 27, raw.length - 1]]) {
    const response = await fetch(url + ready.proxy, { headers: { range } })
    assert.equal(response.status, 206)
    assert.equal(response.headers.get('content-range'), 'bytes ' + from + '-' + end + '/' + raw.length)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), raw.subarray(from, end + 1))
  }
  assert.equal((await fetch(url + ready.proxy, { headers: { range: 'bytes=' + raw.length + '-' } })).status, 416)
  let { session } = await submit('commit', { ticket, positionMs: 12900, playing: true })
  assert.equal(player.volume, 0)
  assert.equal(player.status, 'playing')
  assert.equal(player.positionMs, 12900)
  assert.equal((await snap()).output.session, session)
  await assert.rejects(submit('prepare', { owner: 'a'.repeat(32), ticket }), /另一台浏览器/)
  await submit('sync', { session, seq: 2, positionMs: 14500, playing: false })
  assert.deepEqual([player.positionMs, player.status], [14500, 'paused'])
  await submit('sync', { session, seq: 1, positionMs: 13000, playing: true })
  assert.deepEqual([player.positionMs, player.status], [14500, 'paused'])
  await submit('sync', { session, seq: 3, positionMs: 73100, playing: true, seek: true })
  assert.deepEqual([player.positionMs, player.status], [73100, 'playing'])
  const newTicket = 'd'.repeat(32)
  await submit('prepare', { pick: 'index', index: 1, revision: (await snap()).queue.revision, ticket: newTicket })
  const next = await submit('commit', { ticket: newTicket, positionMs: 128, playing: true })
  await assert.rejects(submit('sync', { session, seq: 4, positionMs: 90, playing: false }), /已结束/)
  session = next.session
  assert.equal(player.track.title, 'Fixture Two')
  assert.equal((await fetch(url + ready.proxy)).status, 404)
  const ending = session
  const endMs = player.durationMs - 18000 // The browser stream is shorter than the catalog duration.
  const beforeCrossfade = await snap()
  const refTwo = player.track.ref
  host.emit('lyrics.changed', { track: refTwo, lines: [{text:'Two'}] })
  await submit('sync', { session: ending, seq: 1, positionMs: endMs - 2500, durationMs: endMs, playing: true, seek: true })
  assert.equal(player.status, 'playing', '曲尾拖动也保持播放')
  assert.ok(player.positionMs < endMs)
  await ctx.player.next() // The desktop's own ended event won the race.
  const nextId = player.track.ref.id
  host.emit('player.changed')
  host.emit('lyrics.changed', { track: player.track.ref, lines: [{text:'Three'}] })
  const playsBeforeEof = host.calls.filter(call => call === 'player.play').length
  await submit('sync', { session: ending, seq: 2, positionMs: endMs - 1700, playing: true })
  assert.equal(player.track.ref.id, nextId, '迟到的播放心跳不能选回上一首')
  const shown = await snap()
  assert.equal(shown.track.title, 'Fixture Two')
  assert.equal(shown.track.artwork, beforeCrossfade.track.artwork)
  assert.equal(shown.lyrics.track, beforeCrossfade.lyrics.track)
  assert.equal(shown.queue.currentIndex, 1)
  assert.equal(shown.status, 'playing')
  assert.equal(shown.positionMs, endMs - 1700)
  assert.equal((await (await fetch(url + '/api/lyrics?track=' + shown.lyrics.track)).json()).document.lines[0].text, 'Two')
  const ended = { session: ending, positionMs: endMs, playing: false, ended: true }
  await submit('sync', { ...ended, seq: 3 })
  const endTicket = 'e'.repeat(32)
  await submit('prepare', { session: ending, ticket: endTicket, pick: 'ended' })
  await submit('sync', { ...ended, seq: 4, seek: true })
  assert.equal(player.track.ref.id, nextId, '下一首缓冲期间不能跳回旧曲')
  assert.equal(host.calls.filter(call => call === 'player.play').length, playsBeforeEof)
  session = (await submit('commit', { ticket: endTicket, positionMs: 120, playing: true })).session
  assert.equal(player.track.ref.id, nextId)
  assert.equal((await snap()).track.title, 'Fixture Three')
  assert.equal(player.status, 'playing')
  await assert.rejects(submit('sync', { ...ended, seq: 5 }), /已结束/)
  await assert.rejects(submit('prepare', { session: ending, ticket, pick: 'ended' }), /已结束/)
  await submit('return', { session, seq: 1, positionMs: 42000, playing: false })
  assert.deepEqual([player.positionMs, player.status, player.volume], [42000, 'paused', volume])
  assert.deepEqual([...saved.keys()], ['remote-last-port'])
  await submit('prepare', { ticket })
  const pausedLease = await submit('commit', { ticket, positionMs: 42000, playing: false })
  assert.equal(player.status, 'paused')
  const requested = submit('reclaim', { owner: 'a'.repeat(32), session: pausedLease.session })
  const deadline = Date.now() + 1500
  while (!(await snap()).output.returnRequested && Date.now() < deadline) await new Promise(r => setTimeout(r, 30))
  assert.equal((await snap()).output.returnRequested, true)
  assert.equal(player.volume, 0, '另一浏览器等待领播端静音并确认最后进度')
  await submit('local', { id: speaker.id })
  assert.equal(selected, speaker.id)
  assert.equal(player.volume, 0, '选择电脑输出后应在浏览器交接完成时恢复音量')
  await submit('return', { session: pausedLease.session, seq: 1, positionMs: 45000, playing: true })
  assert.equal((await requested).session, 0)
  assert.deepEqual([player.positionMs, player.status, player.volume], [45000, 'playing', volume])
  await submit('prepare', { ticket })
  const lease = await submit('commit', { ticket, positionMs: 42000, playing: true })
  await submit('sync', { session: lease.session, seq: 1, positionMs: 43210, playing: true })
  const timeout = Date.now() + 10000
  while ((await snap()).output.session && Date.now() < timeout) await new Promise(r => setTimeout(r, 150))
  assert.deepEqual([player.positionMs, player.status, player.volume], [43210, 'paused', volume])
  assert.deepEqual((await (await fetch(url + '/api/outputs')).json()).items, [dlna, speaker])
  await assert.rejects(submit('local', { id: 'local:gone' }), /不可用/)
  await assert.rejects(submit('local', { id: dlna.id }), /不可用/)
  await submit('dlna', { id: dlna.id })
  assert.equal(selected, dlna.id)
  await assert.rejects(submit('local', { id: speaker.id }), /停止按钮/)
  await assert.rejects(submit('desktop'), /停止按钮/)
  await assert.rejects(submit('prepare', { ticket }), /停止按钮/)
  const settings = await fetch(url + '/api/output-settings', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })
  assert.ok(settings.ok)
  assert.deepEqual(settingsRoute, { name: 'settings' })
  assert.equal((await snap()).output.dlna, dlna.id, '打开设置不会断开投屏')
  const revision = (await snap()).output.devicesRevision
  player.muted = false // Desktop stopped casting and unmuted its audio element.
  host.emit('devices.changed', [dlna, speaker])
  const stopped = await snap()
  assert.equal(stopped.output.devicesRevision, revision + 1)
  assert.equal(stopped.output.dlna, '')
  await submit('local', { id: speaker.id })
  assert.equal(selected, speaker.id)
  await submit('prepare', { ticket })
  let scans = 0
  const newlyFound = { ...dlna, id: 'dlna:second', name: '另一台音箱' }
  ctx.devices.refreshDlna = async () => { scans++; return [dlna, newlyFound] }
  ctx.devices.disconnectDlna = async id => {
    if (id !== selected) return false
    selected = speaker.id
    player.muted = false
    return true
  }
  ctx.devices.list = async () => [dlna, speaker].map(item => ({ ...item, selected: item.id === selected }))
  const scan = await submit('scan')
  assert.equal(scan.canScan, true)
  assert.deepEqual(scan.items.map(item => item.id), [speaker.id, dlna.id, newlyFound.id])
  assert.equal(scans, 1)
  await submit('dlna', { id: dlna.id })
  await assert.rejects(submit('disconnect', { id: 'dlna:old' }), /已变化/)
  assert.equal(selected, dlna.id)
  await submit('disconnect', { id: dlna.id })
  assert.equal(selected, speaker.id)
  await submit('dlna', { id: dlna.id })
  await submit('prepare', { ticket })
  assert.equal(selected, dlna.id)
  const handoff = await submit('commit', { ticket, positionMs: 45000, playing: player.status === 'playing' })
  assert.equal(selected, speaker.id)
  assert.equal(player.volume, 0)
  await submit('return', { session: handoff.session, seq: 1, positionMs: 46000, playing: true })
  console.log('OK 音频 Range、自然曲终、迟到的心跳与切歌请求、交接恢复、电脑声卡及 DLNA 回切')
} finally { await host.actions.get('remote.stop')() }
