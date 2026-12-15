<div align="center">
  <img src="icon.svg" width="88" alt="dsh-window-size 图标">
  <h1>dsh-window-size</h1>
  <p><strong>让 DSH 桌面窗口记住上次的大小和位置</strong></p>
  <p><code>v1.0.0</code> · <code>DSH Web Bundle</code> · <code>Host + Client</code> · <code>MIT</code></p>
</div>

> DeepSeek Harness（DSH）桌面端每次冷启动都会把窗口弹回默认尺寸——这个插件把「你拖好的那个窗口」记下来，下次打开时照原样恢复。
>
> 一个插件两半：**宿主半**（`lib/index.js`，`GET/POST /window-bounds` 读写记录文件）+ **客户端半**（`lib/client.js` 设置页面板、`src/page.ts` 注入页面的记忆脚本）。

---

## 它解决什么

- **每次开 DSH 都要重新拖窗口**：宽屏、4K、多显示器上尤其烦；调好一次，之后一直用那个大小。
- **没有「记住窗口」的开关**：DSH 本身不保存窗口几何，插件把这件事做掉，不碰任何会话数据。
- **不想装一堆东西**：标准 DSH bundle 插件，零构建、零依赖、零网络请求。

## 特性

- 🧠 **启动即恢复**：注入页面的脚本在加载时读取记录，调 `window.resizeTo()` / `window.moveTo()` 把窗口放回原位原尺寸。
- 💾 **自动记住**：`resize` 事件 500 ms 防抖写入；窗口位置 1 秒轮询一次；页面关闭前用 `sendBeacon` / `fetch keepalive` 再补最后一次。
- 🎛️ **设置页有面板**：「设置 → 窗口尺寸」里能看当前记录（尺寸、位置、保存文件），也能「恢复上次尺寸 / 刷新 / 清除记忆」。
- 🧯 **坏文件不崩**：记录文件内容读不出来时，面板提示「记录文件在，但内容读不出来 —— 可以点「清除记忆」重来」，不会反复报错。
- 🖥️ **多屏友好**：坐标允许负值（副屏在主屏左侧时的正常情况）；尺寸被夹在 `400×300` ~ `3840×2160` 之间，防止恢复出「看不见的窗口」。
- 🪶 **零依赖**：不用 `node_modules`，不改 DSH 源码，只注册一条本地 HTTP 路由 + 一段注入脚本。
- 🔒 **只写本机文件**：数据落在 `$DSH_HOME/.dsh-window-size.json`，不外发。

## 目录结构

```text
dsh-window-size/
  package.json          # bundle 元数据、dsh.client / dsh.bundle 配置
  cordis.patch.yml      # Host 注入行（插件被挂载的位置）
  lib/
    index.js            # 宿主半：/window-bounds 路由、记录文件读写、注入页面脚本
    index.ts            # 上面那份的 TypeScript 源（保持同步）
    client.js           # 客户端半：设置页「窗口尺寸」面板
  src/
    page.ts             # 注入到页面里的记忆脚本（浏览器不跑 TS，内容保持纯 JS）
  locale/
    zh.json             # 「窗口尺寸」标题与说明
    en.json
  icon.svg              # 插件列表图标
  LICENSE
  README.md
```

## 安装

> 插件是标准 DSH bundle，装完要**重启 DSH 宿主**（桌面端是重开客户端，`dsh web` 是重启命令），然后刷新页面。

### 桌面端（Electron）：用设置页装（推荐）

桌面端读的是 `desktop` profile，而较新版本的 `dsh plugin` 命令行**按设计拒绝**碰它（`profile "desktop" is managed exclusively by the Electron application`）。所以在桌面端请走界面：

1. **设置 → 插件 → 添加插件 → 安装本地目录**；
2. 选中本仓库根目录（**包含 `package.json` 的那一层**，不要多套一层同名目录）；
3. 在插件列表里启用 `dsh-window-size`；
4. 完全退出 DeepSeek Harness（含系统托盘）后重新打开。

对应的安装规格是 `link:<本仓库绝对路径>`（软链安装，改源码立即生效，但目录**不能移动**）；想要拷贝安装就换成 `file:<绝对路径>`（之后源目录再改不会同步，需重新安装）。

### `dsh web`：命令行安装

```powershell
# 软链（推荐开发时用）
dsh plugin --profile web add link:D:\deepseek\dsh-window-size

# 拷贝安装（目录之后可以移动）
dsh plugin --profile web add file:D:\deepseek\dsh-window-size
```

装完重启 `dsh web`，浏览器 `Ctrl+F5`。

### 从 GitHub 安装（仓库发布后）

```powershell
dsh plugin --profile web add github:anonRTtty/dsh-window-size
```

> 仓库地址：`https://github.com/anonRTtty/dsh-window-size`。`github:` 装的是**仓库当前状态**，不跟随 Release；需要固定版本时请用本地包或 `file:` 安装。

### 卸载

```powershell
dsh plugin --profile web remove dsh-window-size
```

