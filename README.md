# しらつめ · Shiratsume

以 VRChat 模型「しらつめ（Shiratsume）」为主角的静态交互展示站与内容管理后台。主视觉以 `#B7BB5A`、奶白和深灰为基础，提供首页循环视频、四叶草水感动效、服装正反面展示、自适应超级相册、作者名片与碎碎念、访客留言点赞以及中日双语切换。

- **源码仓库**：[Amubis/shiratsumePage](https://github.com/Amubis/shiratsumePage)
- **正式主站**：[amubis.art](https://amubis.art/) · **内容管理后台**：[/admin/](https://amubis.art/admin/)
- **静态镜像**：[GitHub Pages](https://amubis.github.io/shiratsumePage/)（只读展示，通过中央 API 读取已发布内容；部署状态以仓库 Actions 为准）

---

## 当前功能概览（1.0.1）

- **首页与纯净观看**：循环播放成品短片 `assets/hero-loop.mp4`，支持进入纯净观看模式（圆形擦除扫过前完整保留「开始探索」四叶草）、返回主页与暂停/播放；媒体失败时提供封面与重试兜底。主主题贴顶导航采用奶白底与深粗字，随向下滚动上推折叠。
- **第二页 · 模型介绍与换装**：左侧展示四组 1440×2560 透明 PNG 服装正反面（共用后方波点投影、统一身高与脚底基线、悬停/聚焦查看背面、按压松开反弹翻转换装），支持后台独立配置默认展示立绘（`settings.defaultOutfitId`）；右侧展示双语简介与固定渐变折带背景；下方提供带弹簧波纹反馈的导播点。
- **第三页 · 超级相册（超アルバム）**：桌面端滚轮按短窗意图驱动波点过渡，进入后自动播放叠纸/封面/照片入场；提供默认月度与更密集年度两档视图，采用纸边便签切换筛选、排序与视图（无下拉框）。照片按真实比例与点赞权重自适应多行/侧边大竖图排布，无日期照片独立分组并显示 `None`。
- **照片播放器、全屏与点赞**：播放器以视口高度为限按比例调整纸框宽度，支持照片全屏查看与跨页关闭无缝回落；匿名访客可通过拍立得白色底边爱心点赞（短按 1 / 长按 3 秒蓄力 5，基于 D1 与随机 HttpOnly Cookie 哈希去重）。
- **第四页 · 作者名片与碎碎念**：展示圆形头像、双语简介与四个平台链接（与左上头像浮窗共用 `owner` 资料）；碎碎念按发布时间倒序每页 5 条数字分页，支持图文详情浮窗与跨页浏览。
- **匿名留言与站长工具**：访客留言选填昵称、发送即公开，消息中心支持筛选、回复、删除与未读管理，并已启用 Cloudflare Worker 邮件绑定向站长发送新留言通知。主站同源登录后台后，可通过头像弹窗四叶草与页面小铅笔图标就地编辑照片说明/碎碎念与管理留言。
- **双语、主题与无障碍**：支持中/日双语老电视式文字切换、全套自托管可变正文字库（`Shiratsume Text`），以及右下双图圆角平行四边形模型切换器（第二模型目前仅作主题切换预览占位）；全面适配 `prefers-reduced-motion` 减少动态模式。

---

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `index.html`、`src/` | 前台入口、CSS 与 ES module 交互模块 |
| `admin/` | `/admin/` 内容管理后台界面 |
| `server/` | 本地管理服务及与云端共享的 API 逻辑 |
| `worker/` | Cloudflare Worker、R2/D1 适配、SQL 迁移（`0001`–`0004`）与邮件通知 |
| `data/` | `garden.json`（初始与静态回退数据）、`runtime.json`（运行期 API/后台地址）及兼容 JSON |
| `assets/` | 首页视频、服装立绘、头像、平台 SVG 图标与自托管字体 |
| `scripts/` | 开发预览、静态打包、测试与 Cloudflare 部署脚本 |
| `tests/` | 自动化单元测试与集成测试 |
| `docs/` | [Cloudflare 与后台部署指南](docs/CLOUDFLARE_SETUP.md) |
| `GEMINI.md`、`.agents/rules/` | Gemini / Antigravity 项目核心约定与按需模块规则 |

---

## 本地运行与构建

需要 **Node.js ≥ 22**。项目零第三方 npm 依赖，无需 `npm install`。

```sh
# 仅预览静态前台
npm run dev

# 启动完整本地管理后台（http://127.0.0.1:4310/admin/）
# 私有草稿、上传原图与本地评论存入被 Git 忽略的 .garden-data/
npm run admin

# 运行测试与构建生产静态包（输出至 dist/）
npm run test
npm run build
```

> **Windows 提示**：请保持仓库为 LF 换行（`git config core.autocrlf false`），以确保 `npm run build` 正常处理 `index.html`。`dist/` 使用相对资源路径，可直接部署至 GitHub Pages 子路径或 Cloudflare Worker Static Assets。

---

## 部署说明

- **Cloudflare 生产主站（推荐）**：将静态站点、管理 API、私有 R2（图片与草稿/发布数据）、D1（评论与点赞）和邮件通知统一部署到 Cloudflare Worker。支持通过 GitHub Actions 手动工作流部署（无需本地登录），详见 [docs/CLOUDFLARE_SETUP.md](docs/CLOUDFLARE_SETUP.md)。
- **GitHub Pages 静态镜像**：推送 `main` 后由 `.github/workflows/pages.yml` 自动测试、构建并部署 `dist/`。GitHub Pages 仅托管静态网页，通过 `data/runtime.json` 读取主站公开 API，不执行后台管理接口。

---

## 静态素材与数据结构

### 随仓库托管的核心素材

| 文件 | 用途 |
| --- | --- |
| `assets/hero-loop.mp4`、`hero-loop-poster.jpg` | 约 34 秒、1080p 30fps H.264 首页无缝循环短片与首帧封面 |
| `assets/poster.jpg` | 模型切换器中 Shiratsume 的预览图 |
| `assets/owner-avatar.png` | 作者头像（256px 透明裁图） |
| `assets/frame-01.jpg`～`frame-04.jpg` | 初始相册与占位帧图 |
| `assets/outfits/outfit-v2-01-front.png`～`04-back.png` | 当前使用的四组 1440×2560 原生透明正反面服装图 |
| `assets/outfits/outfit-01-front.png`～`04-front.png` | 早期 941×1672 正面图（旧版留档，当前不加载） |
| `assets/fonts/` | 自托管 Dela Gothic One 标题子集与 Noto Sans SC（`Shiratsume Text`）全字库分包，详见 [assets/fonts/README.md](assets/fonts/README.md) |
| `assets/icons/` | Simple Icons 平台 SVG（CC0），详见 [assets/icons/README.md](assets/icons/README.md) |

### 初始内容与相册数据

初始内容统一存放在 `data/garden.json`，包含 `settings`（含 `defaultModelId`、`defaultOutfitId` 等）、双语 `texts`、`modelProfile`、`owner`、`outfits`、`media` 与 `journal`。后台首次启动时将其作为种子；已有持久化内容不会被源码重部署覆盖。前台优先读取 `/api/content`，接口不可用时明确提示错误（本地静态预览与编辑预览保留嵌入回退）。

单条相册 `media` 核心字段：

| 字段 | 含义 |
| --- | --- |
| `id` | 稳定且唯一的照片标识 |
| `url`、`thumbnail` | 展示图与缩略图地址，或稳定的 `media/<hash>.<ext>` 对象键 |
| `alt`、`caption` | 双语图片描述与可选照片说明（`{ "zh": "…", "ja": "…" }`） |
| `modelIds` | 模型归属多选数组（如 `["shiratsume"]`，默认可为空） |
| `takenAt` | 拍摄日期或 ISO 时间；未知时保留 `null`（相册分组显示 `None`） |
| `enabled` | 是否公开纳入相册（新上传默认关闭，需勾选并“发布到网站”） |
| `worldName`、`worldId` | 可选的 VRChat 地图信息（导入时自动读取 PNG/JPEG 的 VRCX/EXIF/XMP） |

> 完整版本演进记录与历史验证详情请查阅仓库 `git log`。
