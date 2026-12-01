import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { supportsIsolatedNewChat } from '../src/server/services/geminiBridgeHub';
import {
  CoachServiceError,
  getCoachSession,
  initCoachSession,
  saveCoachSession,
} from '../src/server/services/geminiCoachService';
import * as projectStore from '../src/server/services/projectStore';
import { getStoryBlueprint } from '../src/server/services/storyDirectorService';
import {
  brainstormStoryPitches,
  buildStoryIdeationPrompt,
  parseStoryPitchesFromMarkdown,
} from '../src/server/services/storyIdeationService';
import { SCHEMA_VERSION } from '../src/shared/types';

async function hashProjectTextFiles(projectDir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && /\.(json|md|svg)$/i.test(entry.name)) {
        const rel = path.relative(projectDir, full).replace(/\\/g, '/');
        const buf = await fs.readFile(full);
        out[rel] = createHash('sha256').update(buf).digest('hex');
      }
    }
  }
  await walk(projectDir);
  return out;
}

test('buildStoryIdeationPrompt includes seed idea, excludeTitles, and strict stagecut-pitches schema', () => {
  const expandPrompt = buildStoryIdeationPrompt({
    seedIdea: '黑白审讯室里出现违禁红色',
    mode: 'expand_3',
    aspectRatio: '16:9',
    shotCount: 6,
    excludeTitles: ['灰阶违禁红', '单色监控室'],
    lang: 'zh',
  });
  assert.match(expandPrompt, /黑白审讯室里出现违禁红色/);
  assert.match(expandPrompt, /灰阶违禁红、单色监控室/);
  assert.match(expandPrompt, /```stagecut-pitches/);

  const polishPrompt = buildStoryIdeationPrompt({
    seedIdea: '一段冗长的雨夜渡轮小说草稿',
    mode: 'polish',
    aspectRatio: '9:16',
    shotCount: 5,
    lang: 'zh',
  });
  assert.match(polishPrompt, /1 套可直接进入分镜开拍/);
  assert.match(polishPrompt, /一段冗长的雨夜渡轮小说草稿/);

  const surprisePrompt = buildStoryIdeationPrompt({
    seedIdea: '',
    mode: 'surprise',
    aspectRatio: '2.39:1',
    shotCount: 8,
    lang: 'zh',
  });
  assert.match(surprisePrompt, /3 个风格迥异/);
});

test('parseStoryPitchesFromMarkdown & brainstormStoryPitches reject hollow/raw JSON payloads and cap polish=1', async () => {
  const reply = [
    '为你构思了方向：',
    '```stagecut-pitches',
    '{',
    '  "pitches": [',
    '    { "title": "空壳片名" },',
    '    {',
    '      "title": "《灰阶里的红花》",',
    '      "genre": "反乌托邦悬疑",',
    '      "hook": "冷光大厅里一朵违禁红花拒绝褪色。",',
    '      "premise": "审查员在深夜监控台值守，发现屏幕上的违禁红花竟然同步出现在自己护目镜裂纹中。",',
    '      "twist": "摘下护目镜的瞬间，整个世界原本就是彩色的。",',
    '      "aspectRatio": "2.39:1",',
    '      "filmStockPrompt": "Kodak Double-X 5222 with selective crimson",',
    '      "shotCount": 99',
    '    },',
    '    {',
    '      "title": "十秒撤回",',
    '      "genre": "都市反转",',
    '      "hook": "倒计时三秒的语音消息。",',
    '      "premise": "午夜办公室里两名搭档隔桌博弈，录音早已接通全楼广播。",',
    '      "twist": "录音早已连上全楼广播。",',
    '      "aspectRatio": "invalid-ratio",',
    '      "shotCount": 1',
    '    },',
    '  ]',
    '}',
    '```',
  ].join('\n');

  const parsedExpand = parseStoryPitchesFromMarkdown(reply, '9:16', 6, 'expand_3');
  assert.equal(parsedExpand.length, 2, 'hollow title-only item must be rejected');
  assert.equal(parsedExpand[0]!.title, '灰阶里的红花');
  assert.equal(parsedExpand[0]!.aspectRatio, '2.39:1');
  assert.equal(parsedExpand[0]!.shotCount, 12);
  assert.equal(parsedExpand[1]!.aspectRatio, '9:16');
  assert.equal(parsedExpand[1]!.shotCount, 4);

  const parsedPolish = parseStoryPitchesFromMarkdown(reply, '9:16', 6, 'polish');
  assert.equal(parsedPolish.length, 1, 'polish mode must cap output strictly to 1 pitch');

  // P2-4 end-to-end: raw bare hollow JSON {"pitches":[{"title":"a"}]} must NEVER be returned as a shootable pitch
  const rawHollowRes = await brainstormStoryPitches({
    seedIdea: '雨夜车站',
    mode: 'expand_3',
    aspectRatio: '16:9',
    shotCount: 6,
    lang: 'zh',
    isBridgeConnectedFn: () => true,
    isGeminiLoggedInFn: () => true,
    sendPromptFn: async () => ({
      markdown: '{"pitches":[{"title":"a"}]}',
      conversationUrl: 'https://gemini.google.com/app/hollow-123',
      imagesBase64: [],
    }),
  });
  assert.equal(rawHollowRes.source, 'gemini_web');
  assert.equal(rawHollowRes.options.length, 0, 'raw hollow JSON must never become a freeform pitch');
  assert.ok(rawHollowRes.note && rawHollowRes.note.includes('空壳'));
});

