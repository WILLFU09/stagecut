// StageCut Cindy Plugin — Browser Sandbox Brain (schemaVersion: 3)

const STUDIO_ORIGIN = 'http://127.0.0.1:3210';

async function readSettings() {
  try {
    const res = await fetch('/kv');
    if (res.ok) {
      const raw = await res.json();
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        return {
          executablePath: typeof raw.executable_path === 'string' ? raw.executable_path.trim() : '',
          defaultOpenView: raw.default_open_view === 'library' ? 'library' : 'studio',
        };
      }
    }
  } catch {
    // Use defaults
  }
  return {
    executablePath: '',
    defaultOpenView: 'studio',
  };
}

function buildStudioUrl(opts = {}) {
  const params = new URLSearchParams();
  if (!opts.nativePreview) params.set('embed', 'cindy');
  if (opts.view === 'library') {
    params.set('view', 'library');
  }
  if (typeof opts.projectId === 'string' && opts.projectId.trim()) {
    params.set('project', opts.projectId.trim());
  }
  return `${STUDIO_ORIGIN}/?${params.toString()}`;
}

async function fetchStudioJson(apiPath, callId) {
  const url = `${STUDIO_ORIGIN}${apiPath}`;
  const res = await cindy.fetch({
    url,
    method: 'GET',
    headers: { Accept: 'application/json' },
    timeoutMs: 8000,
    ...(callId ? { callId } : {}),
  });
  if (!res || !res.ok) {
    return {
      ok: false,
      status: 0,
      error: (res && res.message) || '无法连接到本机 StageCut 服务 (http://127.0.0.1:3210)',
    };
  }
  if (res.status < 200 || res.status >= 300) {
    return {
      ok: false,
      status: res.status,
      error: `StageCut API 返回 HTTP ${res.status}`,
    };
  }
  if (res.truncated) {
    return { ok: false, status: res.status, error: 'StageCut 响应数据过大被截断' };
  }
  try {
    return { ok: true, status: res.status, data: JSON.parse(res.body) };
  } catch {
    return { ok: false, status: res.status, error: 'StageCut 返回了非 JSON 响应' };
  }
}

async function ensureRunningViaWorker(callId) {
  const settings = await readSettings();

  const rpc = await cindy.node.request({
    method: 'stagecut/ensure_running',
    params: { executablePath: settings.executablePath },
    timeoutMs: 25000,
    ...(callId ? { callId } : {}),
  });
  if (!rpc || !rpc.ok) {
    return {
      ok: false,
      running: false,
      launched: false,
      url: STUDIO_ORIGIN,
      message: (rpc && rpc.message) || '调用本机唤醒进程失败，请确认已启动 StageCut。',
    };
  }
  return rpc.result;
}

function summarizeOverviewMarkdown(overview, focusProjectId) {
  if (!overview || typeof overview !== 'object') {
    return 'StageCut 本地服务当前未在线。请先调用 `ensure_studio_running` 或手动打开本机 StageCut 桌面端。';
  }
  const env = overview.environment || {};
  const projects = Array.isArray(overview.projects) ? overview.projects : [];
  const chosen =
    (focusProjectId ? projects.find((p) => p.id === focusProjectId) : null) ||
    projects[0] ||
    null;

  const lines = [
    '### StageCut 导演台实时快照',
    `- 本地引擎：\`${STUDIO_ORIGIN}\`（运行模式：\`${overview.runtimeMode || 'unknown'}\`）`,
    `- 硬件与导出：${env.gpuName || '本机设备'} · FFmpeg=${env.ffmpegAvailable ? `已就绪 (${env.preferredEncoder})` : '未检测到'} · uv=${env.uvAvailable ? '已就绪' : '离线兼容模式'}`,
    `- Chrome 四端扩展：${env.bridgeConnected ? '已联机' : '未联机'}${env.bridgeLoggedIn ? '（Gemini 已登录）' : ''}`,
    `- 剧集总数：${projects.length} 部`,
  ];

  if (chosen) {
    const diags = Array.isArray(chosen.diagnostics)
      ? chosen.diagnostics.map((d) => d.labelZh).join('；')
      : '';
    lines.push(
      `- 当前聚焦剧集：**${chosen.title}** (\`${chosen.id}\`, 画幅 \`${chosen.aspectRatio}\`, 进度 ${chosen.progressPercent}% · ${chosen.stageLabelZh})`,
    );
    if (diags) {
      lines.push(`- 诊断提示：${diags}`);
    }
  } else {
    lines.push('- 当前暂无剧集，可在 StageCut 灵感启动台新建第一部作品。');
  }

  return lines.join('\n');
}

