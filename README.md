# AppLauncher

基于 **Tauri 2.x** 的通用静态应用加载框架。它把一个「静态页面 + JavaScript」的 Web 应用打包成真正的桌面应用：用户双击即可运行和查看，**不需要自己启动 HTTP server**。

框架本身只保留最小化的桌面外壳，应用内容来自 `webDir`（默认 `webapp/`）目录。

## 特性

- **精简、跨平台**：Tauri 2.x，使用各平台内置 WebView（WebView2 / WKWebView / WebKitGTK），没有内置 Chromium。
- **零运行时服务器**：静态资源在编译时嵌入可执行文件，通过 Tauri 的自定义协议加载。
- **多语言 Shell**：简体中文、English、ไทย。默认跟随系统语言，无法识别时回退英文。
- **构建期配置**：应用名称、标识符、版本号、图标、默认入口页面、窗口尺寸等均可在 `app.config.json` 中设定。
- **桌面应用体验**：本地化右键菜单、常用快捷键、外部链接交给系统浏览器打开、错误提示面板、窗口大小/位置记忆。
- **可选外部数据包**：`webapp.pack` 可在不重新编译应用的情况下替换 Web 内容。
- **不干扰你的应用**：加载器运行在 Shadow DOM 中，样式与应用完全隔离。

## 工作原理

```
webapp/                  你的静态应用
   │
   ▼  scripts/configure.mjs（构建前）
dist/                    复制 + 注入加载器 + 生成运行时配置
   │
   ▼  tauri build / tauri dev
可执行文件               静态资源嵌入二进制，经自定义协议加载
   │
   ▼
Tauri 窗口               打开 entry 页面，无需任何本地端口
```

1. `npm run configure` 会把 `webDir` 复制到 `dist/`，向每个 HTML 页面注入 `/_applauncher/loader.js`，写入运行时配置，生成 `src-tauri/tauri.generated.conf.json`，并在图标源文件变化时重新生成图标。
2. `tauri dev` / `tauri build` 通过 `--config` 合并上述生成配置。开发模式下 Tauri CLI 会自动为 `dist/` 启动内置静态服务器（端口默认 1430，无需你手动启动），打包后静态资源则嵌入二进制，通过自定义协议加载。
3. 主窗口打开 `entry` 指定的页面。加载器在页面中提供右键菜单、快捷键、错误面板和外部链接处理。
4. 外部链接通过 Rust 命令 `open_external` 交给系统默认浏览器，仅允许 `http`、`https`、`mailto` 协议。

## 环境要求

- Node.js >= 18
- Rust stable 工具链（<https://rustup.rs>）
- 对应平台的 Tauri 2 系统依赖，见 <https://v2.tauri.app/start/prerequisites/>

Debian / Ubuntu 示例：

```bash
sudo apt update
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

## 快速开始

```bash
npm install

