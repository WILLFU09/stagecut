---
description: "M2 · 分镜主看板、底部多轨预览时间轴与单镜候选对比槽可执行任务清单"
---

# 任务清单：M2 · 分镜主看板、底部多轨预览时间轴与单镜候选对比槽

**Input**: 设计文档来自 `/specs/002-storyboard-timeline/`（`spec.md`、`plan.md`、`checklists/requirements.md`）

**Prerequisites**: M1 基础共享类型契约（`src/shared/types.ts`、`src/shared/presets.ts`）、本地存储路由（`src/server/index.ts`）与基础弹窗/双语设施（`src/client/components/ModalDialog.tsx`、`src/client/i18n.ts`）就绪

**Tests**: 依据项目宪章第五原则，通过全量严格 TypeScript 类型检查（`npm.cmd run typecheck`）与生产打包验证（`npm.cmd run build`）及演示工程端到端验收保障交付质量。

**Organization**: 任务按用户故事优先级（US1 ➔ US2 ➔ US3）分组编排，确保每个阶段均可独立验证与增量交付。

## 任务格式说明

- **`[P]`**: 可并行执行（涉及不同源码文件且无未完成的前置阻塞依赖）
- **`[US1]` / `[US2]` / `[US3]`**: 对应 `spec.md` 中的三大核心用户故事
- 每项任务均指明精确的目标源码文件路径

---

## Phase 1: Setup（目录与双语词条准备）

**Purpose**: 建立 M2 模块目录骨架并补齐中英双语界面字典与前端 API 辅助方法

- [ ] T001 扩展分镜看板、四轨时间轴、候选对比槽与提示词复制所需的中英双语词条于 `src/client/i18n.ts`
- [ ] T002 [P] 校验并补齐分镜保存、媒体拖拽上传与批量任务队列追加的前端强类型请求封装于 `src/client/api.ts`

---

## Phase 2: Foundational（纯函数核心逻辑基础层）

**Purpose**: 完成所有用户故事共用的纯函数算法模块（提示词拼装、媒体文件校验、时间轴时间码切片计算）

**⚠️ CRITICAL**: 完成本阶段后，US1、US2、US3 的界面组件即可并行推进

- [ ] T003 [P] 在 `src/client/components/storyboard/promptBuilder.ts` 中实现融合 `SeriesBible`（角色骨相、选定服装子卡 `variantMap`、场景固定方位光影、关键道具锚点及起止双帧模式）的 `Veo 3.1` 提示词拼装函数、拖拽媒体格式校验函数（拦截 `.crdownload`/`.part` 及非法扩展名）与去重队列工单构造函数
- [ ] T004 [P] 在 `src/client/components/timeline/timelineMath.ts` 中实现基于有序分镜列表推导 `V1`/`A1`/`A2`/`S1` 四轨累计时间区间（`startSec`/`endSec`）、播放头二分/线性命中检索、时长边界钳制（`0.5s`–`30.0s`）与标准时间码格式化纯函数

**Checkpoint**: 提示词生成与时间轴数学模型就绪，开始分阶段构建用户故事视图

---

## Phase 3: User Story 1 - 三级结构化分镜主看板、拖拽回填与批量派单调度 (Priority: P1) 🎯 MVP

**Goal**: 交付按“分集 ➔ 场次 ➔ 镜头”组织的分镜看板，支持 `9:16` / `16:9` / `2.39:1` 画幅锁定预览、拖拽本地图片/视频秒级回填激活、批量筛选勾选派发 `agent_queue.json` 工单及一键复制 `Veo 3.1` 提示词。

**Independent Test**: 打开演示分集，验证三种画幅下分镜卡片比例无拉伸变形，勾选缺失资产镜头成功写入工单队列，点击复制提示词获得完整圣经上下文文本，拖入本地 `.png` 与 `.mp4` 文件即刻完成上传入库并刷新卡片画面。

### Implementation for User Story 1

