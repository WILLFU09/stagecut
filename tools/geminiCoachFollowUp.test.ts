import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const REPO_ROOT = process.cwd();

interface FakeNode {
  nodeType: number;
  tagName?: string;
  children: FakeNode[];
  childNodes: FakeNode[];
  nodeValue?: string;
  innerText: string;
  textContent: string;
  attributes: Record<string, string>;
  classList: { contains: () => boolean };
  isConnected: boolean;
  style: Record<string, string>;
  disabled?: boolean;
  parentNode?: FakeNode;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  appendChild: (child: FakeNode) => FakeNode;
  replaceChildren: (...nodes: FakeNode[]) => void;
  querySelectorAll: () => FakeNode[];
  querySelector: () => FakeNode | null;
  getBoundingClientRect: () => { width: number; height: number; top: number; left: number };
  focus: () => void;
  scrollIntoView: () => void;
  click: () => void;
  remove: () => void;
  dispatchEvent: (ev: { type?: string; key?: string }) => boolean;
}

type RuntimeMsgListener = (
  msg: unknown,
  sender: unknown,
  sendResponse: (res: Record<string, unknown>) => void,
) => unknown;

test('gemini-content.js & flowmusic-content.js avoid execCommand(insertText) and preserve multi-line prompts on Quill DOM', async () => {
  const geminiScript = await fs.readFile(
    path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge', 'content', 'gemini-content.js'),
    'utf8',
  );
  const musicScript = await fs.readFile(
    path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge', 'content', 'flowmusic-content.js'),
    'utf8',
  );

  assert.match(geminiScript, /SCRIPT_VERSION\s*=\s*['"]2\.4\.0['"]/);
  assert.match(musicScript, /SCRIPT_VERSION\s*=\s*['"]2\.3\.3['"]/);
  assert.doesNotMatch(
    geminiScript,
    /execCommand\s*\(\s*['"]insertText['"]/,
    'gemini-content.js must never call execCommand("insertText") which triggers Enter submit on first newline in Blink/Quill',
  );
  assert.doesNotMatch(
    musicScript,
    /execCommand\s*\(\s*['"]insertText['"]/,
    'flowmusic-content.js must never call execCommand("insertText") on contenteditable editors',
  );

  // Simulate Gemini Web Quill editor in a Node VM sandbox where `\n` via execCommand or Enter key submits immediately
  let submittedSnapshot = '';
  let enterPressedCount = 0;

  const createFakeEl = (tag: string): FakeNode => {
    let rawText = '';
    const el: FakeNode = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      children: [],
      childNodes: [],
      attributes: {},
      classList: { contains: () => false },
      isConnected: true,
      style: {},
      innerText: '',
      textContent: '',
      setAttribute(k: string, v: string) {
        this.attributes[k] = String(v);
      },
      getAttribute(k: string) {
        return this.attributes[k] ?? null;
      },
      appendChild(child: FakeNode) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      replaceChildren(...nodes: FakeNode[]) {
        rawText = '';
        this.children.length = 0;
        for (const n of nodes) {
          this.appendChild(n);
        }
      },
      querySelectorAll: () => [],
      querySelector: () => null,
      getBoundingClientRect: () => ({ width: 520, height: 80, top: 600, left: 200 }),
      focus: () => {},
      scrollIntoView: () => {},
      click: () => {},
      remove: () => {},
      dispatchEvent(ev: { type?: string; key?: string }) {
        if (ev.type === 'keydown' && ev.key === 'Enter') {
          enterPressedCount += 1;
        }
        return true;
      },
    };
    el.childNodes = el.children;
    Object.defineProperty(el, 'textContent', {
      get() {
        if (this.children.length === 0) return rawText;
        return this.children
          .map((c: FakeNode) =>
            c.nodeType === 3 ? (c.nodeValue ?? '') : c.tagName === 'P' ? c.textContent : '',
          )
          .join('\n');
      },
      set(val: string) {
        rawText = String(val);
        this.children.length = 0;
      },
    });
    Object.defineProperty(el, 'innerText', {
      get() {
        return this.textContent;
      },
    });
    return el;
  };

  const editor = createFakeEl('DIV');
  editor.setAttribute('contenteditable', 'true');

  const sendButton = createFakeEl('BUTTON');
  sendButton.disabled = false;
  sendButton.click = () => {
    submittedSnapshot = String(editor.innerText || editor.textContent || '');
  };

  let registeredListener: RuntimeMsgListener | null = null;
  const fakeDoc = {
    body: createFakeEl('BODY'),
    execCommand(cmd: string, _ui: boolean, val: unknown) {
      if (cmd === 'insertText' && String(val).includes('\n')) {
        throw new Error('BUG: execCommand(insertText) invoked with newline!');
      }
      return true;
    },
    querySelectorAll(selector: string) {
      if (selector.includes('ql-editor') || selector.includes('textbox')) return [editor];
      if (selector.includes('send-button')) return [sendButton];
      if (selector.includes('stop') || selector.includes('progress') || selector.includes('thought')) return [];
      if (selector.includes('accounts.google')) return [];
      return [];
    },
    querySelector: () => null,
    createElement: (tag: string) => createFakeEl(tag),
    createTextNode: (txt: string): FakeNode => ({
      ...createFakeEl('#text'),
      nodeType: 3,
      tagName: undefined,
      nodeValue: txt,
    }),
    createRange: () => ({
      selectNodeContents: () => {},
      collapse: () => {},
    }),
  };

  class FakeEvent {
    type: string;
    key?: string;
    constructor(type: string, init: Record<string, unknown> = {}) {
      this.type = type;
      Object.assign(this, init);
    }
  }
  class FakeDataTransfer {
    private map = new Map<string, string>();
    items = { add: () => {} };
    setData(k: string, v: string) {
      this.map.set(k, v);
    }
    getData(k: string) {
      return this.map.get(k) ?? '';
    }
  }

  const sandbox: Record<string, unknown> = {
    window: {
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      getSelection: () => ({ removeAllRanges: () => {}, addRange: () => {} }),
    },
    document: fakeDoc,
    location: { href: 'https://gemini.google.com/app/test123' },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    Event: FakeEvent,
    InputEvent: FakeEvent,
    KeyboardEvent: FakeEvent,
    ClipboardEvent: FakeEvent,
    DataTransfer: FakeDataTransfer,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    chrome: {
      runtime: {
        lastError: null,
        sendMessage: (_payload: unknown, cb?: () => void) => cb?.(),
        onMessage: {
          addListener: (fn: RuntimeMsgListener) => {
            registeredListener = fn;
          },
          removeListener: () => {
            registeredListener = null;
          },
        },
      },
    },
    setTimeout: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const id = setTimeout(fn, ms, ...args);
      id.unref?.();
      return id;
    },
    clearTimeout,
    Date,
    Math,
    Promise,
    Error,
    Array,
    Set,
    Map,
    RegExp,
    JSON,
    String,
    Number,
    Boolean,
    Object,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  vm.runInNewContext(geminiScript, sandbox);
  const invokeListener = registeredListener as RuntimeMsgListener | null;
  assert.ok(invokeListener, 'gemini-content.js should register runtime listener');

  let pingResp: Record<string, unknown> | null = null;
  invokeListener({ type: 'ext:ping' }, {}, (res) => {
    pingResp = res;
  });
  const capturedPing = pingResp as Record<string, unknown> | null;
  assert.match(String(capturedPing?.scriptVersion ?? ''), /^\d+\.\d+\.\d+$/);

  const multiLinePrompt = [
    '【导演最新修改指令 / 现场追问】',
    '角色用外国人和外国人名',
    '',
    '【当前步骤上下文】Step 1：建立本地极速工程目录与全片技术规格锁',
  ].join('\n');

  await new Promise<void>((resolve) => {
    invokeListener(
      {
        type: 'ext:start_prompt',
        requestId: 'req_test_multiline',
        projectId: 'proj_test',
        episodeId: 'ep01',
        stepNumber: 1,
        prompt: multiLinePrompt,
        attachments: [],
        expectImage: false,
      },
      {},
      () => resolve(),
    );
  });

  // Poll briefly until submit button click captures editor content
  for (let i = 0; i < 40 && !submittedSnapshot; i += 1) {
    await new Promise((r) => setTimeout(r, 50));
  }

  // Abort active polling loop via hot cleanup
  const cleanup = sandbox.__stagecutGeminiCleanup as (() => void) | undefined;
  assert.equal(typeof cleanup, 'function', 'gemini-content.js should expose __stagecutGeminiCleanup');
  cleanup?.();

  assert.equal(enterPressedCount, 0, 'Must click Send button cleanly without firing Enter on newlines');
  assert.ok(
    submittedSnapshot.includes('角色用外国人和外国人名'),
    `Expected full multi-line prompt to survive into Gemini editor; got: ${JSON.stringify(submittedSnapshot)}`,
  );
  assert.ok(
    submittedSnapshot.includes('建立本地极速工程目录'),
    'Expected trailing lines of prompt to survive in Gemini editor',
  );
});

test('buildGeminiAskPrompt puts director question first, forbids mkdir commands, and ask/import syncs foreign cast across blueprint/bible/steps', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-coach-followup-'));
  process.env.STAGECUT_PROJECTS_ROOT = temp;
  t.after(async () => {
    await fs.rm(temp, { recursive: true, force: true });
  });

  const projectStore = await import('../src/server/services/projectStore');
  const storyDirector = await import('../src/server/services/storyDirectorService');
  const coachService = await import('../src/server/services/geminiCoachService');
  const storyHelpers = await import('../src/client/components/story/storyHelpers');

  // Verify client helper strips both closed and streaming-trailing blueprint patches
  const { cleaned, parsingHiddenTrailingBlock } = storyHelpers.stripCoachInternalBlocks(
    '导演回复正文\n\n```stagecut-blueprint-patch\n{"castDrafts": [',
  );
  assert.equal(cleaned, '导演回复正文');
  assert.equal(parsingHiddenTrailingBlock, true);

  const project = await projectStore.createProject({
    title: '视觉平权测试',
    aspectRatio: '9:16',
  });
  const ep = project.defaultEpisodeId;

  const session = await coachService.initCoachSession(project.id, {
    episodeId: ep,
    rawPremise: '在一个强制黑白的城市里，调色师看见了最高领袖身上的刺眼猩红。',
    shotCount: 4,
    preferGeminiWeb: false,
  });

  const blueprintBefore = await storyDirector.getStoryBlueprint(project.id, ep);
  const bibleBefore = await projectStore.getBible(project.id);
  const step1 = session.steps[0]!;

  assert.equal(
    typeof (coachService as Record<string, unknown>).buildGeminiAskPrompt,
    'function',
    'buildGeminiAskPrompt should be exported for direct prompt structure testing',
  );

  const askPrompt = coachService.buildGeminiAskPrompt({
    session,
    step: step1,
    question: '角色用外国人和外国人名',
    blueprint: blueprintBefore,
    bible: bibleBefore,
  });

  const idxQuestion = askPrompt.indexOf('角色用外国人和外国人名');
  const idxStepMeta = askPrompt.indexOf('Step 1');
  assert.ok(idxQuestion >= 0, 'Ask prompt must contain director question');
  assert.ok(idxQuestion < idxStepMeta, 'Director question must appear BEFORE Step 1 metadata');
  assert.ok(askPrompt.includes('强制黑白的城市'), 'Ask prompt must remind Gemini of the original premise');
  assert.ok(askPrompt.includes('stagecut-blueprint-patch'), 'Ask prompt must request stagecut-blueprint-patch JSON on cast/story changes');
  assert.match(askPrompt, /严禁.*mkdir|不要.*mkdir/i, 'Ask prompt must explicitly forbid mkdir folder-creation scripts');

  // Simulate Gemini reply containing BOTH a banned mkdir bash block (which must be filtered) AND a blueprint patch switching cast to foreigners
  const replyMarkdown = [
    '明白！已立即把本片两位主演全部重塑为欧美外籍角色设定，并保持《视觉平权》强制黑白世界观。',
    '',
    '```bash',
    'mkdir -p "PROJECT_NAME"/{00_SPECS_BIBLE,01_ANCHOR_ASSETS}',
    '```',
    '',
    '```stagecut-blueprint-patch',
    JSON.stringify(
      {
        castDrafts: [
          {
            id: 'char_lead_a',
            name: 'Arthur Vance（亚瑟·万斯）',
            role: '首席灰阶调色审查员',
            personalityAndArc: '患有溢色症的觉醒审查员',
            boneStructurePrompt:
              '32-year-old Caucasian male, sharp gaunt European jawline, pale grey-blue eyes, matte silver optical filter goggles',
            wardrobeVariants: [
              {
                id: 'var_lead_a_default',
                name: '审查制服常态',
                wardrobePrompt: 'austere dark slate brutalist censor coat, matte charcoal wool',
              },
            ],
            heightCm: 183,
            defaultVoice: 'en-US-GuyNeural',
          },
          {
            id: 'char_lead_b',
            name: 'Viktor Sterling（维克多·斯特林）',
            role: '调和委员会最高执政官',
            personalityAndArc: '私藏违禁猩红的极权统治者',
            boneStructurePrompt:
              '56-year-old Caucasian male authoritarian leader, swept-back silver hair, cold steel eyes, aristocratic European features',
            wardrobeVariants: [
              {
                id: 'var_lead_b_default',
                name: '纯白执政大衣',
                wardrobePrompt: 'immaculate stark white high-collar totalitarian coat concealing crimson silk lining',
              },
            ],
            heightCm: 186,
            defaultVoice: 'zh-CN-YunjianNeural',
          },
        ],
        locationDrafts: [
          {
            id: 'loc_interrogation_hall',
            name: '调和委员会·灰阶审查监控台',
            roomPreset: 'interrogation_room',
            lightingMood: '5500K 冷白顶灯 + 监控屏幽蓝反光',
            compassNotes: '北墙巨型黑白监视窗（-Z），东侧混凝土重门（+X）',
            dramaticFunction: '冰冷极权审视空间',
          },
        ],
      },
      null,
      2,
    ),
    '```',
  ].join('\n');

  const updatedCoach = await coachService.importManualStepReply(project.id, {
    episodeId: ep,
    stepNumber: 1,
    rawMarkdown: replyMarkdown,
  });

  // 1. No mkdir action cards leaked into Step 1
  const step1Actions = updatedCoach.steps.find((s) => s.stepNumber === 1)!.actions;
  assert.equal(
    step1Actions.some((a) => a.promptOrCode.includes('mkdir')),
    false,
    'Shell mkdir code fences must not become Step 1 action cards',
  );

  // 2. Bible and Blueprint synced to foreign cast
  const bibleAfter = await projectStore.getBible(project.id);
  const blueprintAfter = await storyDirector.getStoryBlueprint(project.id, ep);
  assert.ok(bibleAfter.characters[0]?.name.includes('Arthur Vance'));
  assert.ok(bibleAfter.characters[1]?.name.includes('Viktor Sterling'));
  assert.ok(bibleAfter.characters[0]?.boneStructurePrompt.includes('Caucasian'));
  assert.equal(
    bibleAfter.characters.some((c) => c.boneStructurePrompt.includes('East Asian')),
    false,
    'Old East Asian cast bone structure must be replaced cleanly',
  );
  assert.ok(blueprintAfter.locationDrafts[0]?.name.includes('灰阶审查监控台'));

  // 3. Downstream Step 3, Step 4 & Step 8 coach cards automatically regenerated with Arthur Vance & Caucasian prompts!
  const step3 = updatedCoach.steps.find((s) => s.stepNumber === 3)!;
  const step8 = updatedCoach.steps.find((s) => s.stepNumber === 8)!;
  assert.ok(
    step3.actions.some((a) => a.promptOrCode.includes('Arthur Vance') && a.promptOrCode.includes('Caucasian')),
    'Step 3 master portrait prompt must reflect updated foreign character',
  );
  assert.ok(
    step8.actions.some((a) => a.promptOrCode.includes('Arthur Vance')),
    'Step 8 keyframe prompt must reflect updated foreign character',
  );
});

test('blueprint patches ignore plain json blocks, preserve manual scenes on logline-only patch, merge partial cast, and invalidate old raster face on bone change', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-patch-guards-'));
  process.env.STAGECUT_PROJECTS_ROOT = temp;
  t.after(async () => {
    await fs.rm(temp, { recursive: true, force: true });
  });

  const projectStore = await import('../src/server/services/projectStore');
  const storyDirector = await import('../src/server/services/storyDirectorService');
  const coachService = await import('../src/server/services/geminiCoachService');

  const project = await projectStore.createProject({
    title: '补丁保护测试',
    aspectRatio: '16:9',
  });
  const ep = project.defaultEpisodeId;

  await coachService.initCoachSession(project.id, {
    episodeId: ep,
    rawPremise: '两名特工在雨夜安全屋交易加密芯片，却发现芯片早已被掉包。',
    shotCount: 4,
    preferGeminiWeb: false,
  });

  // 1. Add manual 2nd scene + 5th shot + custom actor position + raster master face & candidate
  const projDir = projectStore.getProjectDir(project.id);
  const oldFaceRel = '02_角色与场景母版/演员角色/old_face_a.png';
  await fs.mkdir(path.dirname(path.join(projDir, oldFaceRel)), { recursive: true });
  await fs.writeFile(path.join(projDir, oldFaceRel), Buffer.from('fake-png-data'));

  const bible0 = await projectStore.getBible(project.id);
  const charAId = bible0.characters[0]!.id;
  const charBId = bible0.characters[1]!.id;
  const origCharABone = bible0.characters[0]!.boneStructurePrompt;

  await projectStore.saveBible(project.id, {
    ...bible0,
    characters: bible0.characters.map((c, idx) =>
      idx === 0
        ? {
            ...c,
            masterImage: oldFaceRel,
            masterCandidates: [
              {
                id: 'cand_old_1',
                path: oldFaceRel,
                source: 'flow',
                createdAt: new Date().toISOString(),
              },
            ],
          }
        : c,
    ),
  });

  const sb0 = await projectStore.getStoryboard(project.id, ep);
  const manualShot5 = {
    ...sb0.shots[0]!,
    id: 'shot_05_manual',
    sceneId: 'sc02',
    index: 5,
    title: '手工第五镜',
  };
  await projectStore.saveStoryboard(project.id, ep, {
    ...sb0,
    scenes: [
      ...sb0.scenes,
      { id: 'sc02', index: 2, title: '第二场 · 地下车库', locationId: sb0.scenes[0]!.locationId, timeOfDay: '夜', summary: '手工场次' },
    ],
    shots: [...sb0.shots, manualShot5],
  });

  const layout0 = await projectStore.getStageLayout(project.id, ep, 'sc01');
  const customActorPos: [number, number, number] = [2.25, 0, -1.75];
  await projectStore.saveStageLayout(project.id, ep, 'sc01', {
    ...layout0,
    actors: layout0.actors.map((a, idx) => (idx === 0 ? { ...a, position: customActorPos } : a)),
  });

  // 2. Plain ```json example containing "logline" MUST NOT overwrite blueprint
  const bpBeforePlainJson = await storyDirector.getStoryBlueprint(project.id, ep);
  await coachService.importManualStepReply(project.id, {
    episodeId: ep,
    stepNumber: 2,
    rawMarkdown: '示例参考：\n```json\n{"logline": "示例假梗概不应写入"}\n```',
  });
  const bpAfterPlainJson = await storyDirector.getStoryBlueprint(project.id, ep);
  assert.equal(bpAfterPlainJson.logline, bpBeforePlainJson.logline, 'Plain json block must not mutate blueprint');

  // 3. Explicit stagecut-blueprint-patch with ONLY logline preserves 2 scenes, 5 shots, actor pos, and masterCandidates
  await coachService.importManualStepReply(project.id, {
    episodeId: ep,
    stepNumber: 2,
    rawMarkdown: '已更新梗概：\n```stagecut-blueprint-patch\n{"logline": "精修版高能悬疑梗概"}\n```',
  });
  const bpAfterOutline = await storyDirector.getStoryBlueprint(project.id, ep);
  const sbAfterOutline = await projectStore.getStoryboard(project.id, ep);
  const layoutAfterOutline = await projectStore.getStageLayout(project.id, ep, 'sc01');
  const bibleAfterOutline = await projectStore.getBible(project.id);
  assert.equal(bpAfterOutline.logline, '精修版高能悬疑梗概');
  assert.equal(sbAfterOutline.scenes.length, 2, 'Logline patch must preserve 2 scenes');
  assert.equal(sbAfterOutline.shots.length, 5, 'Logline patch must preserve 5 shots');
  assert.deepEqual(layoutAfterOutline.actors[0]?.position, customActorPos, 'Logline patch must preserve custom actor position');
  assert.equal(bibleAfterOutline.characters[0]?.masterCandidates?.length, 1, 'masterCandidates must be preserved');

  // 4. Partial cast patch with only {id, name} for charA preserves charB AND preserves charA boneStructurePrompt
  await coachService.importManualStepReply(project.id, {
    episodeId: ep,
    stepNumber: 3,
    rawMarkdown: `仅改名：\n\`\`\`stagecut-blueprint-patch\n${JSON.stringify({ castDrafts: [{ id: charAId, name: 'Ethan Cole' }] })}\n\`\`\``,
  });
  const bibleAfterRename = await projectStore.getBible(project.id);
  assert.equal(bibleAfterRename.characters.length, 2, 'Partial cast patch must NOT drop omitted character B');
  assert.equal(bibleAfterRename.characters[0]?.name, 'Ethan Cole');
  assert.equal(bibleAfterRename.characters[0]?.boneStructurePrompt, origCharABone, 'Partial rename must preserve existing boneStructurePrompt');
  assert.equal(bibleAfterRename.characters[1]?.id, charBId);
  assert.equal(bibleAfterRename.characters[0]?.masterImage, oldFaceRel, 'Pure rename keeps active master portrait');

  // 5. Changing boneStructurePrompt archives old raster face, resets Step 3 action to idle, and excludes old face from auto references
  const coachBeforeFaceChange = await coachService.getCoachSession(project.id, ep);
  const step3MasterAct = coachBeforeFaceChange!.steps
    .find((s) => s.stepNumber === 3)!
    .actions.find((a) => a.targetEntityId === charAId)!;
  step3MasterAct.resultRelativePath = oldFaceRel;
  step3MasterAct.status = 'done';
  await coachService.saveCoachSession(coachBeforeFaceChange!);

  const coachAfterFaceChange = await coachService.importManualStepReply(project.id, {
    episodeId: ep,
    stepNumber: 3,
    rawMarkdown: `换脸：\n\`\`\`stagecut-blueprint-patch\n${JSON.stringify({
      castDrafts: [
        {
          id: charAId,
          name: 'Ethan Cole',
          boneStructurePrompt: '55-year-old Nordic male, deep scar across left eyebrow, silver beard',
        },
      ],
    })}\n\`\`\``,
  });

  const bibleAfterFaceChange = await projectStore.getBible(project.id);
  const updatedCharA = bibleAfterFaceChange.characters.find((c) => c.id === charAId)!;
  assert.notEqual(updatedCharA.masterImage, oldFaceRel, 'Old raster face must no longer be active masterImage');
  assert.ok(
    (updatedCharA.masterCandidates ?? []).some((c) => c.path === oldFaceRel),
    'Old raster face must remain archived in masterCandidates',
  );
  const updatedStep3Act = coachAfterFaceChange.steps
    .find((s) => s.stepNumber === 3)!
    .actions.find((a) => a.targetEntityId === charAId)!;
  assert.equal(updatedStep3Act.status, 'idle', 'Invalidated master action must reset to idle');
  assert.equal(updatedStep3Act.resultRelativePath, undefined);
  assert.ok((updatedStep3Act.candidatePaths ?? []).includes(oldFaceRel));

  const sbAfterFaceChange = await projectStore.getStoryboard(project.id, ep);
  const step8Act = coachAfterFaceChange.steps.find((s) => s.stepNumber === 8)!.actions[0]!;
  const autoRefs = await coachService.collectAutoReferencePaths({
    projectDir: projDir,
    bible: bibleAfterFaceChange,
    storyboard: sbAfterFaceChange,
    action: step8Act,
  });
  assert.equal(
    autoRefs.includes(oldFaceRel),
    false,
    'Old invalidated face must NOT enter downstream shot auto references',
  );
});

test('gemini-content.js waits through temporary aria-busy and enforces full-text match; flowmusic-content.js rejects dropped middle line', async () => {
  const geminiScript = await fs.readFile(
    path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge', 'content', 'gemini-content.js'),
    'utf8',
  );
  const musicScript = await fs.readFile(
    path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge', 'content', 'flowmusic-content.js'),
    'utf8',
  );

  // Test 1: Gemini temporary aria-busy clears after 300ms -> must still submit AND restore dropped middle line
  let busyActive = true;
  let sendClicks = 0;
  let editorWritten = '';

  const createEl = (tag: string, attrs: Record<string, string> = {}) => {
    const el: Record<string, unknown> = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      attributes: { ...attrs },
      children: [] as Record<string, unknown>[],
      childNodes: [] as Record<string, unknown>[],
      isConnected: true,
      style: {},
      innerText: '',
      textContent: '',
      disabled: false,
      classList: { contains: () => false },
      getAttribute(k: string) {
        return (this.attributes as Record<string, string>)[k] ?? null;
      },
      setAttribute(k: string, v: string) {
        (this.attributes as Record<string, string>)[k] = v;
      },
      closest(sel: string) {
        if (sel.includes('main') || sel.includes('conversation') || sel.includes('chat') || sel.includes('response')) {
          return el;
        }
        return null;
      },
      appendChild(child: Record<string, unknown>) {
        (this.children as Record<string, unknown>[]).push(child);
        (this.childNodes as Record<string, unknown>[]).push(child);
        const parts = (this.children as Record<string, unknown>[]).map((c) => String(c.textContent ?? ''));
        this.textContent = parts.join('\n');
        this.innerText = parts.join('\n');
        return child;
      },
      replaceChildren(...nodes: Record<string, unknown>[]) {
        this.children = [...nodes];
        this.childNodes = [...nodes];
        const parts = nodes.map((c) => String(c.textContent ?? ''));
        this.textContent = parts.join('\n');
        this.innerText = parts.join('\n');
      },
      querySelectorAll: () => [],
      querySelector: () => null,
      getBoundingClientRect: () => ({ width: 320, height: 48, top: 600, left: 200 }),
      focus() {},
      scrollIntoView() {},
      click() {
        if (tag === 'button') {
          sendClicks += 1;
          editorWritten = String(editorEl.innerText);
        }
      },
      remove() {},
      dispatchEvent(ev: { type?: string }) {
        if (ev.type === 'paste') {
          // Simulate broken paste dropping the short middle line while keeping >90% length + tail
          if (this === editorEl) {
            this.innerText = 'Line 1 long intro padding text\nLine 3 final mandatory trailing suffix 1234567890';
            this.textContent = this.innerText;
          } else {
            this.innerText = 'Dark cinematic synth bassline\n120 BPM sharp percussion tail ending';
            this.textContent = this.innerText;
          }
        }
        return true;
      },
    };
    return el;
  };

  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  let timersDisposed = false;
  const trackedSetTimeout = (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (timersDisposed) return 0 as unknown as ReturnType<typeof setTimeout>;
    const id = setTimeout(() => {
      activeTimers.delete(id);
      if (!timersDisposed) fn(...args);
    }, ms);
    id.unref?.();
    activeTimers.add(id);
    return id;
  };
  const trackedClearTimeout = (id: ReturnType<typeof setTimeout>) => {
    activeTimers.delete(id);
    clearTimeout(id);
  };
  const clearAllTrackedTimers = () => {
    timersDisposed = true;
    for (const id of activeTimers) clearTimeout(id);
    activeTimers.clear();
  };

  const editorEl = createEl('div', { contenteditable: 'true', role: 'textbox' });
  const sendBtnEl = createEl('button', { 'aria-label': 'Send message' });
  const busyEl = createEl('div', { 'aria-busy': 'true' });

  let geminiListener: RuntimeMsgListener | null = null;
  const gSandbox: Record<string, unknown> = {
    window: {
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      getSelection: () => ({ removeAllRanges: () => {}, addRange: () => {} }),
    },
    document: {
      body: createEl('body'),
      createElement: (t: string) => createEl(t),
      createTextNode: (v: string) => ({ nodeType: 3, textContent: v, nodeValue: v }),
      createRange: () => ({ selectNodeContents() {}, collapse() {} }),
      querySelectorAll: (sel: string) => {
        if (sel.includes('textbox')) return [editorEl];
        if (sel.includes('send')) return [sendBtnEl];
        if (sel.includes('aria-busy')) return busyActive ? [busyEl] : [];
        return [];
      },
    },
    location: { href: 'https://gemini.google.com/app/test-busy' },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    Event: class { type: string; constructor(t: string) { this.type = t; } },
    InputEvent: class { type: string; constructor(t: string) { this.type = t; } },
    KeyboardEvent: class { type: string; constructor(t: string) { this.type = t; } },
    ClipboardEvent: class { type: string; constructor(t: string) { this.type = t; } },
    DataTransfer: class { setData() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    chrome: {
      runtime: {
        lastError: null,
        sendMessage: (_p: unknown, cb?: () => void) => cb?.(),
        onMessage: {
          addListener: (fn: RuntimeMsgListener) => { geminiListener = fn; },
          removeListener: () => { geminiListener = null; },
        },
      },
    },
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    Date,
    Math,
    Promise,
    Error,
    Array,
    Set,
    Map,
    RegExp,
    JSON,
    String,
    Number,
    Boolean,
    Object,
  };
  gSandbox.globalThis = gSandbox;
  gSandbox.self = gSandbox;
  vm.runInNewContext(geminiScript, gSandbox);

  setTimeout(() => {
    busyActive = false;
  }, 300);

  const promptWithShortMiddle =
    'Line 1 long intro padding text\nUSE FOREIGN ACTORS\nLine 3 final mandatory trailing suffix 1234567890';
  await new Promise<void>((resolve) => {
    geminiListener?.(
      {
        type: 'ext:start_prompt',
        requestId: 'req_busy_test',
        prompt: promptWithShortMiddle,
        attachments: [],
        expectImage: false,
      },
      {},
      () => resolve(),
    );
  });

  for (let i = 0; i < 30 && sendClicks === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 60));
  }
  (gSandbox.__stagecutGeminiCleanup as (() => void) | undefined)?.();

  assert.equal(sendClicks, 1, 'Gemini must wait through temporary aria-busy and send once');
  assert.ok(
    editorWritten.includes('USE FOREIGN ACTORS'),
    'Exact full-text check must catch dropped middle instruction and rewrite full prompt',
  );

  // Test 2: Flow Music contenteditable must reject dropped middle line and restore full prompt
  let musicSubmittedText = '';
  const musicInput = createEl('div', { contenteditable: 'true', role: 'textbox' });
  const musicBtn = createEl('button', { 'aria-label': 'Generate' });
  musicBtn.textContent = 'Generate';
  musicBtn.click = () => {
    musicSubmittedText = String(musicInput.innerText);
  };
  let musicListener: RuntimeMsgListener | null = null;
  const mSandbox: Record<string, unknown> = {
    window: {
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    },
    document: {
      body: createEl('body'),
      createElement: (t: string) => createEl(t),
      createTextNode: (v: string) => ({ nodeType: 3, textContent: v, nodeValue: v }),
      querySelectorAll: (sel: string) => {
        if (sel.includes('textbox') || sel.includes('contenteditable')) return [musicInput];
        if (sel.includes('button')) return [musicBtn];
        return [];
      },
    },
    location: { href: 'https://www.flowmusic.app/' },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    Event: class { type: string; constructor(t: string) { this.type = t; } },
    InputEvent: class { type: string; constructor(t: string) { this.type = t; } },
    KeyboardEvent: class { type: string; constructor(t: string) { this.type = t; } },
    ClipboardEvent: class { type: string; constructor(t: string) { this.type = t; } },
    DataTransfer: class { setData() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    chrome: {
      runtime: {
        lastError: null,
        sendMessage: (_p: unknown, cb?: () => void) => cb?.(),
        onMessage: {
          addListener: (fn: RuntimeMsgListener) => { musicListener = fn; },
          removeListener: () => { musicListener = null; },
        },
      },
    },
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    Date,
    Math,
    Promise,
    Error,
    Array,
    Set,
    Map,
    RegExp,
    JSON,
    String,
    Number,
    Boolean,
    Object,
  };
  mSandbox.globalThis = mSandbox;
  mSandbox.self = mSandbox;
  vm.runInNewContext(musicScript, mSandbox);

  const musicPrompt = 'Dark cinematic synth bassline\nNO VOCALS\n120 BPM sharp percussion tail ending';
  await new Promise<void>((resolve) => {
    musicListener?.(
      { type: 'ext:flow_music_generate', requestId: 'req_music_1', prompt: musicPrompt },
      {},
      () => resolve(),
    );
  });
  for (let i = 0; i < 30 && !musicSubmittedText; i += 1) {
    await new Promise((r) => setTimeout(r, 60));
  }
  (mSandbox.__stagecutFlowMusicCleanup as (() => void) | undefined)?.();
  clearAllTrackedTimers();
  assert.ok(musicSubmittedText.includes('NO VOCALS'), 'Flow Music must preserve middle line via exact check');
});
