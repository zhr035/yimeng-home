# 项目最高视觉与工程宪章（yimeng-home · 忆梦个人主页 zhr035.com）

> **最高指令（一票否决）**：本项目内**每一个物体、每一个构件、每一个表面、任何一处微小的细节**，都必须做到极度精美，无限逼近真实物理世界与实拍质感，达到 **4K 电影级实拍水准**。验收以 [DESIGN_PLAN_v2.md](./DESIGN_PLAN_v2.md) 第 1.3 节检查项与各幕验收清单为准。严禁任何低模玩具、塑料贴图、未倒角方块、廉价 AI 绘图、暗黑科幻土味或粗糙网页感。

## 1. 一票否决红线（Hard Red Lines）

1. **零塑料 / 零低模玩具**：
   - 严禁使用未倒角的基础几何体（裸 `BoxGeometry` / `CylinderGeometry` / `ConeGeometry` / `SphereGeometry` / `OctahedronGeometry`）作为任何主景或中景物体。
   - 任何金属、石材、木作、建筑构件必须具备真实物理倒角/圆角（`createChamferBoxGeo`、`createLatheProfileGeo`、多段 `ExtrudeGeometry` 倒角、多部件精密装配），并在掠射光下呈现出真实的边缘高光与接缝接触阴影（Contact AO）。
   - 严禁物体穿模（Interpenetration）、悬空漂浮、或桌面/水面穿帮；任何薄片/纸张/金属件必须有真实有限厚度或物理支撑。
2. **零 AI 绘图拼接 / 零粗糙网页覆盖**：
   - 全站 100% 采用实时 WebGL 2（`THREE.GLSL3`）程序化物理几何、SDF 光线步进与微表面 PBR 着色器，**严禁使用 AI 生成的静态位图/贴纸作为场景主体**。
   - 严禁在 3D 电影画幅上堆砌廉价的网页圆角胶囊按钮与厚重白底面板；标题级场景文字走 WebGL 双通道字形管线，长文与可交互文字用 DOM（见 [DESIGN_PLAN_v2.md](./DESIGN_PLAN_v2.md) 第 3.5 节）。
3. **4K 实拍光学物理标准与全端一视同仁（Desktop + Mobile）**：
   - 统一 `RGBA16F` 场景线性 HDR 渲染 + 6-Mip CoD:AW 13-Tap 辉光（Jimenez 2014）+ 35mm Film Halation 胶片红晕 + Troy Sobotka AgX 6 阶对数多项式色调映射 + 中间调胶片颗粒 + 2-Hash TPDF 防色带抖动。
   - **手机端绝不敷衍降级为粗糙网页**：必须为竖屏（`9:19.5`，含微信内置浏览器与 iOS Safari 安全区）设计独立的电影级运镜脚本、竖屏 WebGL 融画排版、触控手势体系与分级性能预算（通过半分辨率体积渲染、自适应波谱尺寸与闲置降帧兼顾 4K 级实拍质感与不发烫 60fps）。
   - 严守 `cinematic-3d-studio` 与 `~/.gemini/config/rules/3d-quality-gate.md`：所有 `dFdx`/`dFdy`/`fwidth` 提升至 `main()` 顶部、程序化条纹/网格全部 `fwidth`/`textureGrad` 抗闪烁滤波、硬件 `sampler2DShadow` 全程无分支、严禁在世界深度 TAA 下用曲面高折射罩包裹旋转体。
4. **全栈 CMS 100% 真实联动与合规红线**：
   - `/admin` 管理后台的每一项配置、开关、文本、站点、语录、日常、联系方式、友链与赞赏必须 100% 实时驱动前台 3D 电影世界，绝不允许出现“改了后台前台无效”的死字段。
   - 后台新增任意数量站点（1 → 30+）必须遵循 [DESIGN_PLAN_v2.md](./DESIGN_PLAN_v2.md) 第 4.2.1 节的确定性规则与屏幕空间防遮挡机制自动生成精工 3D 灯塔礁屿，绝不截断、绝不重叠、绝不压字。
   - 严格遵守公安联网备案合规：不展示《来时路》、裸 IP 端口、内网系统或公开留言投稿；首字节 SSR 直出 ICP 与公安备案信息。

## 2. 强制验收门禁

任何一幕或任何物体的代码提交，必须同时通过以下四项门禁方可交付：
1. `npm run check`（统一执行前台 `tsc --noEmit`、后台 `tsc -b`、服务端 `tsc --checkJs`、仓库内 `python tools/glsl_check.py --strict-warnings`、数据契约测试与迁移测试）：**0 报错、0 警告**。
2. `npm run build`（前端 + 后台 TypeScript 严格检查与打包）：**0 错误**。
3. 实机 Chrome WebGL 2（`1440×810` 与 `390×844`）逐幕逐物体审片：截取 **白模（Clay）、法线（Normals）、成片（Beauty）** 及关键构件微距特写、转场中帧与多站点压力测试（2 / 5 / 8 站），**0 控制台报错、0 视觉瑕疵**。
4. 前后台联动 E2E 验证：修改后台数据与开关后，实机断言前台 3D 画面与 SSR 100% 同步更新。

完整五幕分镜、逐物体实拍精度标准、灯塔群岛规则与工程路线详见：[DESIGN_PLAN_v2.md](./DESIGN_PLAN_v2.md)（原愿景参考保留于 [DESIGN_PLAN.md](./DESIGN_PLAN.md)）。
