# st-prettier-export

一个用于 **SillyTavern（酒馆）** 的聊天记录美化导出插件，支持在导出前智能识别并清洗预设/角色卡/全局正则与会话标签，导出**单文件 HTML**、纯净 **Markdown** 或移动端排版的 **PDF** 存档。

## 主要功能

### 1. 三种导出格式
- **单文件 HTML（`.html`）**：
  - 独立、简洁的衬线体阅读排版，适配桌面端与移动端。
  - 内置右上角悬浮工具栏，支持一键切换：**显隐美化卡**、**仅看角色**（隐藏 User 消息）、**日/夜模式**。
  - 可在导出设置中启用楼层跳转目录。开启左侧圆点导航后，阅读窗口达到设定宽度时，点击圆点即可跳到对应楼层。
  - 折叠内容使用原生 `<details>` 展示，方便按需展开思维链、状态栏或原文。
  - HTML 美化卡片通过沙箱 `<iframe>` 渲染，并自动监听内容变化以自适应高度。
- **Markdown（`.md`）**：
  - 自动剥离美化卡片占位符与折叠块，保留角色名与对话分隔，适合导入笔记软件或二次编辑。
- **PDF（`.pdf`）**：
  - 移动端竖版矢量排版，支持固定分页或按层连续排版，可选目录。
  - 折叠内容可隐藏、内嵌或移至附录。
- 导出文件使用 `{角色名}_{YYYY-MM-DD}` 命名，并附上相应的格式扩展名。

### 2. HTML 美化组件处理
自动识别消息正文或正则替换产生的 ```` ```html ... ``` ```` 美化代码块，支持两种处理方式：
1. **保留并渲染美化**：HTML 用沙箱卡片展示组件；Markdown 跳过组件；PDF 移除脚本、交互控件及可识别的隐藏内容，将剩余文字排入正文。
2. **直接筛选掉**：彻底移除美化卡片，导出纯享小说文字版。

### 3. 智能会话扫描与规则分组
点击**扫描 / 刷新**会先排除系统消息，再识别会话标签、统计已启用正则的命中次数并划分楼层。扫描结果按来源分组：
- **用户输入专属标签（仅 User 消息）**：仅在用户消息中出现的标签，独立配置处理方式。
- **当前预设规则**：自动读取当前预设内的正则脚本，并**按预设名称独立保存配置**（创建同系列新版本预设时会自动继承相近预设的规则配置）。
- **角色卡 & 全局正则规则**：自动读取当前角色卡与全局正则脚本，标注来源与类型（`[美化]` / `[清洗]`）及当前会话命中次数。
- **其它会话标签（未关联正则）**：自动识别 `<tag>`、`[tag]` 及 `<!-- HTML 注释 -->`，支持嵌套标签树状展示（外层标签选择“仅去标签保留正文”时自动展开子标签）。
- 标记为 `promptOnly` 的规则通常列在底部的忽略列表。若替换文本含 HTML 代码围栏，或规则同时标记为 `markdownOnly`，则仍参与扫描，并按配置的动作处理。

### 4. 灵活的内容处理策略
- **独立标签**支持 4 种处理动作：
  - `仅去标签保留正文`：剥离包裹标签，保留内部文本（如 `<content>`、`<story>`、`<text>`、`<output>`、`<response>`、`<本轮用户输入>` 等默认采用此项）。
  - `折叠保留内容`：在 HTML 中收纳为可展开的折叠块，在 Markdown 中跳过（如 `<think>`、`<thought>`、`<thinking>`、`<analysis>`、`<updatevariable>`、`<details>`、`[choice]`、`[think]`、`[status]` 等默认采用此项）。
  - `彻底删除整块`：连同标签与内部内容一并移除（如 `<!-- 注释 -->`、`<recall>`、`<supplement>` 等默认采用此项）。
  - `保持原样`：不做处理直接保留。
- **正则规则**支持：`应用美化渲染` / `按正则剥离/折叠`、`折叠原文内容`、`彻底删除整块`、`仅去标签保留正文`（当关联到具体标签时）以及 `保持原样（跳过）`。

### 5. 便捷入口与在线更新
- **双入口操作**：可在酒馆**扩展设置**面板（`ST-Prettier-Export`）中配置并导出，也可开启**魔棒菜单**中的「导出美化存档」快捷弹窗入口。
- **版本检测与更新**：设置面板支持检测 Git 远端更新，并在有新版本时一键触发更新。

## 安装方法

1. 打开 SillyTavern 的 **扩展（Extensions）** -> **安装扩展（Install extension）**。
2. 填入仓库地址并安装：
   ```
   https://github.com/hikorido/st-prettier-export
   ```
   或者手动克隆到酒馆的第三方扩展目录：
   ```bash
   cd public/scripts/extensions/third-party
   git clone https://github.com/hikorido/st-prettier-export
   ```
3. 刷新页面后，在扩展设置中展开 **ST-Prettier-Export**，或点击输入框左侧魔棒菜单中的 **导出美化存档** 即可使用。

## System Overview

SillyTavern loads the browser extension from its manifest. The settings panel and export dialog share the current chat scan, rule configuration, and layer selection. Each exporter formats the resulting messages and starts a browser download. [manifest.json:js] [src/ui.js:bindFilterControlEvents] [src/rules.js:scanChatState] [src/range.js:getExportLayers] [src/utils.js:downloadFile]

## Local Interface & Invariants

- The manifest declares `index.js` as the entry point and `style.css` as the host UI stylesheet. [manifest.json:js] [manifest.json:css] [style.css:.pce-tabs]
- On DOM ready, `index.js` initializes settings, installs font tracking, mounts the extension settings panel, and updates the wand shortcut in that order. [index.js:jQuery]

## Subdirectories & System Boundaries

- The [source module contract](./src/README.md) covers settings, filtering, layer selection, export, and SillyTavern integrations.

## Global Invariants

- SillyTavern loads native browser ES modules directly. Keep relative imports explicit with `.js` extensions. [manifest.json:js] [index.js:jQuery]
- The host UI uses `style.css`. HTML exports carry their reader styles and scripts inline. [manifest.json:css] [src/export-html.js:exportAsHtml]

## Global Side Effects

- The extension modifies the host UI and stores settings through SillyTavern. Font handling can wrap `window.FontFace` and use browser IndexedDB. [src/ui.js:mountExtensionSettingsPanel] [src/settings.js:saveSettings] [src/fonts.js:installFontFaceTracker] [src/fonts.js:saveCustomPdfFontFile]
- Export can load font and avatar assets and starts a local browser download. The update control can request a host extension update and reload the page after success. [src/fonts.js:buildFontConfigForTargetAsync] [src/export-html.js:fetchAvatarDataUrl] [src/utils.js:downloadFile] [src/updater.js:triggerExtensionUpdate]

## System Verification

Run from the repository root.

```sh
for f in index.js src/*.js; do node --check "$f" || exit 1; done
node -e "globalThis.jQuery = () => {}; import('./index.js').then(() => console.log('ESM_GRAPH_OK'))"
```

CI checks the manifest and entry-point syntax on pull requests and pushes to `main` or `master`. [.github/workflows/lint.yml:on] [.github/workflows/lint.yml:jobs.validate]