# 1. 把你的静态应用放进 webapp/（入口默认 index.html）
# 2. 按需修改 app.config.json
npm run dev      # 开发运行
npm run build    # 打包
```

### 定制示例

`app.config.json` 是唯一的构建配置源。例如：

```json
{
  "name": "Acme Docs",
  "identifier": "com.acme.docs",
  "version": "1.2.0",
  "icon": "assets/icon.png",
  "webDir": "/home/me/projects/acme-docs/dist",
  "entry": "guide/index.html",
  "language": "auto",
  "window": { "width": 1280, "height": 860 }
}
```

- `webDir` 可以指向项目外：支持绝对路径、`../` 相对路径和 `~/`。
- 该目录只在构建时使用：`configure` 会把它复制到项目的 `dist/`，最终仍然嵌入二进制，运行时不依赖原目录。
- `entry` 是相对 `webDir` 的路径，可以是子目录中的页面；默认 `index.html`，必须真实存在。
- `name` 决定窗口标题和安装包名称；`version`、`identifier` 会覆盖 Tauri 的默认配置。
- `icon` 同样支持外部路径；源文件变化后 `configure` 会自动重新生成全部尺寸的图标。

编译命令：

```bash
npm run dev                       # 开发模式运行
npm run build                     # 生成当前平台的全部安装包
npm run build -- --bundles deb     # 只生成 deb
```

`npm run dev` / `npm run build` 会自动先执行 `npm run configure`；如果直接调用 `tauri dev` / `tauri build`，请先手动运行一次 `npm run configure`。

打包产物位于 `src-tauri/target/release/bundle/`：

| 平台 | 默认产物 |
| --- | --- |
| Windows | NSIS `.exe`、MSI `.msi` |
| macOS | `.app`、`.dmg` |
| Linux | `.deb`、`.rpm`、`.AppImage` |

> 各平台产物不同，下面单独说明交叉编译。

## 交叉编译

Tauri 依赖目标平台的系统库和 WebView，因此交叉编译能力有限：

- **macOS**：必须在 macOS 上构建。Apple SDK、签名和公证都依赖 macOS 工具链，Linux 上无法生成可用的 macOS 应用。
- **Windows**：官方文档说明可以在 Linux/macOS 上借助 [`cargo-xwin`](https://github.com/rust-cross/cargo-xwin) 交叉编译并用 NSIS 生成安装包，但属于实验性支持、限制较多；MSI 安装包只能在 Windows 上生成。
- **Linux**：x86_64 → aarch64 等跨架构构建需要对应的交叉工具链和目标系统的 WebKitGTK/GTK 库，配置成本较高。

因此实际发布建议在各自平台上构建，或使用 CI 矩阵（例如 GitHub Actions 上的 `tauri-apps/tauri-action`）。本项目自身的代码没有平台专属逻辑（只有 Linux 图形兼容回退使用条件编译），限制主要来自 Tauri / WebView 工具链。

## 在 Linux 上重建 macOS DMG

Tauri 自带的 `--bundles dmg` 只能在 macOS 上运行（依赖 `hdiutil`）。如果你已经有 macOS 上构建好的 `.app`（例如从 GitHub Actions 产物下载），可以在 Linux 上重新生成 DMG。

一次性准备：

```bash
sudo apt install hfsprogs cmake g++ zlib1g-dev
git clone https://github.com/mozilla/libdmg-hfsplus
cd libdmg-hfsplus
cmake . && make && sudo make install
```

使用：

```bash
# 输出到 AppLauncher.dmg（与 .app 同目录）
npm run dmg:linux -- /path/to/AppLauncher.app