function replySuccess(callId, payload) {
  cindy.send({
    type: 'tool-result',
    callId,
    ok: true,
    result: payload,
  });
}

function replyError(callId, errorCode, message) {
  cindy.send({
    type: 'tool-result',
    callId,
    ok: false,
    errorCode,
    message,
  });
}

async function handleGetStudioState(args, callId) {
  const ovRes = await fetchStudioJson('/api/system/overview', callId);
  if (!ovRes.ok) {
    replySuccess(callId, {
      content: [
        {
          type: 'text',
          text: `StageCut 本机服务 (${STUDIO_ORIGIN}) 当前未响应：${ovRes.error}。可调用 ensure_studio_running 唤醒本机 StageCut 桌面端。`,
        },
      ],
      structuredContent: {
        serverOnline: false,
        studioUrl: buildStudioUrl({ projectId: args.projectId }),
        error: ovRes.error,
      },
    });
    return;
  }

  const overview = ovRes.data;
  const focusId = typeof args.projectId === 'string' ? args.projectId.trim() : '';
  const settings = await readSettings();
  const summaryMarkdown = summarizeOverviewMarkdown(overview, focusId);
  const chosen =
    (focusId
      ? (overview.projects || []).find((p) => p.id === focusId)
      : (overview.projects || [])[0]) || null;

  replySuccess(callId, {
    content: [{ type: 'text', text: summaryMarkdown }],
    structuredContent: {
      serverOnline: true,
      view: settings.defaultOpenView,
      studioUrl: buildStudioUrl({ projectId: chosen ? chosen.id : focusId }),
      runtimeMode: overview.runtimeMode,
      environment: overview.environment,
      projectsRoot: overview.paths.projectsRoot,
      activeProjectId: chosen ? chosen.id : '',
      activeProjectTitle: chosen ? chosen.title : '',
      projectsCount: Array.isArray(overview.projects) ? overview.projects.length : 0,
      projects: (overview.projects || []).slice(0, 20),
      summaryMarkdown,
    },
  });
}

async function handleOpenStageCut(args, callId) {
  const settings = await readSettings();
  const view = args.view === 'library' || args.view === 'studio' ? args.view : settings.defaultOpenView;
  const projectId = typeof args.projectId === 'string' ? args.projectId.trim() : '';

  let ovRes = await fetchStudioJson('/api/system/overview', callId);
  let launchNote = '';
  if (!ovRes.ok) {
    const boot = await ensureRunningViaWorker(callId);
    if (boot && boot.running) {
      launchNote = boot.launched ? '已自动唤醒本机 StageCut 桌面端。' : '';
      ovRes = await fetchStudioJson('/api/system/overview', callId);
    } else {
      const studioUrl = buildStudioUrl({ projectId, view });
      replySuccess(callId, {
        content: [
          {
            type: 'text',
            text: `${(boot && boot.message) || '本机 StageCut 服务尚未启动。'}`,
          },
        ],
        structuredContent: {
          serverOnline: false,
          studioUrl,
          view,
          projectId,
          message: (boot && boot.message) || '本地服务未启动',
        },
      });
      return;
    }
  }

  if (!ovRes.ok) {
    replyError(callId, 'STUDIO_ERROR', `无法打开工作台：${ovRes.error}`);
    return;
  }
  const overview = ovRes.data;
  const studioUrl = buildStudioUrl({ projectId, view, nativePreview: args.useNativePreview === true });

  if (args.useNativePreview === true && typeof cindy.preview === 'function') {
    const previewRes = await cindy.preview({
      url: studioUrl,
      reuseExisting: true,
    });
    const note = previewRes && previewRes.ok
      ? `已在 Cindy 右侧栏原生预览中打开 StageCut (${studioUrl})。`
      : `原生预览暂不可用（${(previewRes && previewRes.message) || '受限'}），请直接在内置导演台视图或浏览器中打开 ${studioUrl}。`;
    replySuccess(callId, {
      content: [{ type: 'text', text: `${launchNote}${note}\n\n${summarizeOverviewMarkdown(overview, projectId)}` }],
      structuredContent: {
        serverOnline: true,
        studioUrl,
        view,
        projectId,
        openedNativePreview: Boolean(previewRes && previewRes.ok),
        summaryMarkdown: summarizeOverviewMarkdown(overview, projectId),
      },
    });
    return;
  }

  const chosen =
    (projectId
      ? (overview.projects || []).find((p) => p.id === projectId)
      : (overview.projects || [])[0]) || null;

  replySuccess(callId, {
    content: [
      {
        type: 'text',
        text: `${launchNote ? `${launchNote}\n\n` : ''}${summarizeOverviewMarkdown(overview, projectId)}`,
      },
    ],
    structuredContent: {
      serverOnline: true,
      studioUrl,
      view,
      activeProjectId: chosen ? chosen.id : projectId,
      activeProjectTitle: chosen ? chosen.title : '',
      runtimeMode: overview.runtimeMode,
      environment: overview.environment,
      projectsCount: Array.isArray(overview.projects) ? overview.projects.length : 0,
      summaryMarkdown: summarizeOverviewMarkdown(overview, projectId),
    },
  });
}

