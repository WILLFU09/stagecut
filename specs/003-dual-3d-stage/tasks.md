---
description: "M3 · 双屏 React Three Fiber 3D 导演台与首尾双帧导出可执行任务清单"
---

# 任务清单：M3 · 双屏 React Three Fiber 3D 导演台与首尾双帧导出

**Input**: 设计文档来自 `/specs/003-dual-3d-stage/`（`spec.md`、`plan.md`、`checklists/requirements.md`）

**Prerequisites**: M1 共享契约与几何预设（`src/shared/types.ts`、`src/shared/presets.ts` 中的 `ASPECT_SPECS`、`computeVerticalFovDeg`、`compute180DegreeRig`）及本地舞台布局/快照落盘路由（`/stage-layout`、`/blockout`）就绪

**Tests**: 依据项目宪章第五原则，通过 `npm.cmd run typecheck` 与 `npm.cmd run build` 零报错编译门禁，并结合演示工程验证双视口联动、180° 三机位与 `A ➔ B` 双帧偶数分辨率纯净 PNG 导出。

**Organization**: 任务按用户故事优先级（US1 ➔ US2 ➔ US3）分组，支持按故事独立验证与渐进集成。

## 任务格式说明

- **`[P]`**: 可并行执行（涉及不同文件且无未完成的前置依赖）
- **`[US1]` / `[US2]` / `[US3]`**: 对应 `spec.md` 中的三大核心用户故事
- 每项任务均标明精确的源码文件路径

---

## Phase 1: Setup（双语词条与接口封装准备）

**Purpose**: 补齐 3D 导演台专属双语字典与舞台布局/构图草图上传 API 调用封装

- [X] T001 在 `src/client/components/stage3d/stage3dI18n.ts`（配合 `src/client/i18n.ts` 语言上下文）中扩展 5 套房间白模预设、12 种关节木偶姿态、东西南北罗盘、180° 轴线告警、光学焦段 HUD 及 `A ➔ B` 双帧导出的中英双语词条
- [X] T002 [P] 在 `src/client/api.ts` 中校验并复用场次 `stage_layout.json` 读取/保存（`GET/PUT .../stage-layout`）与构图草图 base64 PNG 落盘保存（`POST /api/projects/:id/blockout`）强类型客户端方法

---

## Phase 2: Foundational（三维骨骼姿态、房间配置与几何纯函数底座）

**Purpose**: 构建双视口共用的 12 姿态关节角度映射表、5 套预设房间空间参数、越轴检测与离屏偶数像素截图工具

**⚠️ CRITICAL**: 本阶段完成后，左右双视口与三大用户故事组件方可并行构建

- [X] T003 在 `src/client/components/stage3d/poseRigging.ts` 中实现全身层级关节辅助函数、5 套 `RoomPresetId` 陈设合并去重函数、双演员重合退化保护的 180° 越轴有向距离判定函数、一键对视目标解算函数、首次打开未初始化场次的默认演员/机位生成函数，以及按 `ASPECT_SPECS` 目标偶数尺寸绘制纯净 PNG DataURL 的画布导出辅助函数

**Checkpoint**: 三维数学与骨骼配置底座就绪，开始分阶段实施用户故事

---

## Phase 3: User Story 1 - 左屏上帝视角 3D 沙盘、固定方位白模与 12 姿态木偶调度 (Priority: P1) 🎯 MVP

**Goal**: 交付带 N/E/S/W 罗盘方位锁的 5 套预设房间三维白模、支持 12 种电影姿态与头部偏航/俯仰视线控制的圣经角色关节木偶、左屏上帝视角拖拽交互及 `stage_layout.json` 读写闭环。

**Independent Test**: 打开 3D 导演台切换 5 套房间白模核验罗盘方位地标，添加圣经角色木偶并在沙盘地面拖拽走位、切换全部 12 种姿态、调节头部 Yaw/Pitch 观察视线射线变化，保存后刷新页面确认 `stage_layout.json` 完整还原。

### Implementation for User Story 1

