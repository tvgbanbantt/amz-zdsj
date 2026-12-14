# amz-auto-lister · 亚马逊美国站全类目多店防关联自动上架系统

面向单机离线交付的 **一货多店防关联裂变 + 全类目动态必填模板（蓝图）引擎 + 分档合规硬闸门 + 紫鸟自建私有插件两段式网页 RPA** 完整解决方案。零外部 npm 依赖，基于 Node.js `>=22.5`（原生内置 `node:sqlite` + `node:crypto` Ed25519 + `node:zlib`）开箱即跑。

- **日常操作与客户交付完整工作手册**：详见 [紫鸟AMZ亚马逊自动上架.md](紫鸟AMZ亚马逊自动上架.md)（已随脱敏客户交付包自动打包）。
- **开发者商业加密与授权升级设计备忘（仅开发者查阅，不打入客户交付包）**：详见 [docs/商业加密与授权升级方案.md](docs/商业加密与授权升级方案.md)。
- **桌面客户端封装（路线 A/B）与 AI 时代防破解架构备忘（仅开发者查阅，不打入客户交付包）**：详见 [docs/桌面客户端封装与防AI破解方案.md](docs/桌面客户端封装与防AI破解方案.md)。
- **扩展分工**：
  - `ziniao-extension/`（v1.2.0）：紫鸟店铺私有扩展——零网络 API、零后台 DOM 注入、仅读写授权店铺目录下的 `\自动上架队列\`，负责全类目后台扫描与两段式填表传图。
  - `collector-extension/`（v1.0.0）：普通 Chrome/Edge 前台类目采集助手——仅装在本机普通浏览器（**严禁装进紫鸟**），负责采集前台类目路径与变体轴缓存。

## 一、 开发者常用命令

### 1. 启动本地总控台
```powershell
npm.cmd start
# 或：node server\index.cjs
```
浏览器访问：`http://127.0.0.1:62280/`（或直接双击 `启动自动上架总控台.cmd`）。

### 2. 运行全套自动化回归测试（5 个测试套件）
```powershell
npm.cmd test
# 等价于：
node --test test\auto-lister.test.cjs test\category-blueprint.test.cjs test\ziniao-blueprint.test.cjs test\server-blueprint-integration.test.cjs test\web-blueprint.test.cjs
```
> 若本地 PowerShell 禁止运行 `.ps1` 脚本（执行策略受限），请使用 `npm.cmd` 或直接运行 `node` 命令。

### 3. 构建发给客户的脱敏单机包
```powershell
npm.cmd run build-dist
# 或：node tools-dev-only\build-client-dist.cjs
```
构建产物位于 `dist-client\amz-auto-lister-client\`，会自动剔除 `tools-dev-only\`、私密私钥与本地 `data\` 数据库，打包 `ziniao-extension-v1.2.0.zip`/`.crx` 和 `amz-collector-extension-v1.0.0.zip`，并执行零私钥残留安全扫描。

---

## 二、 离线激活码签发与状态核查

本系统内置 **Ed25519 非对称签名离线验签 + 机器码强绑定 + 防系统时钟回拨保护**（客户端源码见 [server/license-verify.cjs](server/license-verify.cjs)，签发工具见 [tools-dev-only/license-signer.cjs](tools-dev-only/license-signer.cjs)）：

- **客户端拦截机制**：发给客户的脱敏交付包不含 `data\license.key`，客户首次打开总控台会自动弹出激活拦截框并显示其机器码（格式 `AMZ8-XXXX-XXXX-XXXX`）。客户把机器码发给你，你生成 `AMZLIC1.xxx.xxx` 离线激活码回传给客户粘贴即可离线解锁。

### 1. 给客户机器码签发正式离线激活码
```powershell
# 按天数签发（支持 --days 或指定具体到期日 --expire YYYY-MM-DD）
node tools-dev-only\license-signer.cjs --machine AMZ8-1A2B-3C4D-5E6F --days 365 --customer "客户名称" --max-stores 30
```

### 2. 给自己本机一键签发并写入本地 `data\license.key`
```powershell
node tools-dev-only\license-signer.cjs --self --days 365 --customer "开发者本机自测" --max-stores 50 --activate
```

### 3. 单独查看本机机器码 / 实时核查当前授权状态
```powershell
# 不带参数运行，打印本机机器码与用法示例
node tools-dev-only\license-signer.cjs

# 本地总控台运行中时，查看当前本机已激活状态（含机器码、到期日期、剩余天数）
Invoke-RestMethod 'http://127.0.0.1:62280/api/license/status' | ConvertTo-Json -Depth 5
```

---

## 三、 换新电脑完整恢复备忘（防遗忘）

换新电脑后只需按以下 **5 步** 即可原样恢复开发、签发激活码与打包交付能力：

1. **拉取 GitHub 完整源码仓库**：
   ```powershell
   git clone https://github.com/tvgbanbantt/amz-zdsj.git
   ```
2. **安装运行环境**：在新电脑安装官方 Node.js LTS `>= v22.5.0`（零第三方 npm 依赖，拉完代码即可跑，无需 `npm install`）。
3. **恢复两把本地私钥（关键！出于安全绝不上传 GitHub，请务必用 U 盘 / 加密网盘离线备份）**：
   - 将原电脑备份的以下两份 `.pem` 文件放回新电脑对应路径：
     - `tools-dev-only\.license-private.pem`：Ed25519 授权签发私钥（与客户端写死的公钥配对，丢了将无法给已发出去的客户端续签或签发兼容激活码）；
     - `tools-dev-only\.extension-crx-key.pem`：紫鸟扩展 `.crx` 签名私钥（保留它可确保日后升级打包出的 `ziniao-extension` 保持固定扩展 ID）。
4. **按需迁移业务数据**：如果希望保留老电脑已配好的店铺档案、SKU 台账、条码池与已扫类目模板，将 `data\auto-lister.sqlite` 复制到新电脑项目 `data\` 目录。
5. **激活新电脑 + 全量测试 + 重新打包**：
   ```powershell
   # 1) 给新电脑生成并写入本地激活码
   node tools-dev-only\license-signer.cjs --self --days 365 --customer "开发者本机自测" --max-stores 50 --activate
   # 2) 运行全套 5 个测试文件确认环境完好
   npm.cmd test
   # 3) 构建最新脱敏客户交付包（输出到 dist-client\amz-auto-lister-client\）
   node tools-dev-only\build-client-dist.cjs
   ```

---

## 四、 交付安全与类目基线说明
- **`tools-dev-only\`**（包含 `.license-private.pem`、`.extension-crx-key.pem`）、**`data\`**（本机 SQLite 数据库）与 **`test\`** **严禁发给客户**。
- 客户如需扩展新类目，直接在总控台 **Tab ⑥「类目与必填模板中心」** 输入竞品 ASIN 一键扫描生成并保存动态必填蓝图即可，无需手工修改代码；内置内衣类目基础选择器仍在 [us-lingerie.json](category-profiles/us-lingerie.json) 中维护。