test('parseStoryPitchesFromMarkdown falls back gracefully to Markdown headings when JSON is omitted', () => {
  const freeform = [
    '### 方向 1：《末班渡轮名单》',
    '雨夜港口，女调度员在末班渡轮的乘客名单上看到了自己三个小时后的签名与监控画面。',
    '',
    '### 方向 2：《玻璃对峙》',
    '深夜单向镜两侧，审讯者逐渐发现被审问的人手里握着自己的入职档案。',
  ].join('\n');

  const parsed = parseStoryPitchesFromMarkdown(freeform, '16:9', 6);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]!.title, '末班渡轮名单');
  assert.match(parsed[0]!.premise, /雨夜港口/);
  assert.equal(parsed[1]!.title, '玻璃对峙');
});

test('brainstormStoryPitches enforces newChat isolation and never leaks global activeConversationUrl', async () => {
  const capturedCalls: Array<{ conversationUrl?: string; newChat?: boolean; prompt: string }> = [];
  const res = await brainstormStoryPitches({
    seedIdea: '午夜便利店时间循环',
    mode: 'expand_3',
    aspectRatio: '9:16',
    shotCount: 6,
    conversationUrl: 'https://gemini.google.com/app/ideate-prev-123',
    excludeTitles: ['旧方案'],
    lang: 'zh',
    isBridgeConnectedFn: () => true,
    isGeminiLoggedInFn: () => true,
    sendPromptFn: async (opts) => {
      capturedCalls.push({
        conversationUrl: opts.conversationUrl,
        newChat: opts.newChat,
        prompt: opts.prompt,
      });
      return {
        conversationUrl: 'https://gemini.google.com/app/ideate-live-456',
        imagesBase64: [],
        markdown:
          '```stagecut-pitches\n{"pitches":[{"title":"三点零七分","genre":"时间循环悬疑","hook":"收银机小票每次都在 03:07 卡纸。","premise":"便利店夜班店员每七分钟经历一次同一位雨衣顾客进门，直到他提前撕下小票。","twist":"原来困在循环里的不是店员，而是顾客想救下他。","aspectRatio":"9:16","filmStockPrompt":"Kodak Vision3 500T fluorescent neon","shotCount":6}]}\n```',
      };
    },
  });

  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0]!.conversationUrl, 'https://gemini.google.com/app/ideate-prev-123');
  assert.equal(capturedCalls[0]!.newChat, false);
  assert.equal(res.conversationUrl, 'https://gemini.google.com/app/ideate-live-456');

  const freshRes = await brainstormStoryPitches({
    seedIdea: '全新项目构想',
    mode: 'expand_3',
    aspectRatio: '16:9',
    shotCount: 6,
    conversationUrl: 'https://gemini.google.com/app/proj-a-old',
    newChat: true,
    lang: 'zh',
    isBridgeConnectedFn: () => true,
    isGeminiLoggedInFn: () => true,
    sendPromptFn: async (opts) => {
      capturedCalls.push({
        conversationUrl: opts.conversationUrl,
        newChat: opts.newChat,
        prompt: opts.prompt,
      });
      return {
        conversationUrl: undefined,
        imagesBase64: [],
        markdown:
          '```stagecut-pitches\n{"pitches":[{"title":"纯净新会话","genre":"科幻","hook":"冷光空间里亮起新的坐标。","premise":"工程师在全新的空白控制台前重启深空通信链路，收到来自未来的回声。","twist":"回声正是他五分钟后发出的求救。","aspectRatio":"16:9","filmStockPrompt":"Kodak Vision3 500T","shotCount":6}]}\n```',
      };
    },
  });
  assert.equal(capturedCalls[1]!.conversationUrl, undefined);
  assert.equal(capturedCalls[1]!.newChat, true);
  assert.equal(freshRes.conversationUrl, undefined);
});

