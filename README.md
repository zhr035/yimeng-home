# 忆梦个人主页 · 实时 3D 多幕式交互主页

> **Interactive Multi-Act Real-Time 3D Personal Homepage & Self-Hosted CMS**  
> 基于 WebGL 2（GLSL ES 3.00）程序化几何与物理着色器构建的多幕式 3D 电影叙事个人主页，配套自托管内容管理后台与零外部依赖 SSR 降级方案。

---

## 项目简介

本项目是面向独立个人主站（`zhr035.com`）自研的 **实时 3D 渲染个人主页与全栈 CMS**。

与传统静态网页或贴图堆砌不同，前台完全采用 **实时 WebGL 2 + 程序化 3D 几何 + 自定义 GLSL ES 3.00 物理着色器** 驱动多幕式交互舞台：从第一幕书桌上真实物理尺度的手工棉纸与铜镇尺出发，逐步展开至后续海上灯塔群岛、光影书房、光学联络台与云海彼岸五幕叙事。同时内置无外部 CDN 依赖的 Node.js + `node:sqlite` 服务端、完整 SSR 静态主页回退（支持无 WebGL / 低性能设备 / `prefers-reduced-motion` / 搜索引擎爬虫）与 React 管理后台（`/admin`）。

---

## 预览与演示（Preview & Demo）

> **在线演示（Demo URL）**：https://zhr035.com *(持续部署与迭代中)*

### 第一幕「纸上起风」实机渲染效果（WebGL 2 实时渲染）

<table>
  <tr>
    <td align="center" width="74%">
      <img src="docs/preview-desktop.png" alt="第一幕桌面端实时渲染成片" width="100%" /><br />
      <sub><b>桌面端成片（1440×810）</b> · 清晨暖阳窗格光影、A4 手工棉纸柱面卷曲、拉丝黄铜镇尺与寿山石印章</sub>
    </td>
    <td align="center" width="26%">
      <img src="docs/preview-mobile.png" alt="第一幕移动端竖屏实时渲染成片" width="100%" /><br />
      <sub><b>移动端竖屏（390×844）</b> · 独立竖屏构图与固定比例 A4 纸</sub>
    </td>
  </tr>
</table>

### 三种后台可切换光影情绪 & 白模（Clay）几何检视

| 三种光影情绪对比（清晨暖阳 / 柔和阴天 / 日落金光） |
| :---: |
| ![三种光影情绪对比](docs/preview-moods.png) |

| 白模几何与软阴影检视（`?mode=clay`） |
| :---: |
| ![第一幕白模模式检视](docs/preview-clay.png) |

> 提示：本地开发环境下还可通过 `?mode=normals`（法线视图）、`?mode=clay&scale=1`（物理比例尺网格）或 `?perf=1`（帧耗时与 GPU 显存实时面板）进行技术审片。

---

## 当前进度与路线图（Progress & Roadmap）

> **当前状态**：已完成 **公共底座（M0 / M1）** 与 **第一幕（Act 1 · 纸上起风）** 的核心 3D 场景构建、物理材质打磨与交互逻辑；**第二幕至第五幕（Act 2 ~ Act 5）** 及最终声景系统正在持续迭代开发中。

- [x] **M0 · 数据契约、SSR 静态主页与全栈 CMS**
  - 前后台共享数据契约（`shared/contract.ts`）、SQLite 自动迁移与契约测试
  - 首字节 SSR 完整静态主页（无 JS / 无 WebGL 2 优雅降级与 SEO / 备案合规直出）
  - `/admin` React 管理后台、实时预览通道、静态压缩（Brotli / Gzip）与本地 GLSL 检查工具
- [x] **M1 · 实时 WebGL 2 电影渲染引擎底座**
  - `RGBA16F` 线性 HDR 后期管线（Bloom / Halation / AgX / Film Grain / TPDF 抖动）
  - 幕次按需懒加载与生命周期管理、全分辨率 RenderTarget 池化与 GPU 显存自记账
  - 双通道 WebGL 标题字形管线（Worker 精确 EDT 距离场 + 覆盖率图集）与服务端动态字体子集
  - 设备分级（`HIGH` / `LOW` / `STATIC`）、动态分辨率阶梯、手势仲裁与 `?perf=1` 性能监控