# 指定输出路径和卷名
npm run dmg:linux -- /path/to/AppLauncher.app -o dist/AppLauncher.dmg -n "AppLauncher"
```

脚本会创建 HFS+ 镜像，写入 `.app` 和 `Applications` 快捷方式，再用 `libdmg-hfsplus` 压缩成 UDIF DMG，并保留可执行权限。工具也可通过 `MKFS_HFSPLUS`、`HFSPLUS`、`DMG_TOOL` 环境变量指向本地构建。

注意：

- 这一步只能重建 DMG 容器，**不能编译 macOS 二进制**（必须在 macOS 上构建）。
- 生成的 DMG 未签名/未公证；正式分发请在 macOS 上完成签名和公证。
- 如果只需要一个便携版，也可以直接把 `.app` 压缩成 zip。

## 配置：`app.config.json`

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `name` | `AppLauncher` | 应用名、窗口标题、安装包名称 |
| `identifier` | `com.example.applauncher` | 反向域名标识，正式发布前务必改成自己的唯一标识 |
| `version` | `0.1.0` | 应用版本号（语义化版本） |
| `icon` | `assets/icon.png` | 图标源文件（正方形 PNG/SVG），支持绝对路径/`~/`，设为 `null` 可跳过生成 |
| `entry` | `index.html` | 默认加载的入口页面，相对 `webDir` |
| `webDir` | `webapp` | 静态应用所在目录，支持相对、绝对和 `~/` 路径（构建时复制，最终仍嵌入） |
| `language` | `auto` | Shell 语言：`auto` / `zh` / `en` / `th` |
| `contextMenu` | `true` | 是否启用加载器的右键菜单（应用自带右键菜单时设为 `false`） |
| `errorOverlay` | `true` | 是否在未捕获错误时显示本地化错误面板 |
| `window.width` / `height` | `1200` / `800` | 初始窗口尺寸 |
| `window.minWidth` / `minHeight` | `480` / `320` | 最小窗口尺寸 |
| `window.resizable` | `true` | 是否允许调整大小 |
| `window.fullscreen` | `false` | 是否全屏启动 |
| `window.maximized` | `false` | 是否最大化启动 |
| `window.center` | `true` | 是否居中启动 |

修改配置后重新运行 `npm run dev` / `npm run build` 即可，`predev` / `prebuild` 会自动执行 `configure`。

> `name`、`version`、`identifier`、`entry` 等值会写入 `src-tauri/tauri.generated.conf.json`，并覆盖 `src-tauri/tauri.conf.json` 中的默认值。请以 `app.config.json` 为准。

## 多工程配置：`projects.json`

多个项目复用同一个通用 launcher 时，用 `projects.json` 集中描述每个项目；打包时由它生成各自的 `app.config.json`，无需改 CI 工作流。

| 字段 | 说明 |
| --- | --- |
| `name` | 应用名、窗口标题、安装包和 `.app` 名称 |
| `identifier` | 反向域名标识；运行时由 pack 覆盖，用于隔离 WebView 数据目录和窗口状态 |
| `path` | 静态网页目录（`webDir`） |
| `entry` | 默认加载的入口页，相对 `path`（如 `Tower_Inspection_Report_Bilingual.html`） |
| `icon` | 图标源文件（项目内相对路径），同时用于 `.icns` / `.ico` 和运行时窗口图标 |
| `version` | 应用版本号 |
| `language` | Shell 语言：`auto` / `zh` / `en` / `th` |
| `upload_path` | Google Drive 中的目标目录 |

图标资源约定放在 `assets/projects/<slug>.png`，并用 `tauri icon` 生成 `assets/projects/<slug>/icon.icns` 与 `icon.ico`。

## 多语言

加载器 UI 的语言按以下顺序确定：

1. `app.config.json` 中的 `language`（不是 `auto` 时强制使用）；
2. 系统语言：`navigator.languages` / `navigator.language`，`zh*` → 中文，`th*` → 泰文，`en*` → 英文；
3. 以上都无法识别时回退到英文。

测试某种语言时，把 `language` 设为 `zh`、`en` 或 `th` 后重新运行即可。

Shell 文案位于 `shell/loader.js` 的 `STRINGS` 对象中。要新增语言：添加一份词典，并在 `normalizeLanguage()` 中加一条语言标签映射。

> 注意：多语言只针对加载器自身的 UI（右键菜单、错误面板）。`webapp/` 里应用内容的语言由你的应用自己负责。

## 外部数据包（可选）

默认情况下 Web 资源内嵌在二进制里。也可以把它们打包成独立的 `webapp.pack`，在不重新编译应用的情况下替换页面内容：

```bash
npm run pack     # 生成 dist/，再打包为项目根目录的 webapp.pack
```

运行时按以下顺序查找数据包：

1. 环境变量 `APPLAUNCHER_DATA`（文件或目录）；
2. 可执行文件同目录的 `webapp.pack`（Linux 下优先 `$APPIMAGE` 所在目录）；
3. Tauri 资源目录；
4. 调试构建下的当前工作目录。

找到并校验成功后，窗口会导航到 `app://localhost/<entry>`，由自定义 Tauri 协议直接提供资源；找不到时保持原来的内嵌页面。pack 中的 `identifier` 会在 Tauri 初始化前覆盖应用标识，从而隔离各工程的 WebView 数据、缓存和窗口状态；`name`、`icon` 分别用于窗口标题和图标。

```bash
APPLAUNCHER_DATA=./webapp.pack ./src-tauri/target/release/applauncher
```

数据包格式：

```
[条目数据][索引 JSON][索引长度 u64 LE][16 字节 magic]
```

