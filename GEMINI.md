# 项目开发与协作规范（Shiratsume / amubis.art）

本项目是以 VRChat 模型「しらつめ（Shiratsume）」为主角的静态交互展示站与内容管理后台。零第三方 npm 依赖，要求 **Node.js ≥ 22**。

## 当前线上与交接状态

- **开发分支**：从 `main` 继续；当前线上版本 **`1.1.1`**（对应发布提交 `ee89866`）。
- **线上地址**：主站 `https://amubis.art/`（[Cloudflare 部署 #48837977933](https://github.com/Amubis/shiratsumePage/actions/runs/48837977933)），后台 `https://amubis.art/admin/`；GitHub Pages（`https://amubis.github.io/shiratsumePage/`，[Pages 部署 #48837976688](https://github.com/Amubis/shiratsumePage/actions/runs/48837976688)）仅作只读静态浏览镜像。
- **待跟进项**：站长新留言邮件绑定已启用（收件地址 `amubisxv@gmail.com`），首次真实送达需在收到下一条访客留言时核对 Gmail。

## 目录结构

| 目录 / 文件 | 职责 |
| --- | --- |
| `index.html`、`src/` | 前台页面、样式与 ES module 交互模块 |
| `admin/` | `/admin/` 内容管理后台前端 |
| `server/` | 本地管理服务及与 Worker 共用的 API 逻辑 |
| `worker/` | Cloudflare Worker 入口、R2/D1 适配、SQL 迁移与邮件绑定 |
| `data/` | `garden.json`（初始与静态回退权威文件）、`runtime.json`（运行期 API/后台地址）及兼容分表 |
| `scripts/` | 本地开发、构建打包（`dist/`）、测试与 Cloudflare 部署脚本 |
| `tests/` | 基于 `node:test` 的自动化测试套件 |
| `docs/` | 运维手册（如 [CLOUDFLARE_SETUP.md](docs/CLOUDFLARE_SETUP.md)） |

## 常用命令与本地环境

- `npm run dev`：启动前台静态预览服务器。
- `npm run admin`：启动本机回环内容管理后台（私有草稿与原图写入被忽略的 `.garden-data/`）。
- `npm run test`：运行全量自动化测试。
- `npm run build`：生成带内容指纹的 `dist/` 生产静态包（仅包含已发布记录）。
- **Windows 本地注意**：仓库须保持 LF 换行（`git config core.autocrlf false`），避免 `scripts/build.mjs` 处理 `index.html` 失败；`tests/cloudflare-setup.test.mjs` 中模拟 `npx` 的 1 项 POSIX shebang 用例依赖 Linux 环境（CI `ubuntu-latest` 全量通过）。

## 核心产品与安全红线

1. **第二模型定位**：暂作占位，不新增或重做其专属文案、素材和视觉；必要的共用交互修复可以共享。
2. **品牌与资料真实性**：公开页面不使用“花园 / 庭院”品牌，后台统一称“内容管理”；绝不编造未提供的作者信息、联系方式、拍摄日期或链接。
3. **密钥与隐私边界**：`CLOUDFLARE_API_TOKEN`、`ADMIN_PASSWORD`、`SESSION_SECRET` 仅存服务端 Secrets，严禁写入仓库、前端代码或对话；云端未认证不得暴露或导出私有草稿。
4. **动效总原则**：未另行指定的主模型动效围绕“浮在水面的四叶草”（轻微漂移、按压蓄力、自然回弹与小幅越过回正），新增动效须显式使用自然缓动或物理阻尼（不默认匀速），并在 `prefers-reduced-motion` 下直接跳过过渡。
5. **代码与测试为微参数真相来源**：具体像素尺寸、毫秒时长、阈值与码点表以源码及 `tests/` 为准，不在规则文档中逐版本追加流水账。

## 验证与发布约定

- 后续修改经必要验证后直接提交并推送到 `main`；需要部署至 Cloudflare 主站时可通过本机已授权的 `gh workflow run cloudflare.yml --ref main` 按需触发。
- 发布前必跑 `npm run test` 与 `npm run build`；推送后须确认 GitHub Actions（Pages 与 Cloudflare）运行成功并核对线上版本号，再报告“已部署”。
- 自动化单测、HTTP 可访问性、浏览器视觉/媒体实测与移动真机验证须**分别如实报告**，不互相替代。

## 模块化按需规则索引

修改对应子系统前，请参阅 `.agents/rules/` 下的专属规范（支持按任务自动按需加载）：

- [frontend-visuals.md](.agents/rules/frontend-visuals.md)：首页、贴顶导航、视频揭示、第二页服装与介绍、第四页作者名片与碎碎念、模型切换、语言切换、字体与 SVG 裁切。
- [album.md](.agents/rules/album.md)：超级相册（`超アルバム`）滚轮意图、波点转场、分页与自适应排布、照片播放器、全屏查看与照片点赞。
- [backend-admin.md](.agents/rules/backend-admin.md)：`/admin/` 内容管理、同站站长就地编辑、访客留言与缓存、R2/D1 持久化与 Cloudflare 部署。