- [x] **Act 1 · 第一幕「纸上起风」（核心场景与交互已完成）**
  - 真实物理世界尺度（`1 unit = 1 m`）：ISO 216 A4 手工棉纸（`29.7 × 21.0 cm`，桌面横放 / 手机竖放固定比例）
  - Kirchhoff-Love 不可伸长柱面卷曲运动学，纸面美渲染与硬件阴影投射 100% 顶点同步
  - 程序化棉浆纤维烘焙、清晨窗格投影（Dawn Gobo）、CNC 拉丝黄铜镇尺、手工寿山石印章与印泥盒、实木书桌微表面 PBR
  - 鼠标/触控交互波纹、印章与纸面点击反馈、弹簧阻尼运镜，以及三种后台可切换光影情绪（清晨暖阳 / 柔和阴天 / 日落金光）
- [ ] **Act 2 · 第二幕「星梦航线」（原型已接入，持续打磨中）**
  - 高度场光线步进海面、折纸船、礁屿灯塔群岛与多站点自动布局及 `fold` 真实折纸匹配剪辑转场
- [ ] **Act 3 · 第三幕「光影书房」（开发中 / 待启动）**
  - 书房空间、拱窗丁达尔光束、个人简介与每日一言交互
- [ ] **Act 4 · 第四幕「光学联络台」（开发中 / 待启动）**
  - 蓝宝石光学仪器台、联系方式交互与 `line` 转场
- [ ] **Act 5 · 第五幕「云海彼岸」& 声景打磨（开发中 / 待启动）**
  - 体积云海观景台、`daybreak` 转场、生成式 Web Audio 声景精细化与全片回归测试

---

## 核心技术栈与亮点

### 技术栈总览

| 模块 | 技术选型 |
| :--- | :--- |
| **前台 3D 引擎** | TypeScript 5.8、Vite 6、Three.js (`0.175`)、原生 WebGL 2（`THREE.GLSL3`） |
| **后台管理端 (`/admin`)** | React 19、TypeScript 5.8、Vite 6、Lucide Icons |
| **服务端与存储** | Node.js `>= 22.13`、Express 5、原生 `node:sqlite`、`subset-font`、`multer` |
| **质量门禁与自动化** | TypeScript 严格检查（前/后/服务端）、自研 GLSL 静态分析器（`tools/glsl_check.py`）、Playwright 自动化审片（`tools/shoot.mjs`） |

### 工程与图形学亮点

1. **电影级线性 HDR 光学后期管线（`frontend/src/engine/post-pipeline.ts`）**
   - 全流程 `RGBA16F` 场景线性空间渲染；
   - 6-Mip CoD:AW 13-Tap 下采样 / 9-Tap 帐篷上采样辉光（Jimenez 2014）；
   - 35mm 胶片红晕（Film Halation）、Troy Sobotka AgX 6 阶多项式色调映射、中间调胶片颗粒与 2-Hash TPDF 防色带抖动。
2. **高精度程序化几何与硬件软阴影（`geometry.ts` / `shadow-rig.ts` / `scene01-paper-origin.ts`）**
   - 严禁裸基础几何体：通过 `createChamferBoxGeo`、`createFiniteThicknessSheetGeo`、`createLatheProfileGeo` 等程序化构造带物理倒角高光与真实厚度的桌面器物；
   - 硬件 `sampler2DShadow` + 6-Tap Vogel Disk 软阴影，纸面变形与阴影着色器共用 `PAPER_DISPLACE_GLSL` 消除悬空与穿帮。
3. **双通道 WebGL 标题排版与零外链动态字体子集（`typography.ts` / `server/lib/font-subset.mjs`）**
   - 服务端在内容更新时基于自托管 `Noto Serif SC Light`（OFL 协议）实时裁剪 WOFF2 字体子集；
   - 前台通过 Web Worker 计算高精度覆盖率 + 精确欧氏距离场（EDT）双通道字形图集，兼顾宋体衬线锐度与着色器动效，同时保留 DOM 语义层保证无障碍与 SEO。
4. **面向桌面与移动端的渲染优化体系**
   - **三档自适应分级**：自动探测 WebGL 2 半浮点能力与设备性能，切换 `HIGH` / `LOW` / `STATIC` 模式；
   - **动态分辨率阶梯 & 显存记账**：内置 `1.0 / 0.84 / 0.70 / 0.58` 渲染比例自适应、全分辨率 RenderTarget 池化与 `GpuMemoryLedger` 显存统计；
   - **幕次懒加载 & 闲置降帧**：`ActLifecycleManager` 按需异步 `import()` 幕次模块并回收纹理/几何体，移动端无操作自动降帧控温；
   - **内置技术审片模式**：支持 `?mode=clay`、`?mode=normals`、`?scale=1`、`?perf=1`、`?cam=paperweight|seal|sketch|curl`、`?mood=default|overcast|golden`。