- 文本类资源（html/js/css/json/geojson/gltf/wasm/svg 等）使用 zstd 压缩（旧 Node 回退 deflate）；
- 已压缩媒体（jpeg/png/mp4/webm/pdf/tiff/glb/woff2 等）原样存储，支持 Range 请求和 O(1) 随机读取；
- 大文件（≥ 1 MiB）按 64 KiB 对齐，索引记录 MIME、偏移、大小、压缩方式和 CRC32；
- `Cache-Control` 按路径设置：PMTiles 长缓存，HTML/应用脚本/manifest 不缓存，vendor 1 天，其余 1 小时；
- 解压后的条目在内存中缓存（上限 64 MiB）；
- 与静态服务器一致，目录 URL（如 `/report/`）会返回其中的 `index.html`；
- 没有外部 pack 时，内嵌资源也通过同一个 `app://` 协议提供，Range 请求、目录索引和缓存策略与 pack 模式一致。

当前限制：

- 自定义协议在 Linux 上可能无法被 GStreamer 识别，视频/音频播放需要后续做按需缓存提取的兼容处理；
- 协议处理是同步的，超大 Range 请求会占用 WebView 线程；
- payload 未签名：能修改 `webapp.pack` 的人即可在应用权限内执行代码，正式分发建议加签名校验。

读取器的单元测试：

```bash
cd src-tauri && cargo test --release
```

## 目录结构

```
applauncher/
├─ app.config.json              构建期配置
├─ assets/icon.png              默认图标源文件
├─ shell/loader.js              注入到每个页面的加载器
├─ webapp/                      你的静态应用（替换示例即可）
├─ scripts/configure.mjs        构建前处理脚本
├─ scripts/pack.mjs             生成可选的外部数据包 webapp.pack
├─ scripts/make-dmg.sh          在 Linux 上从 .app 重建 macOS DMG
├─ src-tauri/
│  ├─ src/lib.rs                open_external 命令、窗口状态插件
│  ├─ src/main.rs
│  ├─ tauri.conf.json           基础 Tauri 配置
│  ├─ tauri.generated.conf.json 自动生成，请勿手改
│  ├─ capabilities/default.json
│  └─ icons/                    由 tauri icon 生成
├─ dist/                        自动生成，请勿手改
└─ package.json
```

## 加载器提供了什么

注入到每个 HTML 页面（`<body>` 结束前）的 `loader.js` 会：

- 提供本地化的右键菜单：后退、前进、重新加载、复制、全选；菜单底部显示应用名称、版本号和发布时间（由 `configure` 写入 `/_applauncher/config.js`）；
- 支持快捷键：`F5` / `Ctrl+R` / `⌘R` 重新加载，`Alt+←` / `Alt+→` 前进后退，`⌘[` / `⌘]`（macOS）；
- 拦截外部链接（`http`、`https`、`mailto`），交给系统浏览器打开；
- 对未捕获的异常和 Promise rejection 显示可关闭的错误面板（可配置关闭）；
- 所有 UI 位于 Shadow DOM，不会和应用的 CSS 互相影响。

如果你不希望任何注入行为，可以保留自己的页面结构并删除注入后的脚本标签；但 `configure` 每次都会重新注入，因此更推荐按需调整 `loader.js`。

## 安全说明

- **只打包可信内容**。页面运行在应用 WebView 中，并可通过全局 Tauri API 调用已授权的核心能力。
- `src-tauri/tauri.conf.json` 中 `csp` 为 `null`，以便任意静态应用（内联脚本、CDN、`eval`）都能运行。若你的应用资源可控，建议配置一份适合它的 CSP。
- `withGlobalTauri` 为 `true`，因为加载器需要调用 `open_external`。能力文件 `capabilities/default.json` 只授予了 `core:default`，没有额外插件权限。
- `open_external` 只允许 `http`、`https`、`mailto`，不会执行本地命令或打开任意文件。

## 常见问题