test('P1-3: connected extension without Gemini Web login falls back cleanly without firing bridge RPC', async () => {
  let rpcCalled = false;
  const res = await brainstormStoryPitches({
    seedIdea: '暴雨天台交易',
    mode: 'expand_3',
    aspectRatio: '16:9',
    shotCount: 6,
    lang: 'zh',
    isBridgeConnectedFn: () => true,
    isGeminiLoggedInFn: () => false,
    sendPromptFn: async () => {
      rpcCalled = true;
      throw new Error('Should not be invoked when not logged in');
    },
  });

  assert.equal(rpcCalled, false);
  assert.equal(res.source, 'local_fallback');
  assert.equal(res.fallbackReason, 'not_logged_in');
  assert.equal(res.options.length, 3);
});

test('P1-7: offline fallback "换一批" consumes excludeTitles with zero duplicates across 3 batches and stops cleanly', async () => {
  const seenTitles: string[] = [];

  for (let batchIdx = 1; batchIdx <= 3; batchIdx += 1) {
    const batch = await brainstormStoryPitches({
      seedIdea: '雨夜旧火车站',
      mode: 'expand_3',
      aspectRatio: '16:9',
      shotCount: 6,
      excludeTitles: seenTitles,
      lang: 'zh',
      isBridgeConnectedFn: () => false,
    });
    assert.equal(batch.source, 'local_fallback');
    assert.equal(batch.options.length, 3);
    assert.equal(batch.hasMoreOffline, batchIdx < 3);
    for (const item of batch.options) {
      assert.ok(!seenTitles.includes(item.title), `batch ${batchIdx} duplicated title: ${item.title}`);
    }
    seenTitles.push(...batch.options.map((o) => o.title));
  }

  const batch4 = await brainstormStoryPitches({
    seedIdea: '雨夜旧火车站',
    mode: 'expand_3',
    aspectRatio: '16:9',
    shotCount: 6,
    excludeTitles: seenTitles,
    lang: 'zh',
    isBridgeConnectedFn: () => false,
  });
  assert.equal(batch4.options.length, 0);
  assert.equal(batch4.hasMoreOffline, false);
});