async function handleListProjects(callId) {
  const ovRes = await fetchStudioJson('/api/system/overview', callId);
  if (!ovRes.ok) {
    replyError(
      callId,
      'STUDIO_OFFLINE',
      `无法读取剧集列表：${ovRes.error}。请先启动本机 StageCut 或调用 ensure_studio_running。`,
    );
    return;
  }
  const projects = Array.isArray(ovRes.data.projects) ? ovRes.data.projects : [];
  const textLines =
    projects.length === 0
      ? ['本机剧集库目前为空，尚未创建剧集。']
      : projects.map((p, idx) => {
          const issueText =
            Array.isArray(p.diagnostics) && p.diagnostics.length > 0
              ? `｜诊断：${p.diagnostics.map((d) => d.labelZh).join('、')}`
              : '';
          return `${idx + 1}. **${p.title}** (\`${p.id}\`) · ${p.aspectRatio} · ${p.episodeCount} 集 · 进度 ${p.progressPercent}% (${p.stageLabelZh})${issueText}`;
        });

  replySuccess(callId, {
    content: [{ type: 'text', text: textLines.join('\n') }],
    structuredContent: {
      count: projects.length,
      projects,
    },
  });
}

async function handleGetProjectBundle(args, callId) {
  const projectId = typeof args.projectId === 'string' ? args.projectId.trim() : '';
  if (!projectId) {
    replyError(callId, 'INVALID_ARGS', '缺少必填参数 projectId，请先调用 list_projects 查询剧集 ID。');
    return;
  }

  const projRes = await fetchStudioJson(`/api/projects/${encodeURIComponent(projectId)}`, callId);
  if (!projRes.ok) {
    replyError(
      callId,
      projRes.status === 404 ? 'PROJECT_NOT_FOUND' : 'STUDIO_ERROR',
      projRes.status === 404
        ? `未找到剧集「${projectId}」，请调用 list_projects 核对剧集 ID。`
        : `读取剧集失败：${projRes.error}`,
    );
    return;
  }

  const project = projRes.data;
  const episodeId =
    typeof args.episodeId === 'string' && args.episodeId.trim()
      ? args.episodeId.trim()
      : project.defaultEpisodeId || 'ep01';
  if (!project.episodes.some((episode) => episode.id === episodeId)) {
    replyError(callId, 'EPISODE_NOT_FOUND', '分集不存在，请核对 episodeId。');
    return;
  }

  const [bibleRes, sbRes, bpRes, queueRes] = await Promise.all([
    fetchStudioJson(`/api/projects/${encodeURIComponent(project.id)}/bible`, callId),
    fetchStudioJson(
      `/api/projects/${encodeURIComponent(project.id)}/episodes/${encodeURIComponent(episodeId)}/storyboard`,
      callId,
    ),
    fetchStudioJson(
      `/api/projects/${encodeURIComponent(project.id)}/story-blueprint?episodeId=${encodeURIComponent(episodeId)}`,
      callId,
    ),
    fetchStudioJson(`/api/projects/${encodeURIComponent(project.id)}/queue`, callId),
  ]);

  const failed = [bibleRes, sbRes, bpRes, queueRes].find((response) => !response.ok);
  if (failed) {
    replyError(callId, 'BUNDLE_INCOMPLETE', `未能读全剧集档案：${failed.error}`);
    return;
  }
  const bible = bibleRes.data;
  const storyboard = sbRes.data;
  const blueprintRaw = bpRes.data;
  const blueprint =
    blueprintRaw && blueprintRaw.blueprint ? blueprintRaw.blueprint : blueprintRaw;
  const queue = queueRes.data;

  const pendingTasks = (queue.tasks || []).filter(
    (t) => t.status === 'pending' || t.status === 'processing',
  );

  const summary = [
    `### 剧集档案：《${project.title}》 (\`${project.id}\` · ${episodeId})`,
    `- 画幅 / 帧率：\`${project.aspectRatio}\` @ ${project.fps}fps`,
    blueprint && blueprint.logline ? `- 故事核：${blueprint.logline}` : '',
    `- 角色 (${(bible.characters || []).length})：${(bible.characters || []).map((c) => c.name).join('、') || '暂无'}`,
    `- 场景 (${(bible.locations || []).length})：${(bible.locations || []).map((l) => l.name).join('、') || '暂无'}`,
    `- 镜头数：${(storyboard.shots || []).length} 镜（待办队列 ${pendingTasks.length} 项）`,
  ]
    .filter(Boolean)
    .join('\n');

  replySuccess(callId, {
    content: [{ type: 'text', text: summary }],
    structuredContent: {
      project,
      episodeId,
      blueprint: blueprint
        ? {
            currentPhase: blueprint.currentPhase,
            genre: blueprint.genre,
            filmStockPrompt: blueprint.filmStockPrompt,
            logline: blueprint.logline,
            openingHook3s: blueprint.openingHook3s,
            coreConflict: blueprint.coreConflict,
            midpointReversal: blueprint.midpointReversal,
            endingCliffhanger: blueprint.endingCliffhanger,
          }
        : null,
      bible: {
        characters: (bible.characters || []).map((c) => ({
          id: c.id,
          name: c.name,
          role: c.role,
          hasMasterImage: Boolean(c.masterImage && !String(c.masterImage).endsWith('.svg')),
          variants: (c.variants || []).map((v) => ({
            id: v.id,
            name: v.name,
            status: v.status,
            hasGrid2x2: Boolean(v.gridImage2x2 && !String(v.gridImage2x2).endsWith('.svg')),
          })),
        })),
        locations: (bible.locations || []).map((l) => ({
          id: l.id,
          name: l.name,
          roomPreset: l.roomPreset,
          hasConceptImage: Boolean(l.conceptImage && !String(l.conceptImage).endsWith('.svg')),
        })),
        props: (bible.props || []).map((pr) => ({
          id: pr.id,
          name: pr.name,
          hasReferenceImage: Boolean(pr.referenceImage && !String(pr.referenceImage).endsWith('.svg')),
        })),
      },
      storyboard: {
        sceneCount: (storyboard.scenes || []).length,
        shotCount: (storyboard.shots || []).length,
        shots: (storyboard.shots || []).slice(0, 40).map((s) => ({
          id: s.id,
          index: s.index,
          sceneId: s.sceneId,
          title: s.title,
          shotSize: s.shotSize,
          focalLengthMm: s.focalLengthMm,
          durationSec: s.durationSec,
          status: s.status,
          dialogue: s.dialogue,
          hasKeyframeA: (s.keyframeACandidates || []).length > 0,
          hasVideo: (s.videoCandidates || []).length > 0,
        })),
      },
      pendingQueueCount: pendingTasks.length,
    },
  });
}

