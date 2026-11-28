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

- [X] T001 扩展分镜看板、四轨时间轴、候选对比槽与提示词复制所需的中英双语词条于 `src/client/components/storyboard/m2I18n.ts`（基于 `src/client/i18n.ts` 的 `useI18n().lang`）
- [X] T002 [P] 校验并补齐吸片焦点锁定（`/api/ingest/focus`）、TTS 配音与音轨分轨的前端强类型请求封装于 `src/client/components/storyboard/m2Api.ts`（复用 `src/client/api.ts` 分镜保存、上传与队列封装）

---

## Phase 2: Foundational（纯函数核心逻辑基础层）

**Purpose**: 完成所有用户故事共用的纯函数算法模块（提示词拼装、媒体文件校验、时间轴时间码切片计算）

**⚠️ CRITICAL**: 完成本阶段后，US1、US2、US3 的界面组件即可并行推进

- [X] T003 [P] 在 `src/client/components/storyboard/promptBuilder.ts` 中实现融合 `SeriesBible`（角色骨相、选定服装子卡 `variantMap`、场景固定方位光影、关键道具锚点及起止双帧模式）的 `Veo 3.1` 提示词拼装函数、拖拽媒体格式校验函数（拦截 `.crdownload`/`.part` 及非法扩展名）、防穿帮本地预检与去重队列工单构造函数
- [X] T004 [P] 在 `src/client/components/timeline/timelineMath.ts` 中实现基于有序分镜列表推导 `V1`/`A1`/`A2`/`S1` 四轨累计时间区间（`startSec`/`endSec`）、播放头二分检索、时长边界钳制（`0.5s`–`30.0s`）与标准 SMPTE 时间码格式化纯函数

**Checkpoint**: 提示词生成与时间轴数学模型就绪，开始分阶段构建用户故事视图

---

## Phase 3: User Story 1 - 三级结构化分镜主看板、拖拽回填与批量派单调度 (Priority: P1) 🎯 MVP

**Goal**: 交付按“分集 ➔ 场次 ➔ 镜头”组织的分镜看板，支持 `9:16` / `16:9` / `2.39:1` 画幅锁定预览、拖拽本地图片/视频秒级回填激活、批量筛选勾选派发 `agent_queue.json` 工单及一键复制 `Veo 3.1` 提示词并锁定下载夹吸片焦点。

**Independent Test**: 打开演示分集，验证三种画幅下分镜卡片比例无拉伸变形，勾选缺失资产镜头成功写入工单队列，点击复制提示词获得完整圣经上下文文本，拖入本地 `.png` 与 `.mp4` 文件即刻完成上传入库并刷新卡片画面。

### Implementation for User Story 1

- [X] T005 [P] [US1] 在 `src/client/components/storyboard/StoryboardView.tsx` 中实现左侧分集/场次导航树、多维度快捷筛选器（全部、缺首帧、缺视频、缺配音、穿帮告警）、全选控制与批量派发工单工具栏
- [X] T006 [P] [US1] 在 `src/client/components/storyboard/ShotCard.tsx` 中实现严格遵循 `ASPECT_SPECS` 画幅比例锁定的单镜卡片组件（含视频/首帧/3D草图优先级渲染、`A ➔ B` 双帧徽章、防穿帮状态徽章、行内说话人与台词编辑、拖拽释放上传回填与 `Shoot in Flow` 一键复制吸片按钮）
- [X] T007 [US1] 在 `src/client/components/storyboard/StoryboardView.tsx` 中实现场次分组区块与新建/编辑/删除场次模态框（展示绑定场景及 3D 房间白模预设信息、场次内增删复制与前后移动镜头排序、场次级全选以及“进入 3D 导演台”联动按钮，依赖 T006）
- [X] T008 [US1] 在 `src/client/components/storyboard/StoryboardView.tsx` 中打通场次/镜头 CRUD 持久化、拖拽上传入库状态更新、`POST /api/ingest/focus` 焦点高亮与批量派单通知反馈（依赖 T003, T005, T007）

**Checkpoint**: User Story 1 完整可用，导演已可独立使用三级分镜看板完成排镜、复制提示词、批量派单与拖拽回填闭环

---

## Phase 4: User Story 2 - 底部四轨联动预览时间轴与顺序连播裁剪 (Priority: P2)

**Goal**: 在看板底部交付 `V1` 主画面、`A1` 对白干声、`A2` 纯净环境音与 `S1` 台词字幕四轨同步预览时间轴，支持混合媒体跨镜头连播、环境音自动闪避混音与单镜时长拖拽微调。