- [X] T004 [P] [US1] 在 `src/client/components/stage3d/RoomWhitebox.tsx` 中实现 5 套固定方位 3D 房间白模程序化几何体组件（`interrogation_room`、`neon_cafe_booth`、`executive_office`、`rainy_bedroom`、`alleyway_corner`）、自定义 `StageFixture` 体块渲染及沙盘模式专属的 N/E/S/W 罗盘地标刻度环
- [X] T005 [P] [US1] 在 `src/client/components/stage3d/ArticulatedMannequin.tsx` 中实现基于角色 `heightCm` 与 `mannequinColor` 的可动关节木偶组件（驱动 `MANNEQUIN_POSES` 中的 12 种全身姿态、独立头部 `headYawDeg`/`headPitchDeg` 旋转、鼻子朝向体块，以及仅在左屏沙盘模式下显示的眼部视线辅助射线、脚底选中环与角色名铭牌）
- [X] T006 [P] [US1] 在 `src/client/components/stage3d/DualScreenStage3D.tsx` 左侧检查器中实现演员调度属性面板（支持从 `SeriesBible` 添加/移除同场角色、12 姿态网格按钮一键切换、位置 X/Z 与身体朝向微调、头部偏航 `-60°..+60°` 与俯仰 `-35°..+35°` 滑杆及“一键对视目标”按钮）
- [X] T007 [US1] 在 `src/client/components/stage3d/DualScreenStage3D.tsx` 与 `FallbackStage2D.tsx` 中实现左屏上帝视角 R3F `<Canvas>` 视口组件（集成 `OrbitControls`、`TransformControls` 平移/旋转交互、DPR 自适应钳制与无 WebGL 环境的 2D 顶视可拖拽降级画布）
- [X] T008 [US1] 在 `src/client/components/stage3d/DualScreenStage3D.tsx` 中搭建 3D 导演台顶层容器骨架，打通房间预设切换、首次空布局自动初始化及 `stage_layout.json` 保存/还原持久化链路

**Checkpoint**: User Story 1 完整可用，导演已可在左屏三维沙盘完成固定方位空间排演、12 姿态动作设计、视线校准与布局存盘

---

## Phase 4: User Story 2 - 180° 动作轴线可视化与一键正反打三机位生成 (Priority: P2)

**Goal**: 在左屏沙盘交付双人 180° 动作轴线、安全拍摄半区/越轴警告半区地面可视化、安全侧一键翻转及 `Master` / `OTS-A` / `OTS-B` 正反打三机位一键生成与越轴实时告警。

**Independent Test**: 在沙盘放置 2 名及以上演员，选择主轴角色对 A/B，验证地面 180° 轴线与安全/警告半区实时跟随演员移动，点击翻转安全侧与“一键生成正反打三机位”，确认 `Master`、`OTS-A`、`OTS-B` 准确生成在安全侧并渲染视锥体，手动将机位拉过轴线确认触发越轴警告。

### Implementation for User Story 2

- [X] T009 [P] [US2] 在 `src/client/components/stage3d/CameraFrustumGizmo.tsx` 中实现左屏专属摄影辅助图层（绘制双人主轴 180° 延长虚线轴、半透明安全半区与越轴警告半区地面扇区、青色 `Rig A` 与琥珀色 `Rig B` 视锥体线框、`A ➔ B` 运镜虚线箭头及越轴变色高亮）
- [X] T010 [US2] 在 `src/client/components/stage3d/DualScreenStage3D.tsx` 中实现机位调度控制栏的主轴角色对选择器（适配单人隐藏轴线与多人任选双主轴）、180° 辅助层开关、安全侧一键翻转按钮、调用 `compute180DegreeRig` 的一键生成 `Master (35mm)` / `OTS A->B (50mm)` / `OTS B->A (50mm)` 三机位按钮及预设机位快捷应用列表
- [X] T011 [US2] 将 `CameraFrustumGizmo` 与三机位控制栏集成至 `DualScreenStage3D.tsx`，实现三机位参数写入 `StageLayout.cameras` 与越轴状态实时计算