- [ ] T005 [P] [US1] 在 `src/client/components/storyboard/BatchActionToolbar.tsx` 中实现分集标题/总时长概览、画幅锁定规格徽章、多维度快捷筛选器（全选、清空、缺首帧、缺视频、缺配音）与批量派发工单工具栏
- [ ] T006 [P] [US1] 在 `src/client/components/storyboard/ShotCard.tsx` 中实现严格遵循 `ASPECT_SPECS` 画幅比例锁定的单镜卡片组件（含视频/首帧/3D草图优先级渲染、拖拽悬停高亮与释放上传回填、一键复制 `Veo 3.1` 提示词按钮、景别焦段角标及勾选状态）
- [ ] T007 [US1] 在 `src/client/components/storyboard/SceneSection.tsx` 中实现场次分组折叠面板组件（展示绑定场景及 3D 房间白模预设信息、场次内增删复制与前后移动镜头排序、场次级全选以及“进入 3D 导演台”联动按钮，依赖 T006）
- [ ] T008 [US1] 在 `src/client/components/storyboard/StoryboardWorkspace.tsx` 中搭建 M2 主工作区编排容器，打通场次/镜头 CRUD 持久化、拖拽上传入库状态更新与批量派单通知反馈（依赖 T003, T005, T007）

**Checkpoint**: User Story 1 完整可用，导演已可独立使用三级分镜看板完成排镜、复制提示词、批量派单与拖拽回填闭环

---

## Phase 4: User Story 2 - 底部四轨联动预览时间轴与顺序连播裁剪 (Priority: P2)

**Goal**: 在看板底部交付 `V1` 主画面、`A1` 对白干声、`A2` 纯净环境音与 `S1` 台词字幕四轨同步预览时间轴，支持混合媒体跨镜头连播、环境音自动闪避混音与单镜时长拖拽微调。

**Independent Test**: 展开底部时间轴点击连播，确认含视频镜头与纯首帧静态镜头无缝顺序过渡，`A1` 对白与 `A2` 环境音同步发声且对白期间环境音自动压低，`S1` 字幕按说话人准确叠层，拖拽 `V1` 片段右边缘调整时长后全集时间码即时重算并保存。

### Implementation for User Story 2

- [ ] T009 [P] [US2] 在 `src/client/components/timeline/TimelineMonitor.tsx` 中实现画幅锁定的连播预览监视窗与播放传输控制栏（播放/暂停/首尾镜跳转、跨镜头视频与静态帧无缝切换、超出视频自然时长保持尾帧、`A1`/`A2` 音频同步与自动闪避控制、`S1` 实时字幕安全区叠层）
- [ ] T010 [P] [US2] 在 `src/client/components/timeline/TimelineTrackRow.tsx` 中实现四轨横向片段行与时间标尺交互组件（支持点击/拖拽标尺 Scrubbing 定位、轨道静音/显隐独立开关，以及拖拽 `V1` 镜头块右边缘实时裁剪调整 `durationSec`）
- [ ] T011 [US2] 在 `src/client/components/timeline/MultiTrackTimeline.tsx` 中整合主时钟 `requestAnimationFrame` 调度器、时间轴横向缩放滑杆、面板折叠控制以及 `TimelineMonitor` 与四条 `TimelineTrackRow` 的联动同步（依赖 T004, T009, T010）
- [ ] T012 [US2] 在 `src/client/components/storyboard/StoryboardWorkspace.tsx` 中接入 `MultiTrackTimeline` 组件，实现看板当前选中镜头与时间轴播放头双向定位联动及时长修改自动持久化（依赖 T008, T011）

**Checkpoint**: User Stories 1 与 2 协同运行，看板编排与底部四轨音画连播粗剪闭环打通

---

## Phase 5: User Story 3 - 单镜精修舱与多版本候选对比槽 (Priority: P3)

**Goal**: 交付单镜精修舱模态弹窗，支持全维度分镜参数精修、单首帧 / `A ➔ B` 起止双帧插值模式切换，以及 `Keyframe A`、`Keyframe B`、`Video Take` 多版本候选槽的并排对比、一键激活选用与废片清理。

**Independent Test**: 点击任一分镜卡片打开单镜精修舱，切换角色造型子卡并验证提示词联动重生，在候选槽中上传多个首帧与视频版本、开启双版本并排对比并切换激活版本，确认看板卡片与底部时间轴画面同步更新且历史版本保留完好。

### Implementation for User Story 3