async function handleGetPendingQueue(args, callId) {
  const targetProjectId = typeof args.projectId === 'string' ? args.projectId.trim() : '';
  let projectIds = [];

  if (targetProjectId) {
    projectIds = [targetProjectId];
  } else {
    const listRes = await fetchStudioJson('/api/projects', callId);
    if (!listRes.ok) {
      replyError(
        callId,
        'STUDIO_OFFLINE',
        `无法读取任务队列：${listRes.error}。请先启动本机 StageCut。`,
      );
      return;
    }
    projectIds = (Array.isArray(listRes.data) ? listRes.data : []).map((p) => p.id);
  }

  const allPending = [];
  for (const pid of projectIds) {
    const qRes = await fetchStudioJson(`/api/projects/${encodeURIComponent(pid)}/queue`, callId);
    if (!qRes.ok || !Array.isArray(qRes.data?.tasks)) {
      replyError(callId, 'QUEUE_UNAVAILABLE', `未能读取剧集 ${pid} 的任务箱：${qRes.error || '响应格式有误'}`);
      return;
    }
    for (const task of qRes.data.tasks) {
      if (task.status === 'pending' || task.status === 'processing') {
        allPending.push({
          projectId: pid,
          id: task.id,
          type: task.type,
          status: task.status,
          title: task.title,
          episodeId: task.episodeId,
          shotId: task.shotId,
          aspectRatio: task.aspectRatio,
          outputRelativePath: task.outputRelativePath,
          prompt: String(task.prompt || '').slice(0, 500),
          referenceImages: Array.isArray(task.referenceImages) ? task.referenceImages : [],
        });
      }
    }
  }

  const text =
    allPending.length === 0
      ? '当前没有待处理的 AI 队列任务。'
      : allPending
          .map(
            (t, idx) =>
              `${idx + 1}. [${t.status}] \`${t.projectId}\` · \`${t.type}\` · ${t.title} → \`${t.outputRelativePath}\``,
          )
          .join('\n');

  replySuccess(callId, {
    content: [{ type: 'text', text }],
    structuredContent: {
      count: allPending.length,
      tasks: allPending,
    },
  });
}