**Checkpoint**: User Stories 1 与 2 协同运行，左屏三维排演与防跳轴正反打三机位调度全部就绪

---

## Phase 5: User Story 3 - 右屏真实光学焦段监视器、安全框 HUD 与首尾双帧导出 (Priority: P3)

**Goal**: 交付锁定项目画幅的右屏 `16mm` / `35mm` / `50mm` / `85mm` 光学监视器、纯 DOM 构图安全框 HUD，以及单首帧 `Frame A` 与 `A ➔ B` 起止双帧插值预览和一键纯净 PNG 草图导出回填分镜闭环。

**Independent Test**: 在右屏切换四档焦段与三种画幅验证透视视场角与安全框 HUD 准确同步，将当前分镜设为 `A ➔ B` 起止双帧模式并分别锁定 `Rig A` 与 `Rig B`，点击预演运镜后执行一键双帧导出，核验生成的 PNG 文件尺寸严格符合偶数画幅规范、无任何 HUD/辅助线残留且已自动回填至该分镜。

### Implementation for User Story 3

- [X] T012 [P] [US3] 在 `src/client/components/stage3d/SafeFrameHud.tsx` 中实现与 WebGL 画布物理分离的纯 DOM 取景器 HUD 叠层（包含可开关的三分法九宫格、中心十字准星、90% 动作安全框、80% 字幕安全框、焦段/画幅分辨率徽章、当前 `Frame A` / `Frame B` 槽位标识及越轴告警条）
- [X] T013 [US3] 在 `src/client/components/stage3d/DualScreenStage3D.tsx`（`OpticalCameraDriver`）与 `FallbackStage2D.tsx`（`FallbackMonitor2D`）中实现右屏受控光学摄影机视口（启用 `preserveDrawingBuffer: true`、通过 `computeVerticalFovDeg` 驱动 `16/35/50/85mm` 真实透视、支持 `A ➔ B` 平滑插值预演，以及暴露强制单帧纯净渲染并截取偶数像素 PNG DataURL 的命令式句柄）
- [X] T014 [US3] 在 `src/client/components/stage3d/DualScreenStage3D.tsx` 右侧检查器中实现 `16/35/50/85mm` 光学焦段切换器、单首帧 `Single` 与 `A ➔ B` 起止双帧模式切换、`Frame A / Frame B` 槽位切换、`A ➔ B` 运镜预演按钮及一键导出单帧/双帧构图草图 PNG 按钮
- [X] T015 [US3] 在 `src/client/components/stage3d/DualScreenStage3D.tsx` 中完成左右双视口并排组装、导出 PNG 调用 `saveBlockoutApi`（`POST /api/projects/:id/blockout`）落盘并同步通过 `onUpdateShot` 回填当前分镜 `blockoutAPath` / `blockoutBPath` / `cameraRigA` / `cameraRigB` / `focalLengthMm`（顶层 `App.tsx` 路由接线由 Wave 2 集成阶段统一挂载）

**Checkpoint**: 双屏 3D 导演台全部三大用户故事开发与导出回填闭环完成

---

## Phase 6: Polish & Cross-Cutting Concerns（打磨与质量门禁）

**Purpose**: 优化双屏响应式布局、核显渲染表现并通过项目宪章强制静态门禁

- [X] T016 [P] 在 `src/client/components/stage3d/stage3d.css` 中完善双屏导演台左右分栏与窄窗口上下堆叠响应式网格、画幅锁定的右屏监视器外框、纯 CSS 九宫格安全框 HUD 叠层及 12 姿态按钮面板样式
- [X] T017 校验三种画幅（特别是 `2.39:1` 对应 `1434×600` 预览规格）导出 PNG 的偶数宽高合规性、双演员坐标重合防 `NaN` 保护、无 WebGL 环境 2D 降级画布导出以及中英双语即时切换完整性
- [X] T018 在仓库根目录运行 `npm.cmd run typecheck` 验证 `src/client/components/stage3d/` 严格 TypeScript 零报错