test('P0-1 + New P0 + P1-6: full-project transaction rollback across all 4 commit stages, empty-reply guard, onlyIfEmpty protection, and 12-shot / online hook-twist fidelity', async () => {
  const proj = await projectStore.createProject({
    title: 'P0 Full Transaction Regression',
    synopsis: 'Sentinel original synopsis',
    aspectRatio: '16:9',
  });
  const epId = proj.defaultEpisodeId;
  const projDir = projectStore.getProjectDir(proj.id);

  try {
    // New P0 check: brand-new empty project IS rollback-empty
    assert.equal(
      await projectStore.isProjectRollbackEmpty(proj.id),
      true,
      'freshly created empty Launchpad project should allow empty rollback',
    );

    // Seed a complete existing production state (blueprint + storyboard + bible + coach session + script + guide)
    await initCoachSession(proj.id, {
      episodeId: epId,
      rawPremise: 'SENTINEL_ORIGINAL_STORY_WITH_FULL_ASSETS',
      shotCount: 12,
      hook: 'SENTINEL_12_SHOT_HOOK',
      twist: 'SENTINEL_12_SHOT_TWIST',
      preferGeminiWeb: false,
    });

    // P1-6 check: local generation honors full 12 shots without downgrading to 10
    const seededBp = await getStoryBlueprint(proj.id, epId);
    assert.ok(seededBp);
    assert.equal(seededBp.beats.length, 12, 'shotCount=12 must yield 12 beats (not downgraded to 10)');
    assert.equal(seededBp.openingHook3s, 'SENTINEL_12_SHOT_HOOK');
    assert.equal(seededBp.endingCliffhanger, 'SENTINEL_12_SHOT_TWIST');

    // New P0 check: once coach session committed, isProjectRollbackEmpty MUST return false
    assert.equal(
      await projectStore.isProjectRollbackEmpty(proj.id),
      false,
      'committed project with coach session must NEVER be eligible for empty rollback deletion',
    );

    const baselineHashes = await hashProjectTextFiles(projDir);
    assert.ok(Object.keys(baselineHashes).length >= 5, 'baseline should contain blueprint, session, storyboard, script, guide');

    // Reject empty Gemini Web reply AND code-fence-only reply (0 readable prose) with 0 file mutations
    for (const badMarkdown of ['   \n  ', '```stagecut-roadmap\n{}\n```']) {
      await assert.rejects(
        async () => {
          await initCoachSession(proj.id, {
            episodeId: epId,
            rawPremise: 'EMPTY_OR_FENCE_ONLY_MUST_NOT_COMMIT',
            preferGeminiWeb: true,
            isBridgeConnectedFn: () => true,
            isGeminiLoggedInFn: () => true,
            sendPromptFn: async () => ({
              markdown: badMarkdown,
              conversationUrl: 'https://gemini.google.com/app/empty-reply',
              imagesBase64: [],
            }),
          });
        },
        (err: unknown) => {
          assert.ok(err instanceof CoachServiceError);
          assert.equal(err.code, 'GEMINI_EMPTY_REPLY');
          assert.equal(err.httpStatus, 502);
          return true;
        },
      );
      assert.deepEqual(await hashProjectTextFiles(projDir), baselineHashes);
    }

    // Fault-injection across EVERY SINGLE commit write stage ('blueprint' | 'materialize' | 'session' | 'guide')
    const stages: Array<'blueprint' | 'materialize' | 'session' | 'guide'> = [
      'blueprint',
      'materialize',
      'session',
      'guide',
    ];
    for (const stage of stages) {
      await assert.rejects(
        async () => {
          await initCoachSession(proj.id, {
            episodeId: epId,
            rawPremise: `INJECTED_EIO_AT_${stage.toUpperCase()}`,
            shotCount: 6,
            preferGeminiWeb: false,
            onBeforeCommitStageFn: (s) => {
              if (s === stage) {
                const err = new Error(`EIO: simulated disk write error at ${stage}`);
                throw err;
              }
            },
          });
        },
        /EIO: simulated disk write error/,
      );
      const afterHashes = await hashProjectTextFiles(projDir);
      assert.deepEqual(
        afterHashes,
        baselineHashes,
        `ALL project files must keep identical SHA-256 after EIO failure at stage "${stage}"`,
      );
    }

    // P1-6 online path: explicit shotCount=7 + explicit hook/twist preserved even if Gemini returns 4 beats & alt text
    await initCoachSession(proj.id, {
      episodeId: epId,
      rawPremise: '两位宇航员在轨道舱外抢修天线，发现舱内氧气读数正在被远程篡改。',
      shotCount: 7,
      hook: '头盔面罩上突然倒映出舱门内亮起的红灯。',
      twist: '远程篡改指令正是来自三十分钟前他自己设下的自动防失压程序。',
      preferGeminiWeb: true,
      isBridgeConnectedFn: () => true,
      isGeminiLoggedInFn: () => true,
      sendPromptFn: async () => ({
        conversationUrl: 'https://gemini.google.com/app/online-7-shot',
        imagesBase64: [],
        markdown: [
          '## 总览',
          '### Step 1：规格锁死',
          '确认画幅与轨道舱环境光。',
          '```stagecut-roadmap',
          JSON.stringify({
            openingHook3s: 'Gemini 试图替换的另一个钩子',
            endingCliffhanger: 'Gemini 试图替换的另一个反转',
            beats: [
              { index: 1, beatType: 'opening_hook', narrativeText: '拍1' },
              { index: 2, beatType: 'escalation', narrativeText: '拍2' },
              { index: 3, beatType: 'turn', narrativeText: '拍3' },
              { index: 4, beatType: 'cliffhanger', narrativeText: '拍4' },
            ],
          }),
          '```',
        ].join('\n'),
      }),
    });

    const onlineBp = await getStoryBlueprint(proj.id, epId);
    const onlineSession = await getCoachSession(proj.id, epId);
    assert.ok(onlineBp && onlineSession);
    assert.equal(onlineBp.beats.length, 7, 'online path must preserve user-selected 7 shots');
    assert.equal(onlineBp.openingHook3s, '头盔面罩上突然倒映出舱门内亮起的红灯。');
    assert.equal(onlineBp.endingCliffhanger, '远程篡改指令正是来自三十分钟前他自己设下的自动防失压程序。');
  } finally {
    await projectStore.deleteProject(proj.id);
  }
});