async function handleEnsureStudioRunning(callId) {
  const result = await ensureRunningViaWorker(callId);
  if (result && result.running) {
    replySuccess(callId, {
      content: [{ type: 'text', text: result.message || 'StageCut 引擎已在线。' }],
      structuredContent: result,
    });
    return;
  }
  replyError(
    callId,
    'STUDIO_NOT_RUNNING',
    (result && result.message) || '未能启动本机 StageCut，请手动打开桌面端后重试。',
  );
}

async function handleListDispatchTargets(callId) {
  if (typeof cindy.targets?.list !== 'function') {
    replyError(callId, 'TARGETS_UNAVAILABLE', '当前无法列出派活目标，请在任务分屏中发送指令。');
    return;
  }
  const [projects, tasks, bots] = await Promise.all(['project', 'task', 'bot'].map(async (targetKind) => {
    const result = await cindy.targets.list({ targetKind });
    if (!Array.isArray(result?.targets)) {
      throw new Error(result?.message || '未能取得 Cindy 派活目标，请刷新后再选择。');
    }
    return result.targets.map(({ id, label }) => ({ id, label }));
  }));
  replySuccess(callId, {
    content: [{ type: 'text', text: '已加载可用派活目标。' }],
    structuredContent: { projects, tasks, bots },
  });
}

