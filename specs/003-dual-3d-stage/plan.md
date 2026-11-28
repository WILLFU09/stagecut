# 实施计划：M3 · 双屏 React Three Fiber 3D 导演台与首尾双帧导出

**Branch**: `003-dual-3d-stage` | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md)

**Input**: 功能规格说明 `/specs/003-dual-3d-stage/spec.md`

## 概要

本计划负责落地 StageCut 第三里程碑（M3）的双屏三维空间导演台与首尾双帧构图草图导出管线：
1. **左屏上帝视角三维沙盘（`SandboxViewport`）**：基于 `React 18` + `@react-three/fiber` v8 + `@react-three/drei` v9 + `Three.js` `0.169`，采用 100% 纯程序化低多边形白模几何体构建 5 套带 N/E/S/W 罗盘方位锁的预设房间（`RoomWhiteboxScene`）与 12 种电影姿态可动关节木偶（`ArticulatedMannequin`），支持地面射线投射（Raycasting）拖拽走位、身体旋转、头部偏航/俯仰视线激光辅助及本地 `stage_layout.json` 读写。
2. **180° 动作轴线与一键正反打三机位生成器（`LineOfActionOverlay` + `CameraRigBar`）**：调用并可视化 `src/shared/presets.ts` 中的 `compute180DegreeRig(actorA, actorB, safeSideSign)`（内置双演员重合退化保护），在沙盘地面实时绘制 180° 轴线、安全半区与越轴警告半区，一键生成 `Master` / `OTS-A` / `OTS-B` 三机位及其三维视锥体辅助框，并对越轴机位给出实时视觉告警。
3. **右屏真实光学焦段监视器与纯净双帧导出（`LensMonitorViewport` + `SafeFrameHud`）**：通过 `computeVerticalFovDeg(focalMm, aspectNum)` 精确模拟 `16mm` / `35mm` / `50mm` / `85mm` 电影定焦透视，使用纯 DOM 叠层实现可开关的安全框 HUD（物理隔离于 WebGL 帧缓冲之外）；支持单首帧 `Frame A` 与 `A ➔ B` 起止双帧插值预览及一键离屏纯净截图（自动剔除辅助线/选中环，按 `ASPECT_SPECS` 偶数分辨率缩放输出 base64 PNG 写入 `POST /api/projects/:id/blockout` 并回填 `storyboard.json`）。

## 技术上下文

**Language/Version**: TypeScript `^5.7.2`（严格启用 `"strict": true`，零无保护 `any`）

**Primary Dependencies**: `react` (`^18.3.1`), `react-dom` (`^18.3.1`), `three` (`^0.169.0`), `@react-three/fiber` (`^8.17.10`), `@react-three/drei` (`^9.114.3`), `lucide-react` (`^0.468.0`), Vite `^6.0.5`

**Storage**: 本地文件系统明文 JSON（`projects/<projectId>/episodes/<epId>/scenes/<scId>/stage_layout.json` 与 `storyboard.json`，均携带 `schemaVersion: 1`）以及导出的 PNG 构图草图文件（由 `POST /api/projects/:id/blockout` 落盘并通过同源 `/media/...` 提供访问）

**Testing**: `npm.cmd run typecheck` + `npm.cmd run build` 强制门禁，结合内置演示工程《霓虹雨夜：第零号审讯》验证 5 套白模切换、12 姿态驱动、180° 三机位计算与 `A ➔ B` 双帧 PNG 偶数尺寸纯净导出

**Target Platform**: Windows / macOS / Linux 本地桌面现代浏览器（同源单端口服务保障 WebGL `toDataURL` 零跨域污染；全面兼容 Tier 0 核显轻薄本）

**Project Type**: 本地优先全栈单端口 Web 工作站（双 WebGL 视口三维交互子系统）

**Performance Goals**: 双视口常规交互稳态 `60fps`（Tier 0 核显笔记本保底 `>= 30fps`）；单帧或 `A ➔ B` 双帧 PNG 渲染导出并写入本地磁盘全程 `< 500ms`

**Constraints**: 100% Clean-Room `MIT` 自研程序化三维几何体（零外部 `.glb` 联网请求、零第三方版权模型风险）；`dpr={[1, 1.5]}` 自适应钳制防核显显存爆满；导出 PNG 宽高严格对齐 `ASPECT_SPECS` 偶数尺寸（如 `2.39:1` 预览规格 `1434×600`）；原生 `简体中文 / English` 双语支持

**Scale/Scope**: 约 10 个高内聚三维视图、控制面板与空间几何纯函数模块，全部收敛在 `src/client/components/stage3d/` 目录下

