# AppleNeteaseMusic

Apple Music 风格的网易云音乐桌面播放器，当前主版本为 **Tauri v2**（Rust 后端 + 系统 WebView2），同时保留 Python v1 作为兼容备份。

## 主要特性

- **双端架构**
  - **Tauri v2 主程序（推荐）**：`AppleNeteaseMusicTauri.exe`（约 6.2 MiB）+ `WebView2Loader.dll`（约 0.15 MiB），冷启动快、体积较 Python 版降低约 82%。
  - **Python v1 备份程序**：`AppleNeteaseMusic.exe`（无边框 Edge WebView2 桌面壳，原样保留）。
- **Apple Music 质感界面**
  - 3 种首页布局、9 套歌词样式（含极光流影、黑金流金、落日余晖、赛博霓虹、幻彩棱镜等），支持深色 / 浅色 / 毛玻璃三主题联动。
  - 沉浸歌词页支持 YRC 逐字歌词与 LRC 同步、圆弧 / 平面排版、快捷样式面板、频谱柱与 Liquid Glass 浮层弹窗。
- **桌面客户端能力**
  - 单实例运行、系统托盘（播放/暂停、上下首、打开缓存目录、退出）、关闭最小化到托盘、窗口尺寸位置记忆与进度恢复。
  - 便携数据目录 `data/`（登录态、配置、WebView2 缓存），支持 `custom.css` 热更新（保存后按 `Ctrl+R` 生效）。
- **本地三级缓存**
  - 音频边播边缓与离线 Range `206` 秒播。
  - 封面单飞去重 + 内存/磁盘缓存。
  - 歌词 30 天缓存、首页与歌单 SWR 缓存，支持在设置中查看空间占用、自定义目录、迁移与分项清理。

## 近期优化（2026-12-22）

- **第二轮优化**：
  - 歌单按请求数量取详情并仅补查缺失曲目；歌单响应与播放链接分别限制内存缓存上限（32 / 256 条）。
  - 磁盘缓存写入后累计字节数，超过上限或间隔后核实磁盘用量，避免高频全目录扫描。
  - 160 首已缓存歌单本地 HTTP 响应中位耗时：`1.87 ms → 1.14 ms`（P95：`2.55 ms → 1.70 ms`）。
  - 模拟 120 Hz 屏幕 2 秒主循环次数：逐字+频谱 `240 → 145`，整行且关闭频谱 `240 → 22`。
- **第一轮切歌与缓存优化**：
  - 音频地址就绪即可播放，歌词与评论独立加载，切歌自动取消上一曲请求。
  - 歌词页首次显示才创建逐字节点；队列切换当前项仅更新前后两行。
  - Rust 内存命中准备歌词响应：`427.9 µs → 61.6 ns`；160 首队列切换脚本耗时：`437.50 µs → 5.00 µs`。

## 目录说明

```text
E:\WYCloudMusic_AppleStyle
├── AppleNeteaseMusicTauri.exe   # Tauri v2 主程序（推荐）
├── WebView2Loader.dll           # Tauri v2 运行依赖
├── AppleNeteaseMusic.exe        # Python v1 备份程序
├── custom.css                   # 皮肤热更新文件（Ctrl+R 生效）
├── data/                        # 登录态、配置与 WebView2 数据（不纳入版本库）
├── cache/                       # 本地音频、封面与元数据缓存（不纳入版本库）
├── ui/                          # 前端界面（HTML / CSS / JS）
├── src-tauri/                   # Tauri v2 Rust 后端源码
├── tests/                       # 自动化基准与桌面端回归测试
├── NOTES.md                     # 详细开发进度与实测数据记录
└── archive/                     # 早期原型归档
```

## 测试与验证

在项目根目录使用 PowerShell 执行：

```powershell
# 浏览器端逻辑与性能测试
node tests/player.mjs

# 桌面端接口与缓存测试（需先退出正在运行的单实例播放器）
.\tests\desktop.ps1

# Rust 后端发布版测试
Push-Location src-tauri
cargo test --release --locked --offline -- --include-ignored --nocapture
Pop-Location
```

更多历史记录与实测细节见 [NOTES.md](NOTES.md)。