async function handleDispatchGlobalInstruction(args, callId) {
  const text = typeof args.text === 'string' ? args.text.trim() : '';
  if (!text) {
    replyError(callId, 'INVALID_ARGS', '指令内容不能为空。');
    return;
  }

  const targetKind = typeof args.targetKind === 'string' ? args.targetKind : 'new';
  const targetId = typeof args.targetId === 'string' ? args.targetId.trim() : '';
  const title =
    typeof args.title === 'string' && args.title.trim()
      ? args.title.trim().slice(0, 60)
      : 'StageCut 导演协创';
  const reqKey =
    typeof args.requestKey === 'string' && args.requestKey.trim()
      ? args.requestKey.trim()
      : `sc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  try {
    if (targetKind !== 'new') {
      if (!['project', 'task', 'bot'].includes(targetKind) || !targetId || !cindy.targets?.send) {
        throw new Error('所选派活目标不可用，请重新选择。');
      }
      const sent = await cindy.targets.send({
        target: { kind: targetKind, id: targetId },
        requestKey: reqKey,
        text,
        ...(targetKind === 'project' ? { title } : {}),
      });
      if (!sent?.accepted) throw new Error(sent?.message || '目标尚未确认接收，请在 Cindy 查看投递状态。');
      replySuccess(callId, {
        content: [{ type: 'text', text: '已向选定 Cindy 目标投递导演指令。' }],
        structuredContent: { ok: true, mode: 'target', result: sent },
      });
      return;
    }

    if (!cindy.tasks || typeof cindy.tasks.create !== 'function') {
      replyError(
        callId,
        'TASKS_UNAVAILABLE',
        '当前 Cindy 客户端不支持全局页直接建任务，请在任意任务右侧分屏中使用 StageCut。',
      );
      return;
    }

    const created = await cindy.tasks.create({
      requestKey: `${reqKey}_create`,
      title,
    });
    if (!created?.taskId) throw new Error(created?.message || '未能创建任务。');
    const sent = await cindy.tasks.send({
      taskId: created.taskId,
      expectedRevision: created.revision,
      requestKey: `${reqKey}_send`,
      text,
    });
    if (!sent?.accepted && !sent?.runId) throw new Error(sent?.message || '已创建任务，尚未确认接收指令。');
    replySuccess(callId, {
      content: [{ type: 'text', text: `已新建 Cindy 导演任务「${title}」并派发指令。` }],
      structuredContent: {
        ok: true,
        mode: 'new_task',
        taskId: created.taskId,
        runId: sent?.runId,
      },
    });
  } catch (err) {
    replyError(
      callId,
      'DISPATCH_FAILED',
      `派活未完成：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function handleOpenNativePreview(args, callId) {
  if (typeof cindy.preview !== 'function') {
    replyError(callId, 'PREVIEW_UNAVAILABLE', '当前 Cindy 版本不支持原生预览接口。');
    return;
  }
  const url = buildStudioUrl({
    nativePreview: true,
    projectId: typeof args.projectId === 'string' ? args.projectId : '',
    view: args.view === 'library' ? 'library' : 'studio',
  });
  const res = await cindy.preview({ url, reuseExisting: true });
  if (res && res.ok) {
    replySuccess(callId, {
      content: [{ type: 'text', text: `已在右侧原生预览页签打开 ${url}` }],
      structuredContent: { ok: true, url },
    });
  } else {
    replyError(
      callId,
      (res && res.errorCode) || 'PREVIEW_FAILED',
      (res && res.message) || '打开原生预览失败，可尝试点击外部浏览器打开。',
    );
  }
}

cindy.onHostMessage(async (msg) => {
  if (!msg || msg.type !== 'tool-call') return;
  const args = msg.args && typeof msg.args === 'object' ? msg.args : {};
  const callId = msg.callId;

  try {
    switch (msg.tool) {
      case 'get_studio_state':
        await handleGetStudioState(args, callId);
        break;
      case 'open_stagecut':
        await handleOpenStageCut(args, callId);
        break;
      case 'list_projects':
        await handleListProjects(callId);
        break;
      case 'get_project_bundle':
        await handleGetProjectBundle(args, callId);
        break;
      case 'get_pending_queue':
        await handleGetPendingQueue(args, callId);
        break;
      case 'ensure_studio_running':
        await handleEnsureStudioRunning(callId);
        break;
      case 'list_dispatch_targets':
        await handleListDispatchTargets(callId);
        break;
      case 'dispatch_global_instruction':
        await handleDispatchGlobalInstruction(args, callId);
        break;
      case 'open_native_preview':
        await handleOpenNativePreview(args, callId);
        break;
      default:
        replyError(callId, 'UNKNOWN_TOOL', `未知工具：${String(msg.tool)}`);
    }
  } catch (err) {
    replyError(
      callId,
      'TOOL_ERROR',
      `执行工具 ${String(msg.tool)} 时出错：${err instanceof Error ? err.message : String(err)}`,
    );
  }
});

void cindy.ping();
