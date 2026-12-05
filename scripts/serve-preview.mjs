// 仅开发用：把插件跑在模拟宿主上并常驻，方便用浏览器/无头浏览器看页面效果。
import { readFile } from 'node:fs/promises'
import { createMockHost, loadArtifact } from './mock-host.mjs'

const plugin = loadArtifact(await readFile(new URL('../dist/plugin.js', import.meta.url), 'utf8'))
const host = createMockHost()
await plugin.activate(host.ctx)

const started = await host.actions.get('remote.start')({ lan: false }, host.operation())
console.log('预览地址：', started.url + '/')
console.log('Ctrl+C 结束')
process.on('SIGINT', async () => {
  await host.actions.get('remote.stop')()
  process.exit(0)
})