## Constitution Check

*门禁核查：依据 `.specify/memory/constitution.md` v1.0.0 逐条校验，全部通过。*

| 宪章原则 | 核查结果 | 本计划合规保障措施 |
| :--- | :--- | :--- |
| **I. 本地优先与零外部付费 API 依赖** | PASS | 5 套房间白模与 12 姿态关节木偶全部采用纯本地 Three.js 程序化几何体实时生成，舞台布局存为本地 `stage_layout.json`，快照通过同源接口写入本地磁盘，无需任何云端资产服务或商业 API。 |
| **II. 全栈严格 TypeScript 类型安全** | PASS | 严密复用 `src/shared/types.ts` 与 `src/shared/presets.ts` 中的 `StageLayout`、`StageActorState`、`StageCameraRig`、`RoomPresetId`、`MannequinPoseId` 与 `@types/three` 强类型定义，杜绝 `any`。 |
| **III. 资产与分镜 JSON 契约清晰且向后兼容** | PASS | `stage_layout.json` 持久化携带 `schemaVersion: 1`，读取时经 `normalizeStageLayout` 自动补齐缺省值；导出的 `blockoutAPath` / `blockoutBPath` 一律采用相对于项目根目录的规范化路径回填至 `ShotItem`。 |
| **IV. 硬件自动探测降级与 Tier 0 完整可用** | PASS | 采用低多边形无重度阴影贴图的轻量级材质与受控 DPR（Tier 0 自动限制 DPR 上限为 `1.25`），保证无独显核显轻薄本流畅运行双视口排演与 `A ➔ B` 双帧截图闭环。 |
| **V. 类型检查与构建门禁必过（不可妥协）** | PASS | 收尾阶段强制通过 `npm.cmd run typecheck` 与 `npm.cmd run build`（退出码 `0`），重点校验 R3F JSX IntrinsicElements 与 Three.js `0.169` 类型兼容。 |
| **技术栈、开源合规与双语/画幅约束** | PASS | 严格锁定 `React 18` + `@react-three/fiber` v8 + `@react-three/drei` v9；纯 DOM `SafeFrameHud` 确保导出画面纯净；`ASPECT_SPECS` 保障三种画幅偶数宽高；全量词条接入 `i18n.ts`。 |

## 项目结构

### 本文档套件目录 (`specs/003-dual-3d-stage/`)

```text
specs/003-dual-3d-stage/
├── spec.md                     # 功能规格说明（双屏导演台用户故事、需求、实体、可度量标准）
├── checklists/
│   └── requirements.md         # 已核验通过的规格质量检查单
├── plan.md                     # 实施计划与三维架构设计（本文件）
└── tasks.md                    # 按依赖排序的可执行任务拆解清单
```

### 源码目录结构（仓库根目录）

```text
src/
├── shared/
│   ├── types.ts                # 复用 M1 统一契约：StageLayout, StageActorState, StageFixture, StageCameraRig, ShotItem
│   └── presets.ts              # 复用 M1 光学与几何算法：ASPECT_SPECS, ROOM_PRESETS, MANNEQUIN_POSES, computeVerticalFovDeg, compute180DegreeRig
├── client/
│   ├── api.ts                  # 调用 stage-layout 读写、blockout PNG 保存与 storyboard 回填接口封装
│   ├── i18n.ts                 # 扩展 5 套房间预设、12 种姿态、180° 轴线、焦段监视器与双帧导出的中英双语词条
│   ├── App.tsx                 # 挂载 DualStageDirectorView 并承接从 M2 分镜卡/精修舱传入的目标场次与镜头上下文
│   └── components/
│       └── stage3d/
│           ├── DualStageDirectorView.tsx # 双屏 3D 导演台顶层容器（编排左右双视口、顶栏场景/布局保存、底栏机位与双帧导出工作流）
│           ├── SandboxViewport.tsx       # 左屏上帝视角 R3F Canvas（OrbitControls、地面水平射线拖拽平面、N/E/S/W 罗盘地标）
│           ├── RoomWhiteboxScene.tsx     # 5 套固定方位预设 3D 房间白模与自定义 StageFixture 程序化几何体组件（双视口复用）
│           ├── ArticulatedMannequin.tsx  # 12 姿态程序化关节木偶组件（躯干/四肢层级骨骼组、身高缩放、头部 Yaw/Pitch 与可选视线激光）
│           ├── LineOfActionOverlay.tsx   # 左屏专属辅助图层（180° 动作轴线、安全/越轴半区着色地面、Master/OTS-A/OTS-B 视锥体线框）
│           ├── LensMonitorViewport.tsx   # 右屏光学焦段 R3F Canvas（16/35/50/85mm PerspectiveCamera、A➔B 运镜插值预演、纯净帧截图器）
│           ├── SafeFrameHud.tsx          # 右屏纯 HTML/CSS 构图安全框叠层（九宫格、中心准星、安全框、焦段/画幅/越轴告警，不污染 WebGL 像素）
│           ├── ActorPoseInspector.tsx    # 演员控制侧栏/底栏（圣经角色上场/下场、12 姿态选择器、坐标朝向与头部偏航/俯仰滑杆）
│           ├── CameraRigBar.tsx          # 摄影机与导出控制栏（主轴角色对选择、翻转安全侧、一键三机位、焦段切换、A➔B 双帧模式与一键导出 PNG）
│           └── poseRigging.ts            # 纯函数工具：12 姿态各关节欧拉角字典、5 套房间几何尺寸配置、越轴数学判定、等比偶数像素离屏缩放截图器
└── server/
    └── index.ts                # 复用 M1 已暴露的 /stage-layout 与 /blockout (base64 PNG 落盘) 接口
```