test('isProjectRollbackEmpty returns false for bible-only edits and canonical gemini_coach.json-only sessions', async () => {
  const bibleEditedProj = await projectStore.createProject({
    title: 'Bible Edit Guard Temp',
    aspectRatio: '16:9',
  });
  const coachOnlyProj = await projectStore.createProject({
    title: 'Coach Only Guard Temp',
    aspectRatio: '16:9',
  });

  try {
    assert.equal(await projectStore.isProjectRollbackEmpty(bibleEditedProj.id), true);
    const bible = await projectStore.getBible(bibleEditedProj.id);
    bible.characters[0]!.name = '导演手动修改的主角名';
    await projectStore.saveBible(bibleEditedProj.id, bible);
    assert.equal(
      await projectStore.isProjectRollbackEmpty(bibleEditedProj.id),
      false,
      'project with edited Series Bible must NEVER be considered rollback-empty',
    );

    assert.equal(await projectStore.isProjectRollbackEmpty(coachOnlyProj.id), true);
    await saveCoachSession({
      schemaVersion: SCHEMA_VERSION,
      projectId: coachOnlyProj.id,
      episodeId: coachOnlyProj.defaultEpisodeId,
      sourceMode: 'offline_guide',
      aspectRatio: '16:9',
      fps: 24,
      filmStockPrompt: 'Kodak Vision3 500T',
      rawPremise: 'Standalone coach session',
      genre: '悬疑',
      overviewMarkdown: 'Overview',
      directorySpec: [],
      activeStepNumber: 1,
      steps: [],
      updatedAt: new Date().toISOString(),
    });
    assert.equal(
      await projectStore.isProjectRollbackEmpty(coachOnlyProj.id),
      false,
      'project with canonical gemini_coach.json must NEVER be considered rollback-empty',
    );
  } finally {
    await projectStore.deleteProject(bibleEditedProj.id);
    await projectStore.deleteProject(coachOnlyProj.id);
  }
});

