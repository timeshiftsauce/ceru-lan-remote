import { readFile, writeFile } from 'node:fs/promises'
import { transform } from 'esbuild'
import { readArtifact, encodeArtifact } from '@shiqianjiang/ceru-plugin-issuer'

const output = new URL('../dist/plugin.js', import.meta.url)
const artifact = readArtifact(await readFile(output))
if (artifact.signatureStatus !== 'unsigned') throw Error('请在签名前压缩插件')
let body = artifact.body
for (const source of Object.values(artifact.modules)) {
  // Keep the CLI's module boundaries and self-contained markers intact.
  const prefix = 'const entry='
  const result = await transform(prefix + source, {
    minify: true, charset: 'utf8', target: 'es2022', legalComments: 'inline',
  })
  const code = result.code.trimEnd()
  if (!code.startsWith(prefix) || !code.endsWith(';') || !body.includes(source))
    throw Error('无法识别插件模块边界')
  body = body.replace(source, () => code.slice(prefix.length, -1))
}
const bytes = encodeArtifact(artifact.header, body)
readArtifact(bytes)
await writeFile(output, bytes)
console.log('Compacted dist/plugin.js:', bytes.length, 'bytes')
