// 把 mobile/ 构建出的单文件 HTML 嵌进插件源码，供 Logic 的 HTTP 服务直接返回。
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const root = path.dirname(fileURLToPath(import.meta.url))
const source = path.join(root, '..', 'mobile', 'dist', 'index.html')
const target = path.join(root, '..', 'src', 'mobile-page.js')

const html = await readFile(source, 'utf8')
if (!html.includes('id="app"')) throw new Error('mobile/dist/index.html 不是预期的单文件页面')

const banner =
  '// 由 scripts/embed-mobile.mjs 生成，请勿手改。源文件：mobile/src/**\n'
const gzip = gzipSync(html, { level: 9 })
const content = banner + 'export const PAGE_GZIP_BASE64 = ' + JSON.stringify(gzip.toString('base64')) + '\n'

await writeFile(target, content, 'utf8')
console.log('Embedded mobile page:', Buffer.byteLength(html), 'bytes →', gzip.length, 'gzip bytes')
