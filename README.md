# 澜音伴屏

在同一 Wi-Fi 下，用手机看同步歌词、管理队列，控制电脑上的澜音播放。

- 在电脑侧栏打开「澜音伴屏」，可启停服务、查看访问地址与权限状态。
- 手机端使用 Vue 3 和 Vant 4。页面打包成单文件 HTML 后嵌入插件，由插件的 HTTP 服务提供。

## 安装与使用

在澜音的社区插件中安装「澜音伴屏」，或从 [GitHub Releases](https://github.com/timeshiftsauce/ceru-lan-remote/releases) 下载签名的 `plugin.js`，在插件管理中从本地文件安装。插件使用 Host API v3，无需单独填写账号、Cookie 或 API Key。

打开侧栏「澜音伴屏」，允许局域网访问并启动服务。手机连上同一个 Wi-Fi 后，在浏览器打开 `http://电脑局域网IP:端口`。任何能访问该端口的设备都能控制播放，请在可信网络中使用。

插件会记住上次启动成功的端口，重启后可以继续用手机书签访问。如果端口被占用，服务会选一个空闲端口并记住它。也可以在侧栏点击「更换端口」，然后用面板显示的新地址重新连接。

澜音伴屏 0.1.39 在支持单曲喜欢查询的澜音上直接读取当前曲目的状态，多台设备同时查看时共用查询。旧版澜音缺少该接口时仍可通过「我的喜欢」歌单同步。

![桌面播放页与同步歌词](docs/screenshots/remote-main.webp)

| 手机播放页 | 播放队列 |
| --- | --- |
| ![手机播放页](docs/screenshots/remote-phone.webp) | ![手机播放队列](docs/screenshots/remote-queue.webp) |

## 用到的宿主能力

| 声明键 | 权限 | 用途 |
| --- | --- | --- |
| `player-read` | `player.read` | 读取播放状态与队列 |
| `player-control` | `player.control` | 播放/暂停、切歌、跳转、音量、播放模式、队列删歌 |
| `music-control` | `music.control` | 允许宿主识别队列里来自其他音源的曲目 |
| `lyrics-read` | `music.read` | 获取当前曲目的歌词 |
| `cover-read` | `network.request` | 读取当前封面，供手机和桌面伴屏取色 |
| `audio-read` | `network.request` | 分段读取浏览器播放的音频 |
| `audio-private` | `network.private` | 音源给出本机服务地址时，由插件读取音频 |
| `source-audio` | `services.consume` | 向已适配的音源领取当前曲目的临时本机地址 |
| `outputs` | `devices.control` | 列出电脑音频输出，扫描同网 DLNA 设备，切换输出和停止投屏 |
| `favorite-write` | `library.write` | 通过宿主的 `track.like` 操作收藏或取消收藏公开曲目 |
| `favorite-read` | `library.read` | 在打开网页、切歌或电脑收藏发生变化时读取当前歌曲的喜欢状态 |
| `remote-serve` | `network.serve` | 在电脑本机启动伴屏服务 |
| `remote-lan` | `network.serve.lan` | 允许同一局域网内的手机访问 |

点歌用 `ctx.player.play(ref, …)` 播放队列中原有的曲目。宿主拒绝点播或队列已经变化时，伴屏会显示错误并刷新队列。

## 界面

开启局域网访问后，可在客户端伴屏页扫码连接或复制地址。多网卡电脑可以选择与手机同网的地址。伴屏显示设置独立保存并实时应用到已连接的网页。翻译与音译默认关闭；打开音译后，每句优先显示逐字读音，缺少逐字数据时显示整句读音。

点开歌词后，伴屏会尝试让显示歌词的手机或电脑保持亮屏。手机用原来的局域网 HTTP 地址即可，无需额外配置。支持原生屏幕常亮接口时，伴屏向浏览器申请常亮。普通 HTTP 页面使用内置的 NoSleep.js 无声视频。收起歌词、打开队列或切到后台时释放，回到歌词页时重新申请。如果浏览器要求手势，回到页面后轻点一下。实际常亮效果取决于浏览器和系统省电策略。

支持 Media Session 的浏览器可把歌曲、歌手、封面和进度交给 Windows 系统媒体控件（SMTC）或手机锁屏。选择「此浏览器」时，系统按钮操作网页音频。选择「澜音电脑」时，相同的按钮遥控电脑，可以播放、暂停、切歌或跳到指定位置。电脑播放时，部分系统只为正在本机出声的应用显示媒体卡片；可见按钮和锁屏展示取决于系统与浏览器。

- 手机底栏和桌面右下角的投放图标打开设备面板。选择「此浏览器」后，网页优先直连音源，必要时使用插件的同源 Range 接口。澜音音量降为零，跟随浏览器播放。电脑的无感过渡提前进入下一首时，伴屏继续显示浏览器正在播放的封面、歌词、进度和队列高亮。浏览器播完才切歌，拖动进度或点歌词会保留原来的播放或暂停状态。浏览器连续 7 秒没有上报时，澜音暂停并恢复原音量。选回「澜音电脑」可交回播放。
- 对于 `ceru-media://`，已适配的音源可以通过伴屏代理接力播放。未适配的桌面媒体流和 `ceru-local://` 本地曲目仍由电脑播放。
- 在「播放设备」中展开「电脑音频输出」可切换系统默认设备、扬声器或耳机。支持新设备接口的桌面端可直接点「扫描设备」，选择音箱或电视后从当前进度投屏。点「停止投屏」可回到电脑播放。旧版桌面可通过「电脑设置」扫描或停止投屏。
- 手机竖屏时，点封面切换歌词。歌词页静置 5 秒后底栏淡出，首次轻点唤回控件，再点歌词可跳到该句。
- 手机横屏默认左侧显示封面、歌名、进度和播放键，右侧显示歌词。底部控件常驻，可直接点词跳转。队列、设备和播放模式沿用手机抽屉。转回竖屏时恢复之前的封面或歌词视图。
- 桌面左栏放封面和播放控制，右栏显示歌词或队列。交叉箭头切换随机，循环箭头在列表循环与单曲循环之间切换。手机底栏最右侧的模式图标可直接选列表循环、单曲循环和随机播放。
- 手机队列用底部抽屉展示，两端按可视范围绘制队列。点行即点歌，行尾 `⋯` 可立即播放或从队列移除。队列打开时，点封面可收起队列并回到之前的视图。
- 公开曲目可从伴屏收藏。宿主未向伴屏提供跨音源收藏状态查询，首次点击会设置为已收藏，再点可取消。本地和账号私有曲目隐藏收藏键。
- 手机通过 SSE 长连接接收播放和队列状态，指令走同源 HTTP POST。长连接不可用时回退到状态轮询，播放进度在两次更新之间按本地时钟插值。

## 音源插件如何适配浏览器接力

如果音源返回浏览器能播放的 HTTP(S) 音频地址，可以直接接力。如果普通解析结果是宿主专用的 `ceru-media://`，音源可以通过下面的插件间服务，把本次已授权的音频交给伴屏。手机始终只请求伴屏的 `/api/audio/<ticket>`。

1. **在音源清单声明服务。** 假设音源的 provider ID 是 `demo`，在 `manifest.provides.services` 中加入以下条目。服务名末尾使用实际的 provider ID。

   ```json
   { "id": "browser-audio.demo", "version": "1.0.0", "methods": ["open"] }
   ```

2. **保存本次解析对应的音频。** 在正常的 `tracks.resolve` 中校验账号和播放权限后，为这一次解析创建临时记录。普通解析结果照常交给澜音，并带上 `expiresAt`（Unix 毫秒时间戳）。用曲目 ID 和该时间戳识别这次解析，同一曲目并发解析时要能区分记录。音源在电脑回环地址提供浏览器能解码的音频，使用不透明的临时路径。账号退出或切换、插件停用、记录过期时，撤销对应地址。

3. **注册 `open`。** 伴屏用 `{ trackId, expiresAt }` 领取刚才的记录。成功时返回 `{ url }`，记录不存在或已失效时返回 `null`。下例的 `lookupAuthorizedAudio` 由音源实现，它查找对应记录并复核当前授权。

   ```js
   ctx.services.register('browser-audio.demo', {
     open(input, call) {
       if (call.callerPluginId !== 'local.lan-remote') throw Error('调用方未授权')
       if (typeof input?.trackId !== 'string' || !Number.isSafeInteger(input.expiresAt)) return null
       if (input.expiresAt <= Date.now()) return null
       const audio = lookupAuthorizedAudio(input.trackId, input.expiresAt)
       return audio ? { url: audio.url } : null
     }
   })
   ```

4. **接入伴屏清单。** 向伴屏仓库提交一个可选依赖条目，放在 `manifest.uses.plugins`。例如 `{ "pluginId": "example.source", "service": "browser-audio.demo", "version": "^1.0.0", "optional": true }`。其中 `pluginId` 是音源的 manifest ID。安装包含该声明的伴屏和新版音源，并在澜音中允许伴屏调用音源服务、访问本机网络和分段读取音频。

5. **验证播放与拖动。** `url` 使用 `http://127.0.0.1:<端口>/…` 或 IPv6 回环 `http://[::1]:<端口>/…`。音源处理单段 `Range` 请求，例如 `Range: bytes=1000-1999`。对长度为 8000 字节的测试音频，应返回 `206`、`Content-Range: bytes 1000-1999/8000`、正确的音频 MIME 和对应的 1000 字节；越界时返回 `416` 和 `Content-Range: bytes */8000`。在手机选「此浏览器」，从中段播放并拖动，确认网页的音频请求都发往伴屏。退出音源账号后再次请求原地址，应当无法读取音频。上游账号凭据始终由音源保管。

## 开发

```bash
npm ci
npm --prefix mobile ci        # 手机端前端
npm run build                 # 构建手机页面 → 嵌入插件 → 构建 dist/plugin.js
npm run validate              # 校验产物
npm run check:remote          # 离线验收：路由/状态/控制/错误分支/启停
npm run check:page            # 离线验收：jsdom 里真跑一遍手机页面
npm run check:output          # 浏览器播放、分段请求和交接恢复
```

只想看手机页面效果（不需要装到澜音里）：

```bash
npm run build
npm run preview:web   # 打印 http://127.0.0.1:端口/，用浏览器按手机尺寸打开
```

`mobile/` 是独立的前端工程。构建会将单文件页面用 gzip 压缩并嵌入插件，首次访问时解压并缓存。发布包还会压缩逻辑模块和桌面组件。

发行包使用 Ed25519 签名。下载本仓库的 `publisher.public.pem` 后，可使用 Ceru CLI 校验下载的插件。

```bash
npx --no-install ceru-plugin validate dist/plugin.js --trusted-key publisher.public.pem
```

## 桌面验收步骤

1. `npm run build` 后，在澜音「设置 → 插件管理 → 管理设置 → 插件开发者模式」添加 `dist/plugin.js`。
2. 打开侧栏「澜音伴屏」，按提示授予本机服务、局域网服务（启用时）、读取播放状态、控制播放及控制其他音源曲目的权限。
3. 点「启动服务」，页面显示本机地址与端口。
4. 手机与电脑连同一个 Wi-Fi，在手机浏览器打开 `http://电脑局域网IP:端口`（电脑 IP 可在系统 Wi-Fi 设置里查看，形如 `192.168.1.23`）。
5. 在澜音里放一首歌，确认手机页面能跟随：标题/封面/进度、播放暂停、上一首/下一首、拖动进度、音量、循环与随机、队列抽屉点歌。
6. 停止服务后手机页面应断开；禁用插件后端口也应释放。

## 已知限制

- 支持局域网地址的澜音宿主会在启动监听后列出本机 IPv4 访问地址。多网卡时请选择与手机同一网络的地址。旧宿主仍可手动输入电脑的局域网 IP 和端口，手机首次访问后侧栏会显示该地址。
- 依赖桌面与 CLI 3.0.x（`hostApi ^3.0.0`）；v2 宿主用不了本机服务与播放控制。

## 作者与许可

作者为时迁酱。[作者主页](https://shiqianjiang.cn) · [问题反馈](https://github.com/timeshiftsauce/ceru-lan-remote/issues)

源码按 AGPL-3.0-only 发布，依赖各自保留原许可。[完整许可](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