**修改 `webapp/` 后界面没变化？**
开发模式下 Tauri 会监视 `dist/` 并热重载，但不会监视 `webapp/`。修改源文件后请重新执行 `npm run configure`（或在另一个终端里执行），或直接重启 `npm run dev`。

**白屏 / 资源 404？**
确认 `entry` 指向的文件存在于 `webapp/` 中。Linux 下路径区分大小写，`Index.html` 与 `index.html` 是不同的文件。

**SPA 刷新深层路由后白屏？**
静态加载没有服务端路由回退。建议使用 hash 路由（`#/path`），或在应用内部处理 history 路由刷新时的回退逻辑。

**应用原来部署在子路径（例如 GitHub Pages 的 `/repo/`）？**
现在应用从根路径加载。请把构建配置中的 `base` / `publicPath` 改为 `/` 或相对路径，再放入 `webapp/`。

**图标没有更新？**
删除 `src-tauri/.icon-source-hash`，然后重新运行 `npm run configure`。

**如何打开开发者工具？**
调试构建默认启用 devtools。由于加载器替换了原生右键菜单，可临时把 `contextMenu` 设为 `false`，使用 WebView 原生的「检查元素」。

**外部链接没有反应？**
仅支持 `http`、`https`、`mailto`。其它协议（如 `file:`、`ftp:`）会被忽略，这是有意的安全限制。

**应用页面有自己的 CSP？**
页面 CSP 可能阻止注入的脚本。请为 `/_applauncher/` 下的脚本放行，或移除页面自身的 CSP。

**窗口大小被记住了，想重置？**
窗口状态由 `tauri-plugin-window-state` 保存在系统应用配置目录（Linux 下通常是 `~/.config/com.example.applauncher/`，由标识符决定），删除对应目录即可。

## Linux 排障：窗口空白

如果应用能启动但窗口一片空白、默认页面没有显示，通常是 WebKitGTK 的图形后端或运行环境问题，而不是页面资源问题（资源已经嵌入二进制）。

从当前版本起，Linux 上启动器会自动设置 `WEBKIT_DISABLE_DMABUF_RENDERER=1`（如果该变量尚未设置）。这解决了 NVIDIA / 虚拟机环境下最常见的空白窗口问题。如果需要恢复 DMABUF 渲染：

```bash
APPLAUNCHER_ENABLE_DMABUF_RENDERER=1 ./applauncher
```

如果仍然空白，可继续尝试：

```bash
# 同时关闭合成模式
WEBKIT_DISABLE_COMPOSITING_MODE=1 ./applauncher

# 强制软件渲染
LIBGL_ALWAYS_SOFTWARE=1 ./applauncher

# Wayland 会话下强制走 X11
GDK_BACKEND=x11 ./applauncher

# 仅在容器 / 受限环境中尝试（会关闭 WebKit 沙箱，不建议日常使用）
WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1 ./applauncher
```

如果仍然空白，收集以下信息：

```bash
ldd ./applauncher | grep 'not found'
dpkg -l | grep -E 'libwebkit2gtk-4.1|libgtk-3'
echo "$XDG_SESSION_TYPE $DISPLAY $WAYLAND_DISPLAY"
glxinfo -B | head -20
```

- 通过 SSH / X11 转发运行时，WebKit 窗口经常无法正常渲染，请在目标机器的本地桌面会话中运行。
- 确认目标机器安装了 WebKitGTK 4.1 运行时（`libwebkit2gtk-4.1-0`）和可用的显卡驱动。
- 直接运行 `/usr/bin/applauncher` 并观察终端输出，常见错误包括 `Failed to create GBM buffer`、EGL 初始化失败或沙箱错误。
- 如果窗口曾出现在多显示器环境中的屏幕外，删除上面提到的窗口状态目录即可重置位置和大小。

## 技术栈

- [Tauri 2](https://tauri.app) + Rust
- 原生 WebView（WebView2 / WKWebView / WebKitGTK）
- 纯 JavaScript 加载器（无前端框架、无构建器）
- `tauri-plugin-window-state` 记忆窗口状态
- `open` crate 调用系统默认浏览器
