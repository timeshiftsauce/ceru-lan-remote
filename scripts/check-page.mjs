// 偏前端验收：在 jsdom 里真跑一遍打包后的 Vant 页面，确认能挂载、能拉到状态、点击能发指令。
// 不校验视觉与手势，视觉仍需真机/浏览器打开确认。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM, VirtualConsole } from 'jsdom'
import { createMockHost, loadArtifact } from './mock-host.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const plugin = loadArtifact(await readFile(path.join(root, 'dist', 'plugin.js'), 'utf8'))
const host = createMockHost()
let listedOutputs = [{ kind: 'local', id: 'local:default', name: '系统默认扬声器', available: true }]
let selectedOutput
const room = { kind: 'dlna', id: 'dlna:room', name: '客厅音箱', available: true }
host.ctx.capabilities = { get: async () => ({ available: true, methods: ['list', 'select', 'refreshDlna', 'disconnectDlna'] }) }
host.ctx.devices = {
  list: async () => listedOutputs.map(item => ({ ...item, selected: selectedOutput === item.id })),
  select: async id => { selectedOutput = id },
  refreshDlna: async () => { listedOutputs = [listedOutputs[0], room]; return [room] },
  disconnectDlna: async id => {
    if (id !== selectedOutput) return false
    selectedOutput = 'local:default'
    return true
  },
}
await plugin.activate(host.ctx)

const started = await host.actions.get('remote.start')({ lan: false }, host.operation())
const base = started.url

const page = await (await fetch(base + '/')).text()
// 真实浏览器里 type="module" 会延后到 DOM 解析完执行；jsdom 不执行 module 脚本，
// 所以这里把同一段脚本改到 </body> 前以内联经典脚本执行，等价于模块的时机。
const moduleMatch = page.match(/<script\b[^>]*\btype="module"[^>]*>([\s\S]*?)<\/script>/)
assert.ok(moduleMatch, '页面包含打包后的入口脚本')
const html = page
  .replace(moduleMatch[0], '')
  .replace('</body>', () => '<script>' + moduleMatch[1] + '</script></body>')

const problems = []
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', (error) => {
  if (/Could not parse CSS stylesheet/.test(String(error && error.message))) return
  problems.push(String((error && error.message) || error))
})
virtualConsole.on('error', (...args) => problems.push(args.join(' ')))

const mediaActions = new Map()
const mediaSession = {
  setActionHandler(name, handler) { if (handler) mediaActions.set(name, handler); else mediaActions.delete(name) },
  setPositionState(value) { this.timeline = value },
}
const dom = new JSDOM(html, {
  url: base + '/',
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  virtualConsole,
  beforeParse(window) {
    Object.defineProperty(window.navigator, 'mediaSession', {value: mediaSession})
    window.MediaMetadata = class { constructor(fields) { Object.assign(this, fields) } }
    Object.defineProperty(window, 'innerWidth', { value: 390 })
    window.fetch = (input, init) => fetch(new URL(String(input), base + '/'), init)
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    window.IntersectionObserver = class {
      constructor(callback) {
        this.callback = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return []
      }
    }
    window.Element.prototype.scrollIntoView = function () {}
    window.HTMLElement.prototype.scrollTo = function () {}
  },
})

const doc = dom.window.document
const text = () => doc.body.textContent || ''

async function waitFor(label, check, timeout = 5000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeout) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new Error('等待超时：' + label)
}

async function click(element) {
  assert.ok(element, '目标元素存在')
  element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 200))
}

