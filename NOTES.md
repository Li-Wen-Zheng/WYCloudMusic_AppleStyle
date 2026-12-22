# AppleNeteaseMusic 开发进度与待办记录

更新时间：2026-12-22

## 当前状态
- 项目根目录（全部文件已归拢）：`E:\WYCloudMusic_AppleStyle`
- **Tauri v2 主程序（推荐）** 使用 `E:\WYCloudMusic_AppleStyle\AppleNeteaseMusicTauri.exe`（6.22 MiB）与 `WebView2Loader.dll`（0.15 MiB）。Rust 后端和系统 WebView2 共用 [ui/](ui/) 中的界面，支持 3 种首页布局和 9 套歌词样式。
- **Python v1 备份程序（原样保留）**：`E:\WYCloudMusic_AppleStyle\AppleNeteaseMusic.exe`（`35.36 MB`，无边框 Edge WebView2 桌面壳）
- 登录态与配置（便携化、双向兼容）：`E:\WYCloudMusic_AppleStyle\data\`（`session.json` / `session.dpapi` / `client_config.json` / `webview2\`）
- 默认本地缓存目录（可在设置内自定义迁移）：`E:\WYCloudMusic_AppleStyle\cache\`（`audio\` / `images\` / `meta\`）
- 皮肤热更新文件：`E:\WYCloudMusic_AppleStyle\custom.css`（改完保存按 `Ctrl+R` 生效）
- 早期原型归档：`E:\WYCloudMusic_AppleStyle\archive\apple-netease-player\`

## 第二轮优化（2026-12-22）

| 本机对照项目 | 上一版 | 本轮 |
| --- | ---: | ---: |
| 160 首已缓存歌单，本地 HTTP 响应中位耗时 | 1.8722 ms | 1.1438 ms |
| 同上，第 95 百分位耗时 | 2.5543 ms | 1.6964 ms |
| 模拟 120 Hz 屏幕，逐字歌词与频谱开启，2 秒内的主循环次数 | 240 | 145 |
| 同样条件，整行模式且频谱关闭 | 240 | 22 |
| 首页预先渲染的隐藏每日推荐行和全部歌单卡片 | 32 | 0 |

桌面端测试每版预热 10 次，再测 100 次。两版均返回 42,603 字节，内容哈希一致。数据来自独立临时目录，不含网易云网络耗时。浏览器用模拟时钟和固定歌词行测试，逐字更新均为 60 次，频谱绘制均为 48 次。主循环次数不能直接换算为 CPU 降幅。实际拖动和换行仍逐帧更新。

歌单按请求数量取详情，仅补查缺失的歌曲，保留重复曲目和原有顺序。歌单响应和播放链接分别限制为 32 和 256 条内存记录。封面、音频和数据写入后累计字节数，超过上限或估算超过 60 秒后再核实磁盘用量。多次覆盖同一文件只会提前触发检查，清理仍依据实测用量。测试中完成首次统计后写入 160 张 1 KiB 封面，未再次触发全目录扫描。

复测命令如下。桌面测试需要先退出单实例播放器。上一版位于 `dist/before-round2/`，本轮另存于 `dist/round2/`。

```powershell
node tests/player.mjs dist/before-round2/ui --bench
node tests/player.mjs
.\tests\desktop.ps1 -PlayerRoot dist/before-round2
.\tests\desktop.ps1
```

## 第一轮切歌与缓存优化（2026-12-22）

音频地址一旦就绪即可播放。歌词与评论独立加载，切歌会取消上一曲的请求。启动恢复只等客户端配置，缓存空间统计在打开设置时读取。歌词页首次显示时才创建逐字节点，切换队列当前项只更新前后两行。

| 本机测试项目 | 优化前 | 优化后 |
| --- | ---: | ---: |
| Rust 内存命中后准备歌词响应，最后一次发布版基准 | 427.9 µs | 61.6 ns |
| 160 首队列切换当前项，浏览器脚本耗时 | 437.50 µs | 5.00 µs |
| 160 首列表同步高亮，浏览器脚本耗时 | 40.50 µs | 1.75 µs |
| 隐藏歌词页时提前创建的逐字节点 | 800 | 0 |

Rust 基准使用 80 行、800 个字、32,456 字节的合成歌词。它对比原有的深复制与序列化和新版共享响应字节，校验输出一致，取 7 组均值的中位数。三次运行分别约为 8520、9860、6943 倍。这个倍数只适用于内存命中后准备响应，不含磁盘、HTTP 传输、浏览器解析或音频解码。浏览器基准取 5 组均值的中位数，不含异步绘制。

在项目根目录用 PowerShell 复测。浏览器测试使用独立配置，模拟接口及音频输出。旧版对照命令需要本机此次保存的备份。

```powershell
node tests/player.mjs dist/before-performance/ui --bench
node tests/player.mjs
Push-Location src-tauri
cargo test --release --locked --offline -- --include-ignored --nocapture
Pop-Location
```

发布版另用独立数据目录启动，验证了内嵌脚本、离线首页、歌词、音频 Range、缓存统计及窗口接口权限。真实账号登录、在线播放和托盘热键未经本轮实测。优化前的 Tauri 程序和界面位于 `dist/before-performance/`，不含账号和播放记录。

## Tauri v2 历史实测对比（2026-12-22，同一台机器）
- **程序体积**：`35.36 MB`（PyInstaller+Python）→ **`6.34 MB`**（`AppleNeteaseMusicTauri.exe 6.19 MB` + `WebView2Loader.dll 0.15 MB`，降 **82.1%**）
- **冷启 HTTP 服务就绪时间**：**`287 ms`**
- **后台宿主进程**：WS **`73.9 MB`** / Private **`39.5 MB`** / 空闲 CPU **`0.00%`**
- **全进程树（宿主 + 7 个 WebView2 进程）**：空闲总 CPU **`0.05%`**，总 WS **`590.1 MB`**（PM `449.6 MB`，WS 含 Chromium 共享 DLL 重复计数；如预期 WebView2 渲染内存天花板变化有限）
- **界面还原度**：100% 原样复用 `ui/`（未修改任何前端文件），`PrintWindow` `1280×770` 实拍像素级一致
- **接口与安全核验**：`/api/account`（`聊天终结者234`、`VIP 110`、`429` 红心）、`/api/home`（20 日推 / 12 歌单）、`/api/user/playlists`、`/api/song/lyrics`（81 行）、`/api/song/url`（`cached: true, br: 320000`）、`/api/proxy/audio`（`Range: 0-1023` → **`206 Partial Content`**，`X-Cache: HIT`）、`/api/proxy/image`（`X-Cache: DISK`）、`/api/skin/custom.css`（`no-store`）、`/api/win/*` 无令牌返回 **`403 Forbidden`**
- **已清理**：按要求回退并移除了视觉效果不如原版的 `egui` 纯原生重写目录 `native/` 与 `AppleNeteaseMusicNative.exe`

## 实测性能对比（同一台机器实时采样）
- **总 CPU（单核占比，稳态空闲）**：`80.7%` → `5.7%` → `1.04%` → `22.4%`（上轮炫彩样式回归）→ `29.06%`（双层 `mix-blend-mode`）→ **`0.62%`**（`gpu-process` **`0.00%`**，较上轮 `22.4%` 降 **36.1×**，较最初 `80.7%` 累计降 **130×**！）
- **总内存（WS）**：`1,001.9 MB` → `760.4 MB` → **`569.3 MB`**（较上轮再降 **191.1 MB**，较最初累计降 **432.6 MB**）
- **本地磁盘缓存实测（`E:\WYCloudMusic_AppleStyle\cache`）**：
  - 首页 SWR 缓存：`3,247.5 ms` → **`21.00 ms`**（**155×** 加速，冷启秒开）
  - 歌词 30 天缓存：`2,377.2 ms` → **`2.62 ms`**（**907×** 加速）
  - 封面单飞去重 + RAM/磁盘缓存：`2,700.9 ms` → **`1.58 ms`**（**1,709×** 加速，`immutable`）
  - 音频流边播边缓（`11.6 MB` 320k）：再次 Range `206` 命中磁盘 **`26.01 ms`**（`X-Cache: HIT`），离线 `/api/song/url` 返回 `cached=True` **`15.14 ms`**
- **首页大图资源**：`1,584 KB` → **`221.8 KB`**（`-86%`）
- **安装包体积**：`36.6 MB` → **`35.36 MB`**

## 本轮已完成（2026-12-22）
1. **项目全量归拢至 `E:\WYCloudMusic_AppleStyle`**：包含主程序 `AppleNeteaseMusic.exe`、`custom.css`、源码、`ui/`、便携 `data/`（已迁移登录态与 Local Storage 设置）、默认 `cache/` 与 `archive/apple-netease-player/`；移除 `C:\Users\b1986\.gemini\antigravity\scratch` 下重复旧目录。
2. **修复右下角横线色差（阴影裁切）**：定位出截图 `y=736→737`（距底部 `24px`）处 `+6` 亮度阶跃系 `.right-panel { overflow: hidden }` 硬裁切了 `.qlp-fab` / `.sync-back-btn` 底部 `box-shadow`；将两个浮动控件移至 `#immersiveOverlay` 下并由 `.in-lyrics` 控制显隐，底边完全平滑无断层。
3. **移除左上角红底图标**：删除 `.brand-logo`，仅保留简洁苹果风 `网易云音乐` 标题。
4. **桌面客户端化与三级本地缓存（`cache_manager.py` + `desktop_app.py` + `server.py`）**：
   - 新增单实例 Win32 互斥锁、原生 Windows 系统托盘（`NotifyIcon`：显示窗口 / 播放暂停 / 上一首 / 下一首 / 打开缓存目录 / 退出）、关闭最小化到托盘、窗口尺寸/位置记忆与启动恢复上次播放进度。
   - 新增三级本地磁盘缓存：音频边播边缓 + 离线 Range `206` 秒播（封面右下角绿点 `已缓存` 标识）、封面单飞去重 + 永久磁盘缓存、歌词 30 天 + 首页/歌单 SWR 磁盘缓存、切歌 4 秒后静默预加载下一首。
   - 设置抽屉升级为 **`歌词 / 外观 / 客户端`** 三栏分类（全部动态跟随当前 9 套歌词样式）：新增 `本地缓存空间` 仪表盘（音频/封面/数据三列卡片）、原生目录选择器（`选择目录…` 并支持自动迁移）、缓存上限（`512M/1G/2G/5G/不限`）、分项清理与开关、性能档位（`极速省电 / 均衡流畅 / 炫彩动效`）、关闭行为与快捷键速查表。
   - 修复 Windows 下 `SO_REUSEADDR` 双绑端口 `18765` 导致旧进程抢占请求的隐患（改为 `os.name != "nt"`）。
5. **第一性原理极限性能优化**：
   - 删除 `#bgCanvas` 15fps 四球 `createRadialGradient` 绘制与 GPU 纹理上传，改为单层纯 CSS 多径向渐变（去 `mix-blend-mode: screen`、去 `-12%` 过扫、默认 `balanced` 静态 `0Hz`、仅 `cinema` 播放聚焦时轻柔漂移），一举把 `gpu-process` 从 `17.19%` 压至 **`0.00%`**！
   - 歌词流光 `lyricGradFlow`（60Hz `background-position` + `drop-shadow` 重光栅化）收口为仅 `cinema` 档开启，`balanced` 档保留完整炫彩多色渐变与静态外发光缓存。
   - 主循环彻底分层休眠：非歌词页播放改 `4Hz` + GPU CSS `transition` 平滑进度条（免 `rAF`），暂停/最小化/托盘隐藏 `0.00 Hz` 彻底休眠；歌词轮盘改为 `O(visible)` 滑窗 + 整数键；逐词高亮节流 `33ms`、进度条 `100ms`、频谱 `40ms/120ms`。
   - 封面请求统一走单次磁盘缓存代理（消除双份/三份重复下载）；导入本地音频替换队列时自动 `revokeObjectURL` 防止内存泄漏。

## 已完成
1. **左侧栏 +「现在就听」主页**：左侧导航栏（`发现音乐 / 每日推荐 / 私人漫游 / 我的收藏 / 歌单`）+ 两张实拍大卡（`hero_radar.jpg` + `hero_city.jpg`）+ 5 列「精选歌单」+ 底部浮层胶囊播放条。
2. **右上角 Windows 11 风格窗口按键 + 原生 Win32 零延迟拖拽**：移除 `pywebview-drag-region` 逐帧 JS IPC 拖拽，改为 `desktop_app.py` 在 UI 线程触发 `ReleaseCapture()` + `SendMessageW(WM_NCLBUTTONDOWN, HTCAPTION)`（支持原生高刷拖动、Aero Snap、双击最大化与真实 `WindowState` 同步）。
3. **整体质感 1:1 保留与极致渲染优化**：
   - 背景 `#bgCanvas` 由 `320×200 + CSS filter: blur` 改为 `128×80` 双线性放大 + JS 色彩矩阵（暗/浅/毛玻璃三主题零滤镜开销）；`.bg-noise` 改为 120px SVG 有机胶片噪点（消除点阵感）
   - 沉浸页展开时淡出并隐藏底层 `.sidebar`/`.main-area`（`.imm-is-open`/`.imm-settled`），彻底砍掉全屏冗余 `backdrop-filter: blur(42px)` 与侧边栏/评论卡片/歌词时间角标/关闭态抽屉的重复模糊 pass
   - 移除 800+ `.lyric-word` 与离屏 `.lyric-line` 的常驻 `will-change`，仅提升可见歌词行与当前唱词；已唱词与整行模式发光改用 `text-shadow`（仅正在扫光的单词保留 `drop-shadow`）
   - 主循环自适应休眠（播放/滚动满帧，待机低频 `10/20fps`，静态/最小化 `0Hz`）；进度条/音量条全改圆角裁切轨道 + `translate3d` 纯位移（零 `scaleX` 缩放模糊）+ `--knob-x`；歌词查行改 `O(1)` 快路径 + 二分查找；拆分为轮盘位姿与当前句逐词两个脏检查快路径；频谱合并为单次 `beginPath()+fill()` 且复用 `Float32Array`；列表全改事件委托 + `content-visibility: auto`
   - 后端：`HTTP/1.1` keep-alive + `HTTPAdapter` 连接池 + 静态资源 ETag `304` + 封面代理 LRU 缓存（64 张/20MB）+ 音频代理 `finally: resp.close()` + 解除 `weapi/eapi` 全局阻塞锁实现真正并发请求 + `get_home` 双接口并发 + TTL/LRU 缓存
4. **近期修复归档**：
   - 彻底修复关闭沉浸页后隐形 `.lyric-line` 穿透点击导致点暂停误触发跳转的 BUG（三重锁）
   - 修复黑胶中心封面方形切角、长英文句右侧裁切、拖动进度条叠灰框与换行重叠
   - 修复示例曲 `城市晚风` 歌词元组格式化与封面氛围色联动、设置抽屉展开 0.36s 过渡后重测歌词行高
   - 修复 6 项边界 BUG（切无版权歌残留旧音频、`audio.error`、切歌残留滚轮/评论状态、`pointercancel`、重复导入本地文件、分层 `Escape`）
   - 修复短进度条/音量条模糊（改为圆角裁切轨道 + `translate3d` 纯位移、去模糊阴影）
   - 修复逐词唱词上浮后回落（改为单调 ease-out 上浮至 `-2.6px` 并保持，推进到上一行不掉落，仅回退或关闭“上浮”时复位）
   - 修复黑胶 ↔ 方形封面切换抖动（恒定 `1px` 边框、拆分直立方形层与独立旋转黑胶唱片层、冻结淡出角度不归零，消除 `clip-path` 与 `width/height` 回流）
   - 沉浸歌词页右下角新增可折叠「歌词样式」快捷面板（预设速切、圆弧/平面、靠左/居中、字号/字距/行距、发光/逐词/上浮/译文/虚化/轨道开关、发光色与强度，与主设置抽屉双向同步）
5. **最新视觉质感、交互逻辑与二次性能深度优化（2026-12-21）**：
   - **Liquid Glass 账号弹窗重做**：头像发光环、`黑胶 VIP` 徽章、歌单/红心实时统计卡片、渐变主按钮与悬停危险退出按钮、弹簧缩放进退场、二维码加载动画、`Esc`/空白处关闭及同步防连点状态（关闭态零全屏模糊）
   - **底栏浮层胶囊播放条重塑**：`max-width: 960px` 居中三栏对称布局、封面悬停展开提示、悬停拖拽圆点、静音/取消静音图标切换、循环/随机激活红点、列表底部渐变遮罩上移避免文字切在胶囊边缘后方（模糊半径 `22px → 16px`）
   - **沉浸顶栏分段条像素级居中**：改为对称三栏网格（`0.0px` 居中偏移，修正 `.immersive-header` `padding-left: 22px` 导致的 `+11px` 右偏），滑块改为 `calc((100% - 6px) / 3)` 对齐误差 `< 0.03px`，切换改为 Apple 弹簧曲线 `cubic-bezier(0.32, 0.72, 0, 1)`，队列当前曲目新增迷你频谱柱 `.qi-eq`
   - **交互与歌词体验升级**：修复歌词页必须避开歌词行才能拖拽滚动的 BUG（现支持任意位置按住拖滑 `6px` 阈值区分点击跳转）；整行点击改单个事件委托；播放曲目时同步所有列表 `.is-current` 与红心状态，再点当前歌曲切换暂停/播放，歌单封面播放角标直接开播；制作人员/编曲/混音行自动降级为精致小号 `is-credit` 排版；新增 `L` / `M` / `←→` / `↑↓` / `Ctrl+←→` / `Ctrl+F` 快捷键与系统级 `MediaSession` 媒体键支持
   - **二次性能深挖**：`#bgCanvas` 缩至 `96×60` + 配色收敛缓存 + 局部包围盒绘制 + 失焦降频 `4fps`；`.artwork-glow` 改零模糊纯径向渐变；移除 `.hero-play-circle` / `.artwork-badge` / `.play-btn` / `.sync-back-btn` / `.seek-toast` 多余 `backdrop-filter`（抽屉/快捷面板模糊降至 `18px`）；歌词轮盘增加每行样式缓存与 `0.5px` 模糊量化 + `DocumentFragment` 批量插入 + `ResizeObserver`（且无论沉浸页是否打开都实时标记重测）；`applySettings` 拆分为 `visual / layout / all` 三级快路径；音频频谱引入 `256` 阶幂函数 LUT 与预计算包络表；`128×128` 离屏缩略图加速 `25×`；后端新增 `get_song_url` 10 分钟 LRU 缓存与过期自动 `nocache=1` 重试、`TCP_NODELAY` 与冷启动并行拉取
6. **歌词样式全浮层联动 + 5 套新炫彩歌词样式（2026-12-21）**：
   - **全界面样式动态跟随**：新增 `STYLE_THEMES` + `--ui-*` 动态令牌与 `updateLyricGlowVars()`，使歌词快捷面板（`.quick-lyric-panel`）、`歌词样式` 按钮（`.qlp-fab`）、完整设置抽屉（`.settings-drawer`）、账号/扫码弹窗（`#accountModal`）、回到当前歌词 pill、Toast、滑块渐变轨道、Apple 开关、进度/音量条、频谱柱、圆弧光点及队列 `.qi-eq` 全部随当前歌词样式、发光色模式（`样式 / 白光 / 封面 / 红光`）、发光强度、深/浅/毛玻璃主题以及专辑封面底色实时联动；并持久化 `lyricStyle`
   - **扩展至 9 套歌词样式（3×3 网格 + 预览色点）**：保留 `苹果经典 / 霓虹微光 / 极简护眼 / 大字KTV`，新增 5 套炫彩播放样式——`极光流影`（青-翠-紫流动极光）、`黑金流金`（香槟金流光）、`落日余晖`（琥珀-珊瑚-玫红）、`赛博霓虹`（微斜体 + 青品色差分离 MV 感）、`幻彩棱镜`（彩虹全息流光），均适配深/浅/毛玻璃三主题高对比配色，且仅作用于当前活跃行并在暂停时冻结动画、制作人员行 `is-credit` 自动屏蔽特效
   - **实测细节修复与 GPU 收口**：修复渐变样式下滑块轨道嵌套 `linear-gradient` 不可见的问题（改 `background-image` + `background-size` 分层渲染）；修复浅色主题 + 极光样式下「歌词样式」打开态按钮文字对比度（同步 `--ui-chip-active-fg`）；窄窗口（`<=1080px`）展开设置抽屉时改为浮层避免挤压歌词成竖排，并微调抽屉宽度至 `316px` 与预设按钮间距；移除浮层顶边流光条在 `backdrop-filter` 上的 60Hz 常驻重绘并将抽屉/快捷面板模糊收口至 `18px`（登录弹窗 `20px`）
   - **核验记录**：`node --check` 与 Clean PyInstaller 打包通过（`35.29 MB`，`dist/custom.css` 已原样保留）；浏览器核验 `0` 控制台错误、`0` HTTP `>=400`；实测启动后前台窗口 `APP_CPU_PCT` 从 `48.4%` 回落至 `22.4%`（`WS 760.4 MB`）

## 后续可选微调
- [ ] 在实机窗口里继续体验并微调你偏好的歌词倾角、发光强度或弹簧手感
- [ ] 对比有 **YRC 逐字歌词** 与普通 **LRC 同步** 歌曲的扫光节奏差异，必要时优化 LRC 插值
- [ ] 如需自定义配色或圆角，可直接点设置里的「编辑 `custom.css` 皮肤文件」，保存后按 `Ctrl+R` 热更新