- [ ] T013 [P] [US3] 在 `src/client/components/storyboard/CandidateSlotStrip.tsx` 中实现通用多版本媒体候选对比槽组件（支持 `Keyframe A`、`Keyframe B`、`Video Take` 三种模式、缩略列表展示、双候选并排对比视图、一键设为当前激活版本、拖拽/点击上传新候选及安全移除候选并自动回退激活指针）
- [ ] T014 [US3] 在 `src/client/components/storyboard/ShotRefinementModal.tsx` 中基于 `ModalDialog.tsx` 实现单镜精修舱弹窗（涵盖景别/焦段/`single` 与 `start_end` 双帧模式切换、出场角色及 `variantMap` 造型子卡选择器、场景与关键道具绑定、动作/运镜/台词编辑、`Veo 3.1` 提示词实时重算、3D 构图草图预览及三组 `CandidateSlotStrip` 挂载，依赖 T003, T013）
- [ ] T015 [US3] 将 `ShotRefinementModal` 集成至 `src/client/components/storyboard/StoryboardWorkspace.tsx` 与 `src/client/App.tsx`，打通点击卡片/双击时间轴打开精修舱、精修舱内一键跳转当前场次 3D 导演台以及 WebSocket 文件热更新后的当前打开镜头实时同步（依赖 T012, T014）

**Checkpoint**: 全部三大用户故事均独立可用且无缝衔接

---

## Phase 6: Polish & Cross-Cutting Concerns（打磨与质量门禁）

**Purpose**: 完善跨画幅边界显示、响应式样式细节并通过项目宪章强制门禁验证

- [ ] T016 [P] 在 `src/client/styles/global.css` 中补充看板画幅自适应容器（`aspect-ratio` + Letterbox/Pillarbox 内嵌防裁切）、拖拽悬停态视觉反馈、四轨时间轴轨道配色及精修舱双栏对比布局样式
- [ ] T017 全面核查中英双语切换完整性、空场次/未绑定圣经资产降级提示与错误拦截通知
- [ ] T018 在仓库根目录执行 `npm.cmd run typecheck` 与 `npm.cmd run build`，确保零类型错误、零未使用悬空引用且退出码均为 `0`

---

## 依赖关系与执行顺序

### 阶段依赖

- **Setup (Phase 1)**: 无前置阻塞，立即开始
- **Foundational (Phase 2)**: 依赖 Phase 1 中的类型与接口准备，完成后解锁全部用户故事阶段
- **User Stories (Phase 3–5)**: 均构建于 Phase 2 纯函数基础之上
  - US1（分镜主看板）为 MVP 主骨架，优先完成 `StoryboardWorkspace.tsx`
  - US2（四轨时间轴）的子组件（T009, T010, T011）与 US3（单镜精修舱）的子组件（T013, T014）互不占用相同文件，可并行开发后再统一挂载至 `StoryboardWorkspace.tsx`
- **Polish (Phase 6)**: 在全部用户故事集成完毕后执行样式精修与编译构建门禁

### 用户故事间依赖说明

- **User Story 1 (P1)**: 仅依赖 Phase 1–2，完全独立可测
- **User Story 2 (P2)**: 时间轴组件本身仅依赖 `Storyboard` 数据契约与 `timelineMath.ts`，通过标准回调与 US1 工作区双向同步
- **User Story 3 (P3)**: 精修舱弹窗与候选槽组件独立封装，通过 `ShotItem` 更新回调驱动看板与时间轴即时刷新

### 并行执行示例

```powershell
# Phase 2 纯函数模块并行开发：
# 任务 A: src/client/components/storyboard/promptBuilder.ts (T003)
# 任务 B: src/client/components/timeline/timelineMath.ts (T004)

# Phase 3–5 独立视图组件并行开发：
# 任务 A: src/client/components/storyboard/ShotCard.tsx (T006)
# 任务 B: src/client/components/timeline/TimelineMonitor.tsx (T009)
# 任务 C: src/client/components/storyboard/CandidateSlotStrip.tsx (T013)
```

---

## 实施策略

### MVP 优先（先交付 User Story 1）

1. 完成 Phase 1 双语与 API 封装 + Phase 2 提示词与时间计算纯函数
2. 完成 Phase 3 三级分镜看板、画幅锁定、拖拽入库与批量派单
3. 独立验证看板 CRUD 与拖拽媒体回填闭环

### 增量演进交付

1. 在 MVP 看板底部接入 Phase 4 四轨时间轴，验证跨镜头音画字幕同步连播与时长裁剪
2. 接入 Phase 5 单镜精修舱与多版本候选对比槽，闭合抽卡选片工作流
3. 完成 Phase 6 样式精修并通过 `npm.cmd run typecheck` 与 `npm.cmd run build` 强制门禁