test('P0-2: legacy extension gate blocks <2.3.8 and service-worker blocks Project A leakage even under mid-load tab navigation', async () => {
  // 1. Semver gate behavior (legacy 2.3.7 & 1.0.0 rejected; >=2.3.8 allowed)
  assert.equal(supportsIsolatedNewChat(undefined), false);
  assert.equal(supportsIsolatedNewChat('1.0.0'), false);
  assert.equal(supportsIsolatedNewChat('2.3.7'), false);
  assert.equal(supportsIsolatedNewChat('2.3.8'), true);
  assert.equal(supportsIsolatedNewChat('2.4.0'), true);
  assert.equal(supportsIsolatedNewChat('3.0.0'), true);

  // 2. Service worker VM behavior test (normal A-active isolation + TOCTOU mid-load redirect guard)
  const swPath = path.join(
    process.cwd(),
    'extensions',
    'stagecut-gemini-bridge',
    'background',
    'service-worker.js',
  );
  const swCode = await fs.readFile(swPath, 'utf8');

  interface MockTab {
    id: number;
    windowId: number;
    url: string;
    active: boolean;
    status: string;
  }

  let nextTabId = 200;
  const openTabs: MockTab[] = [
    {
      id: 101,
      windowId: 1,
      url: 'https://gemini.google.com/app/project-a-thread-999',
      active: true,
      status: 'complete',
    },
  ];
  const sentTabMessages: Array<{ tabId: number; payload: Record<string, unknown> }> = [];
  const updatedTabs: Array<{ tabId: number; props: Record<string, unknown> }> = [];
  const createdTabs: MockTab[] = [];
  const storageData: Record<string, unknown> = {};
  const storageSessionData: Record<string, unknown> = {};
  let hijackTabIdOnPing: number | null = null;

  const chromeMock = {
    storage: {
      local: {
        get: async (keys: string | string[]) => {
          if (typeof keys === 'string') return { [keys]: storageData[keys] };
          const out: Record<string, unknown> = {};
          for (const k of keys) out[k] = storageData[k];
          return out;
        },
        set: async (obj: Record<string, unknown>) => {
          Object.assign(storageData, obj);
        },
      },
      session: {
        get: async (keys: string | string[]) => {
          if (typeof keys === 'string') return { [keys]: storageSessionData[keys] };
          const out: Record<string, unknown> = {};
          for (const k of keys) out[k] = storageSessionData[k];
          return out;
        },
        set: async (obj: Record<string, unknown>) => {
          Object.assign(storageSessionData, obj);
        },
      },
    },
    alarms: {
      create: () => undefined,
      onAlarm: { addListener: () => undefined },
    },
    tabs: {
      query: async () => openTabs.slice(),
      get: async (tabId: number) => openTabs.find((t) => t.id === tabId) ?? null,
      update: async (tabId: number, props: Record<string, unknown>) => {
        updatedTabs.push({ tabId, props });
        const t = openTabs.find((x) => x.id === tabId);
        if (t && typeof props.url === 'string') t.url = props.url;
        return t ?? null;
      },
      create: async (props: { url: string; active?: boolean }) => {
        const tab: MockTab = {
          id: ++nextTabId,
          windowId: 1,
          url: props.url,
          active: Boolean(props.active),
          status: 'complete',
        };
        openTabs.push(tab);
        createdTabs.push(tab);
        return tab;
      },
      sendMessage: async (tabId: number, payload: Record<string, unknown>) => {
        sentTabMessages.push({ tabId, payload });
        if (payload.type === 'ext:ping') {
          // Simulate a race where a candidate blank /app tab navigates onto Project A's chat before prompt send!
          if (hijackTabIdOnPing !== null && tabId === hijackTabIdOnPing) {
            const drifted = openTabs.find((t) => t.id === tabId);
            if (drifted) {
              drifted.url = 'https://gemini.google.com/app/project-a-drifted-race';
            }
            hijackTabIdOnPing = null;
          }
          return { ok: true, scriptVersion: '2.3.3', loggedIn: true, thinking: false };
        }
        if (payload.type === 'ext:start_prompt') {
          return { accepted: true };
        }
        return { ok: true };
      },
      onUpdated: { addListener: () => undefined, removeListener: () => undefined },
      onRemoved: { addListener: () => undefined, removeListener: () => undefined },
    },
    windows: {
      get: async () => ({ state: 'normal' }),
      update: async () => undefined,
    },
    debugger: {
      onEvent: { addListener: () => undefined },
      onDetach: { addListener: () => undefined },
    },
    scripting: { executeScript: async () => [] },
    runtime: {
      lastError: null,
      onInstalled: { addListener: () => undefined },
      onStartup: { addListener: () => undefined },
      onMessage: { addListener: () => undefined },
    },
  };

  class MockWebSocket {
    static OPEN = 1;
    readyState = 0;
    addEventListener(): void {
      // no-op
    }
    send(): void {
      // no-op
    }
    close(): void {
      // no-op
    }
  }

  const sandbox: Record<string, unknown> = {
    __STAGECUT_TEST_NO_BOOTSTRAP: true,
    chrome: chromeMock,
    WebSocket: MockWebSocket,
    URL,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Uint8Array,
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(
    `${swCode}\nglobalThis.__testExports = { handleSendPromptCommand, resolveOrOpenGeminiTab, isFreshGeminiAppUrl };`,
    ctx,
  );

  const exportsObj = sandbox.__testExports as {
    handleSendPromptCommand: (cmd: Record<string, unknown>) => Promise<void>;
    isFreshGeminiAppUrl: (raw: string) => boolean;
  };

  // Case A: Project A is active on tab 101 (/app/project-a-thread-999); Project B sends newChat: true
  await exportsObj.handleSendPromptCommand({
    requestId: 'req-proj-b-1',
    projectId: 'proj-b',
    episodeId: 'ep01',
    stepNumber: 1,
    conversationUrl: undefined,
    newChat: true,
    prompt: 'Project B prompt must NEVER enter Project A tab',
    attachments: [],
    expectImage: false,
  });

  assert.equal(
    sentTabMessages.filter((m) => m.tabId === 101 && m.payload.type === 'ext:start_prompt').length,
    0,
    'Project A tab 101 must receive 0 prompts',
  );
  assert.equal(updatedTabs.filter((u) => u.tabId === 101).length, 0);
  assert.equal(createdTabs.length, 1);

  // Case B (TOCTOU): Blank /app tab 201 exists, gets chosen, then navigates onto Project A BEFORE send!
  const blankTabId = createdTabs[0]!.id;
  hijackTabIdOnPing = blankTabId;
  await exportsObj.handleSendPromptCommand({
    requestId: 'req-proj-b-toctou',
    projectId: 'proj-b',
    episodeId: 'ep01',
    stepNumber: 1,
    conversationUrl: undefined,
    newChat: true,
    prompt: 'Project B prompt during mid-load redirect race',
    attachments: [],
    expectImage: false,
  });

  const leakedIntoDrifted = sentTabMessages.filter(
    (m) => m.tabId === blankTabId && m.payload.requestId === 'req-proj-b-toctou',
  );
  assert.equal(
    leakedIntoDrifted.length,
    0,
    'drifted tab that navigated to Project A mid-load must receive 0 prompts',
  );
  assert.equal(createdTabs.length, 2, 'worker must spawn a guaranteed fresh fallback /app tab on URL drift');
  const safeDelivery = sentTabMessages.filter(
    (m) => m.tabId === createdTabs[1]!.id && m.payload.requestId === 'req-proj-b-toctou',
  );
  assert.equal(safeDelivery.length, 1);
});