try {
  // 1. 伴屏播放页
  await waitFor('伴屏挂载', () => doc.querySelector('.artwork'))
  await waitFor('系统媒体面板接入电脑', () => mediaSession.metadata?.title === 'Fixture One')
  mediaActions.get('play')({})
  await waitFor('媒体键播放电脑', () => mediaSession.playbackState === 'playing')
  mediaActions.get('play')({})
  mediaActions.get('seekto')({seekTime: 33})
  await waitFor('媒体面板跳转', () => host.player.positionMs === 33000)
  assert.equal(host.player.status, 'playing')
  mediaActions.get('pause')({})
  await waitFor('媒体键暂停电脑', () => mediaSession.playbackState === 'paused')
  mediaActions.get('seekto')({seekTime: 12})
  await waitFor('暂停时跳转', () => host.player.positionMs === 12000)
  assert.equal(host.player.status, 'paused')
  assert.ok(doc.querySelector('.key.main'), '播放键')
  assert.ok(doc.querySelector('[aria-label="上一首"]'), '上一首键')
  assert.ok(doc.querySelector('[aria-label="下一首"]'), '下一首键')
  assert.ok(doc.querySelector('.volume'), '音量条')
  assert.equal(doc.querySelectorAll('.tabbar, .van-tabbar').length, 0, '不应有标签栏')

  // 2. 拉取到真实状态
  await waitFor('当前歌曲', () => text().includes('Fixture One'))
  assert.match(text(), /Fixture A/, '显示歌手')
  assert.equal(doc.querySelectorAll('.phone-view .metadata .text-frame.enabled').length, 2, '手机歌名和作者均参与溢出检测')
  await click(doc.querySelector('.time-switch'))
  assert.match(text(), /0:12/, '显示进度')
  assert.match(text(), /3:05/, '显示总时长')

  // 3. 点播放
  await click(doc.querySelector('.key.main'))
  assert.equal(host.player.status, 'playing', '点击后开始播放')
  await click(doc.querySelector('.key.main'))
  assert.equal(host.player.status, 'paused', '再次点击暂停')

  // 4. 切歌
  await click(doc.querySelector('[aria-label="下一首"]'))
  assert.equal(host.player.track.title, 'Fixture Two', '下一首生效')
  await click(doc.querySelector('[aria-label="上一首"]'))
  assert.equal(host.player.track.title, 'Fixture One', '上一首生效')

  // 5. 音量从设备按钮打开，模式从底栏独立选择。
  assert.equal(doc.querySelector('.more'), null)
  await click(doc.querySelector('.device-btn'))
  assert.ok(doc.querySelector('.settings-sheet.player-sheet'))
  const outputToggle = doc.querySelector('.local-outputs button[aria-expanded]')
  assert.equal(outputToggle.getAttribute('aria-expanded'), 'false')
  assert.equal(doc.querySelector('.playback-targets .van-button[aria-pressed="true"]').textContent.trim(), '澜音电脑')
  await click(doc.querySelector('.dlna-heading button'))
  await waitFor('主动扫描显示音箱', () => doc.querySelector('.cast-outputs button')?.textContent.includes('客厅音箱'))
  await click(doc.querySelector('.cast-outputs button'))
  assert.equal(selectedOutput, room.id)
  await click(doc.querySelector('.device-btn'))
  await waitFor('打开面板时识别当前投屏', () => doc.querySelector('.cast-outputs button[aria-pressed="true"]'))
  await click(doc.querySelector('.playback-targets button'))
  assert.equal(selectedOutput, 'local:default', '从 DLNA 直接切回电脑')
  await click(doc.querySelector('.device-btn'))
  await click(doc.querySelector('[aria-label="提高音量"]'))
  assert.ok(Math.abs(host.player.volume - 0.7) < 0.001, '音量 +10%')
  const localToggle = doc.querySelector('.local-outputs button[aria-expanded]')
  await click(localToggle)
  assert.equal(localToggle.getAttribute('aria-expanded'), 'true')
  const speaker = doc.querySelector('.local-outputs .van-collapse-item__content button')
  assert.equal(speaker.textContent.trim(), '系统默认扬声器')
  await click(speaker)
  assert.equal(selectedOutput, 'local:default')
  assert.equal(doc.querySelector('.settings-sheet h2').textContent, '播放设备', '退场时保留标题和内容')

  // 6. 三种模式直接切换，且高亮始终跟随宿主
  const activeModes = () =>
    [...doc.querySelectorAll('.mode[aria-pressed="true"]')].map((el) => el.textContent.trim())
  const modeButton = doc.querySelector('.phone-mode')
  assert.match(modeButton.getAttribute('aria-label'), /列表循环/)
  for (const [label, repeat, shuffle] of [
    ['单曲循环', 'one', false],
    ['随机播放', 'off', true],
    ['单曲循环', 'one', false],
    ['列表循环', 'all', false],
  ]) {
    await click(modeButton)
    await waitFor('选择模式', () => doc.querySelector('.mode'))
    assert.match(text(), /Fixture Album/, '模式面板显示专辑名')
    await click([...doc.querySelectorAll('.mode')].find((el) => el.textContent.trim() === label))
    assert.deepEqual([host.player.repeat, host.player.shuffle], [repeat, shuffle], label)
    assert.equal(modeButton.getAttribute('aria-expanded'), 'false', '选择模式后收起')
    assert.equal(doc.querySelectorAll('.settings-sheet .mode').length, 3, '模式按钮在退场时保留')
    assert.ok(modeButton.getAttribute('aria-label').endsWith(label))
  }
  host.player.repeat = 'one'
  await click(modeButton)
  await waitFor('电脑切换后更新模式', () => activeModes()[0] === '单曲循环')

  await click(doc.querySelector('.settings-sheet .van-popup__close-icon'))
  // 7. 打开队列抽屉并点歌
  await click(doc.querySelector('.queue-btn'))
  await waitFor('队列抽屉', () => doc.querySelectorAll('.track').length >= 4)
  const firstVisible = doc.querySelector('.queue-sheet .track')
  doc.querySelector('.queue-sheet').previousElementSibling.click()
  await Promise.resolve()
  assert.equal(doc.querySelector('.queue-btn').getAttribute('aria-expanded'), 'false')
  assert.equal(doc.querySelector('.queue-sheet .track'), firstVisible, '关闭后歌曲行保留到退场结束')
  await waitFor('退场完成后释放虚拟列表', () => !doc.querySelector('.queue-sheet .queue-content'))
  await click(doc.querySelector('.queue-btn'))
  await waitFor('重新展开队列', () => doc.querySelectorAll('.track').length >= 4)
  const rows = [...doc.querySelectorAll('.track')]
  assert.equal(rows.length, 4, '队列四首')
  assert.ok(rows[0].classList.contains('cur'), '标记正在播放')
  await click(rows[3])
  assert.equal(host.player.track.title, 'Fixture Four', '抽屉里点歌生效')

  dom.window.dispatchEvent(new dom.window.Event('pagehide'))
  assert.equal(mediaActions.size, 0)
  assert.equal(mediaSession.metadata, null)
  assert.deepEqual(problems, [], '运行期无脚本错误')
  console.log('OK 页面冒烟通过：澜音伴屏 / 状态 / 播放暂停 / 切歌 / 音量 / 播放模式 / 队列点歌')
} catch (error) {
  console.error('页面错误记录：', problems)
  throw error
} finally {
  dom.window.close()
  await host.actions.get('remote.stop')()
  for (const dispose of host.ctx.effects.disposers) await dispose()
}