---

## 目录结构

```text
.
├── frontend/               # 前台实时 WebGL 2 电影引擎与场景
│   └── src/
│       ├── main.ts         # 引擎入口、交互/手势仲裁、HUD 与模式切换
│       ├── engine/         # 渲染核心（HDR后期、阴影、几何、字形图集、显存记账、分档、音频等）
│       ├── scenes/         # 多幕场景（scene01-paper-origin.ts、scene02-ocean-voyage.ts 等）
│       └── transitions/    # 幕间转场插件（dissolve.ts、fold.ts）
├── admin/                  # React 19 + Vite 内容治理后台（/admin）
├── server/                 # Node.js + Express 5 + node:sqlite 服务端、SSR 与字体子集服务
│   ├── assets/fonts/       # 自托管思源宋体（NotoSerifSC-Light.ttf + OFL.txt）
│   ├── lib/                # SSR 渲染、压缩、动态字体裁剪、参数校验
│   └── routes/             # 公开 API 与后台管理 API
├── shared/                 # 前后端共享 TypeScript 数据契约与灯塔 DNA 规则
├── tools/                  # GLSL 静态检查器、契约测试、迁移测试与自动化截图脚本
├── qa/shots/               # 自动化审片镜头清单配置
├── deploy/                 # Nginx / OpenResty 生产反代配置参考
├── Dockerfile              # 容器化构建文件
└── docker-compose.yml      # Docker Compose 部署示例
```

---

## 本地运行指南

### 环境要求

- **Node.js >= 22.13.0**（推荐使用 Node.js 22 LTS 或 24，服务端依赖内置 `node:sqlite`）
- 支持 **WebGL 2** 的现代浏览器（Chrome / Edge / Safari / Firefox）
- （可选）Python 3（用于运行 `npm run check:glsl` 着色器静态检查）

### 1. 安装依赖

本项目包含根目录服务端、`frontend/` 前台与 `admin/` 后台三个包，请分别安装依赖：

```bash
# 安装根目录服务端与工具依赖
npm install

# 安装前台 3D 引擎依赖
npm --prefix frontend install

# 安装管理后台依赖
npm --prefix admin install
```

### 2. 配置环境变量（可选）

```bash
cp .env.example .env
```

按需修改 `.env` 中的监听端口（默认 `3099`）与初始管理员账号密码（`INIT_ADMIN_USER` / `INIT_ADMIN_PASS`）。

### 3. 启动开发环境

**方式 A：快速全栈构建并启动服务（推荐预览完整 SSR + 3D + 后台）**

```bash
# 构建前台 3D 资源与管理后台到 dist/
npm run build

# 启动服务（支持热重载）
npm run dev
# 或生产模式启动
npm start
```

启动后访问：
- 前台 3D 个人主页：`http://127.0.0.1:3099/`
- 管理后台控制台：`http://127.0.0.1:3099/admin`

**方式 B：前后端联动热更新开发（调试 3D 场景与着色器）**

在独立终端中分别启动服务端与前台 Vite 开发服务器：

```bash
# 终端 1：启动后端 API 与数据库（端口 3099）
npm run dev

# 终端 2：启动前台 Vite 开发服务器（自动热更新）
npm run dev:frontend

# 终端 3（按需）：启动管理后台 Vite 开发服务器
npm run dev:admin
```

### 4. 质量检查与测试命令

```bash
# 一键运行全部检查（前台/后台/服务端 TS 类型检查 + GLSL 静态检查 + 数据契约测试 + 迁移测试）
npm run check

# 单独运行构建
npm run build
```

---

## 开源与安全提示

- 请勿将 `.env`、`data/`（SQLite 数据库与上传文件）及构建产物 `dist/` 提交至公共仓库（已在 `.gitignore` 中配置忽略）。
- 线上部署时请务必通过环境变量覆盖默认管理员密码，并在反向代理启用 HTTPS 后设置 `COOKIE_SECURE=true`。

## 字体与许可说明

- 仓库内置的 `server/assets/fonts/NotoSerifSC-Light.ttf` 遵循 **SIL Open Font License 1.1**（见 [server/assets/fonts/OFL.txt](server/assets/fonts/OFL.txt)）。
