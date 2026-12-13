# amz-auto-lister · 亚马逊美国站全类目多店防关联自动上架系统

面向单机离线交付的 **一货多店防关联裂变 + 全类目动态必填模板（蓝图）引擎 + 分档合规硬闸门 + 紫鸟自建私有插件两段式网页 RPA** 完整解决方案。零外部 npm 依赖，基于 Node.js `>=22.5`（原生内置 `node:sqlite` + `node:crypto` Ed25519 + `node:zlib`）开箱即跑。

- **日常操作与客户交付完整工作手册**：详见 [紫鸟AMZ亚马逊自动上架.md](紫鸟AMZ亚马逊自动上架.md)（已随脱敏客户交付包自动打包）。
- **扩展分工**：
  - `ziniao-extension/`（v1.2.0）：紫鸟店铺私有扩展——零网络 API、零后台 DOM 注入、仅读写授权店铺目录下的 `\自动上架队列\`，负责全类目后台扫描与两段式填表传图。
  - `collector-extension/`（v1.0.0）：普通 Chrome/Edge 前台类目采集助手——仅装在本机普通浏览器（**严禁装进紫鸟**），负责采集前台类目路径与变体轴缓存。

## 一、 开发者常用命令

### 1. 给本机签发自测离线激活码并一键激活
```powershell
node tools-dev-only\license-signer.cjs --self --days 365 --customer "本机开发自测" --activate
```

### 2. 给客户机器码签发正式离线激活码
客户双击 `启动自动上架总控台.cmd` 后把界面上的机器码（如 `AMZ8-1A2B-3C4D-5E6F`）发给你，你在自己电脑执行：
```powershell
node tools-dev-only\license-signer.cjs --machine AMZ8-1A2B-3C4D-5E6F --days 365 --customer "客户名称" --max-stores 30
```

### 3. 启动本地总控台
```powershell
npm start
# 或：node server\index.cjs
```
浏览器访问：`http://127.0.0.1:62280/`（或直接双击 `启动自动上架总控台.cmd`）。

### 4. 运行全套自动化回归测试（5 个测试套件）
```powershell
npm test
# 等价于：
node --test test\auto-lister.test.cjs test\category-blueprint.test.cjs test\ziniao-blueprint.test.cjs test\server-blueprint-integration.test.cjs test\web-blueprint.test.cjs
```

### 5. 构建发给客户的脱敏单机包
```powershell
npm run build-dist
# 或：node tools-dev-only\build-client-dist.cjs
```
构建产物位于 `dist-client\amz-auto-lister-client\`，会自动剔除 `tools-dev-only\`、私密私钥与本地 `data\` 数据库，打包 `ziniao-extension-v1.2.0.zip`/`.crx` 和 `amz-collector-extension-v1.0.0.zip`，并执行零私钥残留安全扫描。

## 二、 交付安全注意事项
- **`tools-dev-only\`**（包含 `.license-private.pem`、`.extension-crx-key.pem`）、**`data\`**（本机 SQLite 数据库）与 **`test\`** **严禁发给客户**。
- 客户如需扩展新类目，直接在总控台 **Tab ⑥「类目与必填模板中心」** 输入竞品 ASIN 一键扫描生成并保存动态必填蓝图即可，无需手工修改代码；内置内衣类目基础选择器仍在 [us-lingerie.json](category-profiles/us-lingerie.json) 中维护。