**Structure Decision**: 将所有三维渲染与交互组件完整内聚于 `src/client/components/stage3d/` 目录中；其中 `RoomWhiteboxScene.tsx` 与 `ArticulatedMannequin.tsx` 设计为纯声明式三维场景子树，由左屏 `SandboxViewport.tsx`（挂载 `LineOfActionOverlay`、视线辅助线与选中高亮环）和右屏 `LensMonitorViewport.tsx`（传入 `cleanCaptureMode` 隐藏全部辅助线）共享同一份 React 状态数据源，从而以极低复杂度天然保证“左屏排演实时驱动右屏取景，且右屏导出的 PNG 草图 100% 纯净无辅助线伪影”。

## 核心三维技术与防坑设计

1. **纯净无伪影 PNG 快照捕获机制**：
   - 右屏 `LensMonitorViewport.tsx` 的 `<Canvas gl={{ preserveDrawingBuffer: true, antialias: true }}>` 仅渲染 `RoomWhiteboxScene` 与关闭了视线射线/地面光环的 `ArticulatedMannequin`；九宫格与焦段文字全部位于 Canvas 外部的 `SafeFrameHud.tsx` DOM 层。
   - 当导出 `A ➔ B` 起止双帧时，控制器先将右屏受控相机同步至 `cameraRigA` 参数并强制执行一次 `gl.render(scene, camera)`，随后将 `gl.domElement` 绘制到目标分辨率为 `ASPECT_SPECS[aspectRatio].previewWidth × previewHeight`（严格偶数且被 4 整除）的离屏 2D `<canvas>` 生成标准 PNG DataURL；紧接着切至 `cameraRigB` 同步渲染第二帧，彻底杜绝异步帧未刷新导致的“AB 两帧截成同一张图”或“截出黑屏空帧”缺陷。
2. **180° 轴线几何判定与退化保护**：
   - 设主轴演员平面向量 $\vec{v} = (x_B - x_A, z_B - z_A)$。当 $|\vec{v}| < 0.3\text{m}$ 时自动回退采用单位向量 $(1, 0)$ 计算安全侧法向量 $\vec{n} = \text{safeSideSign} \cdot (-v_z, v_x) / |\vec{v}|$。
   - 任意摄影机 $C$ 相对演员中点 $M$ 的有向侧值 $s = (C_x - M_x) n_x + (C_z - M_z) n_z$：当 $s < -0.05$ 时立即判定为越过 180° 轴线，在左屏视锥体与右屏 `SafeFrameHud` 点亮越轴告警徽章。
3. **Tier 0 核显友好型渲染预算**：
   - 根据 `/api/hardware` 返回的 `HardwareTier`，在 `tier0` 设备上自动将双视口 `dpr` 限制为 `[1, 1.25]` 并采用轻量级半球光 + 平行光（无高开销实时软阴影贴图），确保核显笔记本同时驱动左右两个 WebGL 上下文依然顺滑流畅。

## 复杂度跟踪

> 本计划严格遵循项目宪章全部要求，无任何违规豁免项。

| 违规项 | 必要性说明 | 拒绝更简方案的原因 |
| :--- | :--- | :--- |
| 无 | 不适用 | 使用纯程序化 Three.js 基础几何体组装房间白模与 12 姿态关节木偶，比加载外部 `.glb` 骨骼蒙皮资产更轻量、零加载延迟且 100% 规避版权与路径问题 |