**Independent Test**: 展开底部时间轴点击连播，确认含视频镜头与纯首帧静态镜头无缝顺序过渡，`A1` 对白与 `A2` 环境音同步发声且对白期间环境音自动压低，`S1` 字幕按说话人准确叠层，拖拽 `V1` 片段右边缘调整时长后全集时间码即时重算并保存。

### Implementation for User Story 2

- [X] T009 [P] [US2] 在 `src/client/components/timeline/TimelineDock.tsx` 中实现画幅锁定的连播预览监视窗与播放传输控制栏（播放/暂停/首尾镜跳转、跨镜头视频与静态帧无缝切换、超出视频自然时长保持尾帧、`A1`/`A2` 音频同步与自动闪避控制、`S1` 实时字幕安全区叠层）
- [X] T010 [P] [US2] 在 `src/client/components/timeline/TimelineDock.tsx` 中实现四轨横向片段行与时间标尺交互（支持点击/拖拽标尺 Scrubbing 定位、轨道静音/显隐独立开关、点击镜头跳转及拖拽 `V1` 镜头块右边缘实时裁剪调整 `durationSec`）
- [X] T011 [US2] 在 `src/client/components/timeline/TimelineDock.tsx` 中整合主时钟 `requestAnimationFrame` 调度器、`00:00:00:00` SMPTE 时间码、时间轴横向缩放滑杆、面板折叠控制及 `+/- 0.5s` 时长微调（依赖 T004, T009, T010）
- [X] T012 [US2] 导出标准 `TimelineDock` 受控/非受控兼容接口，支持看板选中镜头与时间轴播放头双向定位联动及时长修改自动持久化（依赖 T008, T011）

**Checkpoint**: User Stories 1 与 2 协同运行，看板编排与底部四轨音画连播粗剪闭环打通

---

## Phase 5: User Story 3 - 单镜精修舱与多版本候选对比槽 (Priority: P3)

**Goal**: 交付单镜精修舱模态弹窗，支持全维度分镜参数精修、单首帧 / `A ➔ B` 起止双帧插值模式切换、`renderStage3D` 可插拔 3D 导演台挂载、配音分轨审片检查器，以及 `Keyframe A`、`Keyframe B`、`Video Take` 多版本候选槽的并排对比、一键激活选用与废片清理。

**Independent Test**: 点击任一分镜卡片打开单镜精修舱，切换角色造型子卡并验证提示词联动重生，在候选槽中上传多个首帧与视频版本、开启双版本并排对比并切换激活版本，确认看板卡片与底部时间轴画面同步更新且历史版本保留完好。

### Implementation for User Story 3

- [X] T013 [P] [US3] 在 `src/client/components/storyboard/CandidateSlotStrip.tsx` 中实现通用多版本媒体候选对比槽组件（支持 `Keyframe A`、`Keyframe B`、`Video Take` 三种模式、缩略列表展示、双候选并排对比视图、一键设为当前激活版本、拖拽/点击上传新候选及安全移除候选并自动回退激活指针）
- [X] T014 [US3] 在 `src/client/components/storyboard/ShotRefinementCabin.tsx` 中基于 `ModalDialog.tsx`（`closedby="any"`）实现单镜精修舱弹窗（涵盖景别/焦段/`single` 与 `start_end` 双帧模式切换、角色 `variantMap` 造型子卡选择器、`Veo 3.1` 提示词重算、`renderStage3D` 可插拔 3D 舞台挂载、Edge-TTS / Demucs & FFmpeg 音轨分轨试听、防穿帮审片面板及三组 `CandidateSlotStrip`，依赖 T003, T013）
- [X] T015 [US3] 将 `ShotRefinementCabin` 集成至 `src/client/components/storyboard/StoryboardView.tsx` 并导出给主壳层挂载，打通点击卡片/双击时间轴打开精修舱与 3D 导演台联动（依赖 T012, T014）

**Checkpoint**: 全部三大用户故事均独立可用且无缝衔接

---

## Phase 6: Polish & Cross-Cutting Concerns（打磨与质量门禁）

**Purpose**: 完善跨画幅边界显示、响应式样式细节并通过项目宪章强制门禁验证

- [X] T016 [P] 在 `src/client/components/storyboard/storyboard.css` 与 `src/client/components/timeline/timeline.css` 中补充看板画幅自适应容器（`aspect-ratio` + Letterbox/Pillarbox `object-fit: contain` 防裁切）、拖拽悬停态视觉反馈、四轨时间轴轨道配色及精修舱双栏对比布局样式
- [X] T017 全面核查中英双语切换完整性、空场次/未绑定圣经资产降级提示与错误拦截通知
- [X] T018 执行 `npm.cmd run typecheck` 验证 M2 全部模块零类型错误、零 `any`（主工作区全量合拢构建由 `m1-foundation` 统一执行 `npm.cmd run build` + `test:smoke`）