桌面端在**设置 → 插件**里关掉再移除。记录文件不会自动删，想清干净就删 `%USERPROFILE%\.dsh\.dsh-window-size.json`。

## 使用

1. 打开 DSH 桌面端，把窗口拖到顺手的位置、拉到顺手的尺寸；
2. 停手约半秒，插件自动写盘（缩放 0.5 s 防抖，位置变化 1 s 内落盘）；
3. 正常关闭窗口、下次再开 —— 窗口按记录恢复；
4. 想换一个尺寸就再调一次；想忘掉就进「设置 → 窗口尺寸」点**清除记忆**。

设置页面板里有四样东西：当前记录的**尺寸 / 位置 / 保存文件路径**，以及三个按钮 **恢复上次尺寸 / 刷新 / 清除记忆**。按钮状态会跟着记录变：还没有记录时只显示「还没有记录」和灰掉的清除按钮；记录损坏时提示可以清除重来。

> 窗口被最大化了？插件记的是**普通窗口**的几何值，最大化/全屏状态不会覆盖它 —— 那是窗口管理器的事，下次启动仍按记录恢复普通窗口。

## 数据存在哪

| 内容 | 位置 |
|---|---|
| 窗口记录 | `%USERPROFILE%\.dsh\.dsh-window-size.json`（跟随 `DSH_HOME` 环境变量） |
| 文件格式 | `{"x": 100, "y": 80, "width": 1440, "height": 900}`（缩进 2 空格） |
| 取值范围 | `x` ∈ [-320, 3840]，`y` ∈ [-240, 2160]，`width` ∈ [400, 3840]，`height` ∈ [300, 2160] |

宿主半会把收到的值先夹到上表范围里再落盘，所以手改文件写进离谱数字也不会把窗口放到看不见的地方。

## 验证

```powershell
# 1) 记录文件是否已生成、内容是否合理
Get-Content "$env:USERPROFILE\.dsh\.dsh-window-size.json"

# 2) 插件是否被 profile 收下（web profile）
dsh --profile web --dump-config | Select-String -Pattern "window-size"
```

- 文件存在且四个数字在合理范围 → 记忆已经在工作；
- 文件不存在但面板能打开 → 插件装上了，只是还没触发一次有效的窗口变化（拖动一下窗口即可）。

> ⚠️ 直接 `curl http://127.0.0.1:<port>/window-bounds` 可能返回 **401**：路由默认要求浏览器会话凭据（`auth: 'required'`），裸请求被拒绝是**预期行为**，不代表接口没注册。

## 常见问题

- **装完没反应、设置页也没有「窗口尺寸」**：九成是装错了 profile —— 桌面端读 `desktop`，命令行 `--profile web` 装的是 `web`。桌面端请在设置页里装，并**完全退出客户端再重开**。
- **面板有记录，但窗口没变**：说明宿主收到了记录、注入脚本也跑了，但当前桌面外壳不允许网页改窗口大小。面板会给出「窗口没有按记录变化 —— 当前桌面外壳不允许网页改窗口大小」的提示；这种情况下记录仍会保留，等外壳允许时下次启动生效。
- **浏览器标签页里没有「位置」**：`window.moveTo()` 只在桌面窗口里有点用，普通浏览器标签页由浏览器自己管位置，插件只能记住尺寸相关的部分。
- **换了显示器 / 拔了副屏之后窗口跑到屏幕外**：记录里是绝对坐标，拔掉显示器后那个坐标可能不存在。手动把窗口拖回来停手半秒即可覆盖记录，或直接删文件。
- **记录文件是空的 / 内容坏了**：读取失败时插件当作「没有记录」，不会覆盖坏文件；进设置页点**清除记忆**再正常用一轮。
- **改脚本不生效**：注入脚本由宿主在启动时读入并注入，改 `src/page.ts` 后**重启宿主**；改设置页 `lib/client.js` 刷新页面即可。

## 已知限制

- 只针对 **DSH 桌面窗口**；`dsh web` 下浏览器标签页的「窗口位置」不受控。
- 依赖宿主提供 `webServer` 服务（新 API）。服务拿不到时插件会打印 `[dsh-window-size] webServer service unavailable` 并安静退出，不会影响 DSH 正常使用。
- 记录是**单用户本机**的：同一个 `DSH_HOME` 下多个 profile 共享同一份记录。

## 开发与维护

- `lib/index.js` 是宿主本体（可用源码 `lib/index.ts` 对照修改）；`lib/client.js` 是设置页面板（React 手写，无构建）；`src/page.ts` 是注入页面的记忆脚本（**保持纯 JS**，浏览器不认 TypeScript）。
- 改宿主 → 重启 DSH；改注入脚本 → 重启 DSH；改设置页 → 刷新页面。
- 本地联调：`dsh plugin --profile web add link:.`（在仓库根目录执行），改完按上面三条规则生效。
- 版本号只改 `package.json` 的 `version`。

## 许可证

本项目基于 **MIT License** 开源，详见 [LICENSE](LICENSE)。

<div align="center">
  <sub>调好一次，以后都是这个窗口。</sub>
</div>