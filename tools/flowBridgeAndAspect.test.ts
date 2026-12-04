import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const REPO_ROOT = process.cwd();

interface MockRect {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

interface MockNode {
  nodeType: number;
  tagName: string;
  attributes: Record<string, string>;
  children: MockNode[];
  childNodes: MockNode[];
  parentNode: MockNode | null;
  parentElement: MockNode | null;
  isConnected: boolean;
  style: Record<string, string>;
  disabled?: boolean;
  readOnly?: boolean;
  value?: string;
  innerText: string;
  textContent: string;
  nodeValue?: string;
  isContentEditable?: boolean;
  className: string;
  clickCount: number;
  focusCount: number;
  blurCount: number;
  rect: MockRect;
  appendChild: (child: MockNode) => MockNode;
  replaceChildren: (...nodes: MockNode[]) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  hasAttribute: (k: string) => boolean;
  contains: (other: unknown) => boolean;
  closest: (sel: string) => MockNode | null;
  querySelectorAll: (sel: string) => MockNode[];
  querySelector: (sel: string) => MockNode | null;
  getBoundingClientRect: () => MockRect;
  focus: () => void;
  blur: () => void;
  click: () => void;
  dispatchEvent: (ev: Record<string, unknown>) => boolean;
}

type RuntimeMsgListener = (
  msg: unknown,
  sender: unknown,
  sendResponse: (res: Record<string, unknown>) => void,
) => unknown;

function makeRect(left: number, top: number, width: number, height: number): MockRect {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function matchesSimpleSelector(node: MockNode, selector: string): boolean {
  const parts = selector
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const part of parts) {
    if (part === '*') return true;
    const tagLower = node.tagName.toLowerCase();
    if (part === tagLower) return true;
    if (part === 'textarea:not([readonly])' && tagLower === 'textarea' && !node.readOnly) return true;
    if (part.startsWith('textarea[placeholder*=') && tagLower === 'textarea') {
      const m = part.match(/placeholder\*="([^"]+)"/i);
      const ph = node.attributes.placeholder ?? '';
      if (m && ph.toLowerCase().includes(m[1]!.toLowerCase())) return true;
    }
    if (part.startsWith('[') && part.endsWith(']')) {
      const inner = part.slice(1, -1);
      if (inner.includes('=')) {
        const [k, rawV] = inner.split('=');
        const v = (rawV ?? '').replace(/^["']|["']$/g, '');
        if ((node.attributes[k!] ?? null) === v) return true;
      } else if (inner in node.attributes) {
        return true;
      }
    }
    if (part === '[role="textbox"][contenteditable]') {
      if (node.attributes.role === 'textbox' && 'contenteditable' in node.attributes) return true;
    }
    if (part === 'a[href*="accounts.google.com"]' && tagLower === 'a') {
      if ((node.attributes.href ?? '').includes('accounts.google.com')) return true;
    }
  }
  return false;
}

test('flow-content.js v2.3.2 handles Trash blur recovery, DOM fill fallback, and Nano Banana Pro 9:16->16:9 popover', async () => {
  const flowScript = await fs.readFile(
    path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge', 'content', 'flow-content.js'),
    'utf8',
  );
  assert.match(flowScript, /FLOW_SCRIPT_VERSION\s*=\s*['"]2\.4\.3['"]/);

  const createNode = (
    tagName: string,
    rect: MockRect,
    opts: {
      attrs?: Record<string, string>;
      text?: string;
      isContentEditable?: boolean;
      value?: string;
    } = {},
  ): MockNode => {
    const node: MockNode = {
      nodeType: tagName === '#text' ? 3 : 1,
      tagName: tagName.toUpperCase(),
      attributes: { ...(opts.attrs ?? {}) },
      children: [],
      childNodes: [],
      parentNode: null,
      parentElement: null,
      isConnected: true,
      style: {},
      className: opts.attrs?.class ?? '',
      value: opts.value,
      innerText: opts.text ?? '',
      textContent: opts.text ?? '',
      nodeValue: tagName === '#text' ? opts.text ?? '' : undefined,
      isContentEditable: opts.isContentEditable,
      clickCount: 0,
      focusCount: 0,
      blurCount: 0,
      rect,
      appendChild(child: MockNode) {
        child.parentNode = this;
        child.parentElement = this;
        this.children.push(child);
        this.childNodes.push(child);
        if (child.textContent) {
          this.textContent = `${this.textContent}${child.textContent}`;
          this.innerText = this.textContent;
        }
        return child;
      },
      replaceChildren(...nodes: MockNode[]) {
        this.children = [];
        this.childNodes = [];
        for (const n of nodes) {
          n.parentNode = this;
          n.parentElement = this;
          this.children.push(n);
          this.childNodes.push(n);
        }
        this.textContent = nodes.map((n) => n.textContent).join('\n');
        this.innerText = this.textContent;
      },
      setAttribute(k: string, v: string) {
        this.attributes[k] = String(v);
      },
      getAttribute(k: string) {
        return this.attributes[k] ?? null;
      },
      hasAttribute(k: string) {
        return k in this.attributes;
      },
      contains(other: unknown): boolean {
        if (other === this) return true;
        return this.children.some((c) => c.contains(other));
      },
      closest(sel: string) {
        let curr: MockNode | null = this;
        while (curr) {
          if (matchesSimpleSelector(curr, sel)) return curr;
          curr = curr.parentElement;
        }
        return null;
      },
      querySelectorAll(sel: string): MockNode[] {
        const out: MockNode[] = [];
        const walk = (root: MockNode): void => {
          for (const child of root.children) {
            if (matchesSimpleSelector(child, sel)) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel: string): MockNode | null {
        return this.querySelectorAll(sel)[0] ?? null;
      },
      getBoundingClientRect() {
        return this.rect;
      },
      focus() {
        this.focusCount += 1;
        fakeDoc.activeElement = this;
      },
      blur() {
        this.blurCount += 1;
        if (fakeDoc.activeElement === this) {
          fakeDoc.activeElement = body;
        }
      },
      click() {
        this.clickCount += 1;
      },
      dispatchEvent() {
        return true;
      },
    };
    if (opts.text && tagName !== '#text') {
      const txt = createNode('#text', rect, { text: opts.text });
      txt.parentNode = node;
      txt.parentElement = node;
      node.childNodes.push(txt);
    }
    return node;
  };

  const body = createNode('body', makeRect(0, 0, 1280, 800));
  const toastUndoBtn = createNode('button', makeRect(1020, 120, 64, 32), { text: '撤销' });
  const composerRow = createNode('div', makeRect(300, 680, 680, 84));
  const textareaPrompt = createNode('textarea', makeRect(360, 690, 320, 44), {
    attrs: { placeholder: '您希望创作什么？' },
    value: '',
  });

  // Modern Google Flow model pill with portrait SVG `<rect width="10" height="16">`
  const specPill = createNode('button', makeRect(700, 710, 180, 36), {
    attrs: { 'aria-haspopup': 'dialog' },
    text: 'Nano Banana Pro x4',
  });
  const portraitSvg = createNode('svg', makeRect(810, 718, 16, 16));
  portraitSvg.appendChild(
    createNode('rect', makeRect(813, 719, 10, 16), {
      attrs: { width: '10', height: '16' },
    }),
  );
  specPill.appendChild(portraitSvg);

  const submitBtn = createNode('button', makeRect(900, 710, 36, 36), {
    attrs: { 'aria-label': '生成' },
    text: '→',
  });
  submitBtn.disabled = true;

  // Popover dialog with 16:9 landscape button
  const popoverDialog = createNode('div', makeRect(640, 500, 260, 190), {
    attrs: { role: 'dialog', 'data-state': 'open' },
  });
  const btnImageMode = createNode('button', makeRect(652, 516, 100, 32), {
    attrs: { role: 'tab' },
    text: '图片',
  });
  const btnLandscape = createNode('button', makeRect(760, 570, 92, 32), {
    attrs: { role: 'radio' },
    text: '16:9 横向',
  });
  popoverDialog.appendChild(btnImageMode);
  popoverDialog.appendChild(btnLandscape);

  body.appendChild(toastUndoBtn);
  body.appendChild(composerRow);
  composerRow.appendChild(textareaPrompt);
  composerRow.appendChild(specPill);
  composerRow.appendChild(submitBtn);
  body.appendChild(popoverDialog);

  const fakeDoc: {
    body: MockNode;
    activeElement: MockNode;
    querySelectorAll: (sel: string) => MockNode[];
    createElement: (tag: string) => MockNode;
  } = {
    body,
    activeElement: toastUndoBtn,
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    createElement: (tag: string) => createNode(tag, makeRect(360, 690, 300, 20)),
  };

  class FakeEvent {
    type: string;
    constructor(type: string, init: Record<string, unknown> = {}) {
      this.type = type;
      Object.assign(this, init);
    }
  }
  class FakeDataTransfer {
    private map = new Map<string, string>();
    setData(k: string, v: string) {
      this.map.set(k, v);
    }
    getData(k: string) {
      return this.map.get(k) ?? '';
    }
  }

  let registeredListener: RuntimeMsgListener | null = null;
  const sandbox: Record<string, unknown> = {
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      getComputedStyle: () => ({
        display: 'block',
        visibility: 'visible',
        pointerEvents: 'auto',
        opacity: '1',
      }),
      getSelection: () => ({ removeAllRanges: () => {}, addRange: () => {} }),
      HTMLTextAreaElement: function HTMLTextAreaElement() {},
      HTMLInputElement: function HTMLInputElement() {},
    },
    document: fakeDoc,
    location: {
      href: 'https://flow.google.com/project/test-proj',
      pathname: '/project/test-proj',
    },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    Event: FakeEvent,
    InputEvent: FakeEvent,
    PointerEvent: FakeEvent,
    MouseEvent: FakeEvent,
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
    setTimeout,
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
    parseFloat,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  vm.runInNewContext(flowScript, sandbox);
  const listener = registeredListener as RuntimeMsgListener | null;
  assert.ok(listener, 'flow-content.js should register runtime listener');

  const callMsg = (msg: Record<string, unknown>): Record<string, unknown> => {
    let captured: Record<string, unknown> = {};
    listener(msg, {}, (res) => {
      captured = res;
    });
    return captured;
  };

  // 1. Pill detection for modern `Nano Banana Pro x4` (image mode + portrait SVG -> '9:16')
  const uiState = callMsg({ type: 'ext:locate_flow_ui' });
  assert.equal(uiState.specPillMode, 'image');
  assert.equal(uiState.specPillAspect, '9:16');

  // 2. Popover locates & DOM-clicks `16:9 横向`
  const pop = callMsg({
    type: 'ext:locate_flow_popover',
    mode: 'image',
    aspectRatio: '16:9',
    alsoClickDom: true,
  });
  assert.ok(pop.ratioPoint, 'Expected ratioPoint for 16:9 landscape option');
  assert.equal(btnLandscape.clickCount, 1, 'alsoClickDom should click 16:9 option cleanly');

  // 3. After moving items to Trash (focus on toast Undo button), ext:focus_flow_prompt clears blur & focuses editor
  assert.equal(fakeDoc.activeElement, toastUndoBtn);
  callMsg({ type: 'ext:focus_flow_prompt' });
  assert.equal(toastUndoBtn.blurCount, 1, 'Trash toast button must be blurred');
  assert.equal(fakeDoc.activeElement, textareaPrompt, 'Prompt textarea must hold focus');

  // 4. Simulated missed CDP insertText triggers DOM fill fallback & enables submit click
  const promptText =
    'Empty architectural cinema master set establishing shot, aspect ratio 16:9, zero text.';
  const filled = callMsg({ type: 'ext:ensure_flow_prompt_filled', prompt: promptText });
  assert.equal(filled.filled, true, 'DOM fill fallback must mark filled=true');
  assert.equal(textareaPrompt.value, promptText);

  submitBtn.disabled = false;
  // Move Trash toast "撤销" onto the exact same horizontal row to the right of submitBtn!
  toastUndoBtn.rect = makeRect(960, 710, 64, 36);
  const submitted = callMsg({ type: 'ext:click_flow_submit_dom' });
  assert.equal(submitted.clicked, true);
  assert.equal(submitBtn.clickCount, 1, 'Must click composer submit arrow button');
  assert.equal(toastUndoBtn.clickCount, 0, 'Must NEVER click same-row Toast Undo button');

  // 4b. Stale draft sharing the same 24-char prefix must be overwritten completely
  const stalePrefixPrompt =
    'Empty architectural cinema master set establishing shot, OLD WRONG TAIL 9:16';
  const freshTailPrompt =
    'Empty architectural cinema master set establishing shot, NEW CORRECT TAIL 16:9';
  textareaPrompt.value = stalePrefixPrompt;
  const overwritten = callMsg({ type: 'ext:ensure_flow_prompt_filled', prompt: freshTailPrompt });
  assert.equal(overwritten.filled, true);
  assert.equal(overwritten.usedFallback, true, 'Matching only 24-char prefix must trigger full overwrite');
  assert.equal(textareaPrompt.value, freshTailPrompt);

  // 5. Verify `[role="textbox"][contenteditable="true"]` also fills cleanly without execCommand
  textareaPrompt.parentElement = null;
  composerRow.children = [specPill, submitBtn];
  const editableBox = createNode('div', makeRect(360, 690, 320, 44), {
    attrs: { role: 'textbox', contenteditable: 'true' },
    isContentEditable: true,
  });
  composerRow.appendChild(editableBox);
  const editableFilled = callMsg({
    type: 'ext:ensure_flow_prompt_filled',
    prompt: '16:9 interrogation hall line 1\nSecond line camera instruction',
  });
  assert.equal(editableFilled.filled, true, 'Contenteditable editor must fill cleanly');
  assert.match(String(editableFilled.promptCurrentText), /Second line camera instruction/);

  // Check Veo pill detection
  specPill.textContent = 'Veo 3.1 - Fast x2';
  specPill.innerText = 'Veo 3.1 - Fast x2';
  const videoUi = callMsg({ type: 'ext:locate_flow_ui' });
  assert.equal(videoUi.specPillMode, 'video');

  const cleanup = sandbox.__stagecutFlowCleanup as (() => void) | undefined;
  cleanup?.();
});

test('alignPromptAspectRatio and cascadeProjectAspectRatioChange convert 9:16 project to 16:9 while preserving video candidates', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-aspect-cascade-'));
  process.env.STAGECUT_PROJECTS_ROOT = temp;
  t.after(async () => {
    await fs.rm(temp, { recursive: true, force: true });
  });

  const projectStore = await import('../src/server/services/projectStore');
  const coachService = await import('../src/server/services/geminiCoachService');

  const aligned = coachService.alignPromptAspectRatio(
    '[Veo 3.1 · 9:16 (1080x1920) · WS] Aspect Ratio: 9:16 (1080x1920), aspect ratio 9:16 (1080x1920), [Optical Lens & Film Stock: 35mm WS, 9:16 24fps, grain], timestamp 19:16, 24fps.',
    '16:9',
  );
  assert.ok(aligned.includes('[Veo 3.1 · 16:9 (1920x1080) · WS]'));
  assert.ok(aligned.includes('Aspect Ratio: 16:9 (1920x1080)'));
  assert.ok(aligned.includes('aspect ratio 16:9 (1920x1080)'));
  assert.ok(aligned.includes('16:9 24fps'));
  assert.ok(aligned.includes('timestamp 19:16, 24fps'), 'Must not corrupt 19:16 into 116:9');
  assert.doesNotMatch(aligned, /(?<!\d)9:16/);

  const project = await projectStore.createProject({
    title: '画幅联动测试',
    aspectRatio: '9:16',
  });
  const ep = project.defaultEpisodeId;

  await coachService.initCoachSession(project.id, {
    episodeId: ep,
    rawPremise: '两名特工在灰阶审讯室对峙，监控墙外下着冷雨。',
    shotCount: 4,
    preferGeminiWeb: false,
  });

  // Attach a pre-existing video candidate on shot_01 to ensure cascade keeps renders intact
  const sbBefore = await projectStore.getStoryboard(project.id, ep);
  const firstShot = sbBefore.shots[0]!;
  await projectStore.saveStoryboard(project.id, ep, {
    ...sbBefore,
    shots: sbBefore.shots.map((shot, idx) =>
      idx === 0
        ? {
            ...shot,
            videoCandidates: [
              {
                id: 'vid_keep_me',
                path: '05_Flow动态视频原片/keep_shot_01.mp4',
                source: 'flow',
                createdAt: new Date().toISOString(),
              },
            ],
            activeVideoId: 'vid_keep_me',
          }
        : shot,
    ),
  });
  assert.ok(firstShot.veoPrompt.includes('9:16'), 'Starter shot prompt should start as 9:16');

  // Add custom 4th camera in stage_layout and custom action card + locked step status in gemini_coach
  const layoutBefore = await projectStore.getStageLayout(project.id, ep, 'sc01');
  await projectStore.saveStageLayout(project.id, ep, 'sc01', {
    ...layoutBefore,
    cameras: [
      ...layoutBefore.cameras,
      {
        id: 'cam_custom_4',
        name: '手工低角度机位',
        preset: 'low_angle',
        focalLengthMm: 24 as unknown as 35,
        position: [0.5, 0.4, 2.1],
        target: [0, 1.4, -0.3],
      },
    ],
  });
  const coachBefore = await coachService.getCoachSession(project.id, ep);
  assert.ok(coachBefore);
  coachBefore.steps[0]!.actions.push({
    id: 'custom_user_action_1',
    kind: 'copy_prompt',
    title: '手工自定义卡片',
    targetRole: 'general',
    promptOrCode: 'Custom shot card aspect ratio 9:16',
    status: 'idle',
  });
  const step10 = coachBefore.steps.find((s) => s.stepNumber === 10);
  if (step10) step10.status = 'locked';
  await coachService.saveCoachSession(coachBefore);

  const updated = await projectStore.updateProject(project.id, { aspectRatio: '16:9' });
  assert.equal(updated?.aspectRatio, '16:9');
  await coachService.cascadeProjectAspectRatioChange(project.id);

  const sessionAfter = await coachService.getCoachSession(project.id, ep);
  assert.ok(sessionAfter, 'Coach session must exist after cascade');
  assert.equal(sessionAfter.aspectRatio, '16:9');

  const step1Action = sessionAfter.steps.find((s) => s.stepNumber === 1)?.actions[0];
  const customActionAfter = sessionAfter.steps
    .find((s) => s.stepNumber === 1)
    ?.actions.find((a) => a.id === 'custom_user_action_1');
  const step5Action = sessionAfter.steps.find((s) => s.stepNumber === 5)?.actions[0];
  const step8Action = sessionAfter.steps.find((s) => s.stepNumber === 8)?.actions[0];
  const step10After = sessionAfter.steps.find((s) => s.stepNumber === 10);
  assert.match(step1Action?.promptOrCode ?? '', /16:9 \(1920x1080\)/);
  assert.ok(customActionAfter, 'Custom action card must survive aspect-ratio cascade');
  assert.match(customActionAfter.promptOrCode, /aspect ratio 16:9/);
  assert.equal(step10After?.status, 'locked', 'Locked step status must be preserved across cascade');
  assert.match(step5Action?.promptOrCode ?? '', /aspect ratio 16:9/i);
  assert.match(step8Action?.promptOrCode ?? '', /Aspect ratio 16:9/i);
  assert.doesNotMatch(step5Action?.promptOrCode ?? '', /9:16/);
  assert.doesNotMatch(step8Action?.promptOrCode ?? '', /9:16/);

  const layoutAfter = await projectStore.getStageLayout(project.id, ep, 'sc01');
  assert.ok(
    layoutAfter.cameras.some((c) => c.id === 'cam_custom_4'),
    'Custom 4th camera must survive aspect-ratio cascade',
  );

  const sbAfter = await projectStore.getStoryboard(project.id, ep);
  assert.match(sbAfter.shots[0]?.veoPrompt ?? '', /16:9/);
  assert.doesNotMatch(sbAfter.shots[0]?.veoPrompt ?? '', /9:16/);
  assert.equal(
    sbAfter.shots[0]?.videoCandidates[0]?.id,
    'vid_keep_me',
    'Cascade must preserve existing videoCandidates',
  );

  // Script Workshop creating Ep 2 with 2.39:1 must cascade Ep 1 coach & storyboard too
  const workshop = await import('../src/server/services/scriptWorkshopService');
  await workshop.runScriptWorkshop({
    projectId: project.id,
    mode: 'idea2drama',
    sourceText: '第二集在霓虹雨巷爆发追逐，主角拦截了押送车。',
    createNewEpisode: true,
    episodeTitle: '第 2 集',
    aspectRatio: '2.39:1',
    targetShotCount: 4,
  });
  const ep1CoachAfterWorkshop = await coachService.getCoachSession(project.id, ep);
  const ep1SbAfterWorkshop = await projectStore.getStoryboard(project.id, ep);
  assert.equal(ep1CoachAfterWorkshop?.aspectRatio, '2.39:1');
  assert.match(ep1SbAfterWorkshop.shots[0]?.veoPrompt ?? '', /2\.39:1/);
});

test('service-worker driveFlowTabViaComputerUse submits at most once, blocks aspect mismatch, and refuses disabled submit', async () => {
  const swScript = await fs.readFile(
    path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge', 'background', 'service-worker.js'),
    'utf8',
  );
  assert.match(swScript, /EXTENSION_VERSION\s*=\s*['"]\d+\.\d+\.\d+['"]/);

  type FlowScenario = 'single_click_keeps_draft' | 'disabled_submit' | 'aspect_stuck_916';
  let scenario: FlowScenario = 'single_click_keeps_draft';
  let cdpSubmitClicks = 0;
  let domSubmitClicks = 0;
  let cdpEnterCount = 0;
  let submittedOnce = false;

  const sandbox: Record<string, unknown> = {
    __STAGECUT_TEST_NO_BOOTSTRAP: true,
    chrome: {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        session: { get: async () => ({}), set: async () => {} },
      },
      alarms: {
        get: async () => null,
        create: async () => {},
        onAlarm: { addListener() {} },
      },
      runtime: {
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        onMessage: { addListener() {} },
      },
      windows: { get: async () => ({ state: 'normal' }), update: async () => {} },
      debugger: {
        attach: async () => {},
        detach: async () => {},
        sendCommand: async (_target: unknown, method: string, params: Record<string, unknown> = {}) => {
          if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') {
            if (params.x === 918 && params.y === 728) {
              cdpSubmitClicks += 1;
              submittedOnce = true;
            }
          }
          if (method === 'Input.dispatchKeyEvent' && params.key === 'Enter' && params.type === 'rawKeyDown') {
            cdpEnterCount += 1;
          }
          return {};
        },
      },
      tabs: {
        onUpdated: { addListener() {}, removeListener() {} },
        onRemoved: { addListener() {} },
        sendMessage: async (_tabId: number, payload: Record<string, unknown>) => {
          if (payload.type === 'ext:locate_flow_project_entry') {
            return { ok: true, inProject: true, point: null };
          }
          if (payload.type === 'ext:locate_flow_popover') {
            return { ok: true, modePoint: null, ratioPoint: { x: 800, y: 580 }, debugLabels: [] };
          }
          if (payload.type === 'ext:focus_flow_prompt') {
            return { ok: true, promptPoint: { x: 440, y: 710 } };
          }
          if (payload.type === 'ext:ensure_flow_prompt_filled') {
            return {
              ok: true,
              filled: true,
              promptCurrentText: String(payload.prompt ?? ''),
              submitPoint: { x: 918, y: 728 },
              submitDisabled: scenario === 'disabled_submit',
            };
          }
          if (payload.type === 'ext:click_flow_submit_dom') {
            domSubmitClicks += 1;
            return { ok: true, clicked: true };
          }
          if (payload.type === 'ext:locate_flow_ui') {
            return {
              ok: true,
              inProject: true,
              signInVisible: false,
              promptPoint: { x: 440, y: 710 },
              promptCurrentText: 'Test prompt draft stays visible',
              specPillPoint: { x: 780, y: 728 },
              specPillText: 'Nano Banana Pro x4',
              specPillMode: 'image',
              specPillAspect: scenario === 'aspect_stuck_916' ? '9:16' : '16:9',
              submitPoint: { x: 918, y: 728 },
              submitDisabled: scenario === 'disabled_submit',
              generatingIndicatorVisible: scenario === 'single_click_keeps_draft' && submittedOnce,
              baselineImageUrls: [],
              baselineVideoUrls: [],
              baselineImageCount: 0,
              baselineVideoCount: 0,
            };
          }
          return { ok: true };
        },
      },
    },
    setTimeout: (fn: () => void) => {
      fn();
      return 1;
    },
    clearTimeout() {},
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
    URL,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.runInNewContext(swScript, sandbox);

  const exportsObj = sandbox.__stagecutSwExports as {
    driveFlowTabViaComputerUse: (
      tabId: number,
      opts: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
  };

  // A: Accepted request keeping draft text + showing spinner -> MUST click submit ONCE, zero DOM re-click
  scenario = 'single_click_keeps_draft';
  cdpSubmitClicks = 0;
  domSubmitClicks = 0;
  submittedOnce = false;
  const resA = await exportsObj.driveFlowTabViaComputerUse(1, {
    mode: 'image',
    prompt: '16:9 scene prompt',
    aspectRatio: '16:9',
    autoSubmit: true,
  });
  assert.equal(resA.submitted, true);
  assert.equal(cdpSubmitClicks, 1, 'Must click submit at most once');
  assert.equal(domSubmitClicks, 0, 'Must NOT fire duplicate DOM click');

  // B: Disabled submit button -> MUST NOT press Enter and MUST return submitted=false
  scenario = 'disabled_submit';
  cdpSubmitClicks = 0;
  domSubmitClicks = 0;
  cdpEnterCount = 0;
  const resB = await exportsObj.driveFlowTabViaComputerUse(1, {
    mode: 'image',
    prompt: '16:9 scene prompt',
    aspectRatio: '16:9',
    autoSubmit: true,
  });
  assert.equal(resB.submitted, false);
  assert.equal(cdpSubmitClicks, 0);
  assert.equal(cdpEnterCount, 0, 'Must not blindly press Enter on disabled submit');

  // C: Aspect ratio stuck on 9:16 when 16:9 requested -> MUST inject prompt and block submit
  scenario = 'aspect_stuck_916';
  cdpSubmitClicks = 0;
  domSubmitClicks = 0;
  const resC = await exportsObj.driveFlowTabViaComputerUse(1, {
    mode: 'image',
    prompt: '16:9 scene prompt',
    aspectRatio: '16:9',
    autoSubmit: true,
  });
  assert.equal(resC.submitted, false, 'Must refuse to submit when confirmed aspect ratio mismatches');
  assert.equal(resC.injected, true);
  assert.equal(cdpSubmitClicks, 0);
});

test('service-worker verifies Flow reference attachments, triggers CDP file chooser fallback, and pauses submit when refs fail to attach', async () => {
  const swScript = await fs.readFile(
    path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge', 'background', 'service-worker.js'),
    'utf8',
  );

  type AttachMode = 'fail_attach' | 'cdp_plus_upload';
  let attachMode: AttachMode = 'fail_attach';
  let cdpSubmitClicks = 0;
  let composerRefCount = 0;
  let submittedOnce = false;
  let receivedFilePaths: string[] = [];
  let interceptEnabled = false;
  let driveStartCount = 0;
  let driveEndCount = 0;
  let onDebuggerEvent: ((source: { tabId: number }, method: string, params: Record<string, unknown>) => void) | null = null;

  const sandbox: Record<string, unknown> = {
    __STAGECUT_TEST_NO_BOOTSTRAP: true,
    chrome: {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        session: { get: async () => ({}), set: async () => {} },
      },
      alarms: {
        get: async () => null,
        create: async () => {},
        onAlarm: { addListener() {} },
      },
      runtime: {
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        onMessage: { addListener() {} },
      },
      windows: { get: async () => ({ state: 'normal' }), update: async () => {} },
      debugger: {
        attach: async () => {},
        detach: async () => {},
        onEvent: {
          addListener: (fn: (source: { tabId: number }, method: string, params: Record<string, unknown>) => void) => {
            onDebuggerEvent = fn;
          },
          removeListener: () => {
            onDebuggerEvent = null;
          },
        },
        sendCommand: async (_target: unknown, method: string, params: Record<string, unknown> = {}) => {
          if (method === 'Page.setInterceptFileChooserDialog') {
            interceptEnabled = Boolean(params.enabled);
          }
          if (method === 'DOM.setFileInputFiles') {
            const files = Array.isArray(params.files) ? (params.files as string[]) : [];
            receivedFilePaths = files;
            composerRefCount += files.length;
          }
          if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') {
            if (params.x === 918 && params.y === 728) {
              cdpSubmitClicks += 1;
              submittedOnce = true;
            }
            if (attachMode === 'cdp_plus_upload' && params.x === 330 && params.y === 610 && interceptEnabled) {
              onDebuggerEvent?.({ tabId: 1 }, 'Page.fileChooserOpened', {
                backendNodeId: 777,
                mode: 'selectMultiple',
              });
            }
          }
          return {};
        },
      },
      tabs: {
        onUpdated: { addListener() {}, removeListener() {} },
        onRemoved: { addListener() {} },
        sendMessage: async (_tabId: number, payload: Record<string, unknown>) => {
          if (payload.type === 'ext:flow_drive_start') {
            driveStartCount += 1;
            return { ok: true };
          }
          if (payload.type === 'ext:flow_drive_end') {
            driveEndCount += 1;
            return { ok: true };
          }
          if (payload.type === 'ext:locate_flow_project_entry') {
            return { ok: true, inProject: true, point: null };
          }
          if (payload.type === 'ext:attach_flow_files') {
            return {
              ok: true,
              attached: false,
              addedCount: 0,
              attachedCount: composerRefCount,
              baselineCount: composerRefCount,
              afterCount: composerRefCount,
              uploadingCount: 0,
              method: 'none',
            };
          }
          if (payload.type === 'ext:locate_flow_upload_trigger') {
            return {
              ok: true,
              hasFileInput: false,
              uploadPoint: attachMode === 'cdp_plus_upload' ? { x: 330, y: 610 } : null,
              confirmPoint: null,
            };
          }
          if (payload.type === 'ext:count_flow_composer_refs') {
            return { ok: true, attachedCount: composerRefCount, uploadingCount: 0 };
          }
          if (payload.type === 'ext:focus_flow_prompt') {
            return { ok: true, promptPoint: { x: 440, y: 710 } };
          }
          if (payload.type === 'ext:ensure_flow_prompt_filled') {
            return {
              ok: true,
              filled: true,
              promptCurrentText: String(payload.prompt ?? ''),
              submitPoint: { x: 918, y: 728 },
              submitDisabled: false,
            };
          }
          if (payload.type === 'ext:locate_flow_ui') {
            return {
              ok: true,
              inProject: true,
              signInVisible: false,
              promptPoint: { x: 440, y: 710 },
              promptCurrentText: 'Shot01 prompt',
              specPillPoint: { x: 780, y: 728 },
              specPillText: 'Nano Banana Pro x4',
              specPillMode: 'image',
              specPillAspect: '16:9',
              plusPoint: { x: 260, y: 728 },
              submitPoint: { x: 918, y: 728 },
              submitDisabled: false,
              composerRefCount,
              composerUploadingCount: 0,
              generatingIndicatorVisible: submittedOnce,
              baselineImageUrls: composerRefCount > 0 ? ['https://flow.google.com/uploaded_ref_1.webp', 'https://flow.google.com/uploaded_ref_2.webp'] : [],
              baselineVideoUrls: [],
              baselineImageCount: composerRefCount,
              baselineVideoCount: 0,
            };
          }
          return { ok: true };
        },
      },
    },
    setTimeout: (fn: () => void) => {
      fn();
      return 1;
    },
    clearTimeout() {},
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
    URL,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.runInNewContext(swScript, sandbox);

  const exportsObj = sandbox.__stagecutSwExports as {
    driveFlowTabViaComputerUse: (
      tabId: number,
      opts: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
  };

  const mockAttachments = [
    {
      fileName: 'arthur_2x2.webp',
      mimeType: 'image/webp',
      dataBase64: 'AA==',
      localPath: 'C:\\projects\\demo\\arthur_2x2.webp',
    },
    {
      fileName: 'hall_master.webp',
      mimeType: 'image/webp',
      dataBase64: 'AA==',
      localPath: 'C:\\projects\\demo\\hall_master.webp',
    },
  ];

  // Case 1: When Flow refuses all attachment methods (0/2 mounted), MUST NOT click submit and MUST fill prompt + warn
  attachMode = 'fail_attach';
  composerRefCount = 0;
  cdpSubmitClicks = 0;
  submittedOnce = false;
  const resFail = await exportsObj.driveFlowTabViaComputerUse(1, {
    mode: 'image',
    prompt: 'Shot01 prompt with refs',
    aspectRatio: '16:9',
    attachments: mockAttachments,
    autoSubmit: true,
  });
  assert.equal(resFail.submitted, false, 'Must pause submit when 0/2 references attached to Flow');
  assert.equal(resFail.injected, true, 'Prompt must still be filled into Flow for easy manual upload');
  assert.equal(resFail.attachedRefCount, 0);
  assert.equal(cdpSubmitClicks, 0, 'Must NEVER burn credits by clicking submit when refs failed to attach');
  assert.match(String(resFail.message ?? ''), /暂停提交|打开母版夹/);

  // Case 2: CDP `+` -> Upload -> Page.fileChooserOpened -> DOM.setFileInputFiles mounts 2/2 -> submits cleanly ONCE!
  attachMode = 'cdp_plus_upload';
  composerRefCount = 0;
  cdpSubmitClicks = 0;
  submittedOnce = false;
  receivedFilePaths = [];
  const resCdp = await exportsObj.driveFlowTabViaComputerUse(1, {
    mode: 'image',
    prompt: 'Shot01 prompt with refs',
    aspectRatio: '16:9',
    attachments: mockAttachments,
    autoSubmit: true,
  });
  assert.deepEqual(receivedFilePaths, [
    'C:\\projects\\demo\\arthur_2x2.webp',
    'C:\\projects\\demo\\hall_master.webp',
  ]);
  assert.equal(resCdp.submitted, true, 'Must submit once 2/2 references are confirmed in Flow composer');
  assert.equal(resCdp.attachedRefCount, 2);
  assert.equal(cdpSubmitClicks, 1);
  assert.equal(interceptEnabled, false, 'File chooser interception must be disabled in finally');
  assert.equal(driveStartCount >= 2 && driveStartCount === driveEndCount, true, 'Passive sniffer must be suppressed around entire Flow drive');
  assert.deepEqual(
    resCdp.baselineImageUrls,
    ['https://flow.google.com/uploaded_ref_1.webp', 'https://flow.google.com/uploaded_ref_2.webp'],
    'baselineImageUrls must be refreshed AFTER uploading references so uploaded masters are never collected as generated shots',
  );
});

test('flow-content.js v2.3.6 accurately counts pointer-events:none, listbox, and CSS background composer refs while ignoring gallery and popovers', async () => {
  const flowScript = await fs.readFile(
    path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge', 'content', 'flow-content.js'),
    'utf8',
  );

  interface RefNode {
    nodeType: number;
    tagName: string;
    attributes: Record<string, string>;
    children: RefNode[];
    childNodes: RefNode[];
    parentNode: RefNode | null;
    parentElement: RefNode | null;
    isConnected: boolean;
    style: Record<string, string>;
    computedStyle: Record<string, string>;
    src?: string;
    currentSrc?: string;
    complete?: boolean;
    naturalWidth?: number;
    naturalHeight?: number;
    width?: number;
    height?: number;
    className: string;
    innerText: string;
    textContent: string;
    nodeValue?: string;
    isContentEditable?: boolean;
    disabled?: boolean;
    rect: MockRect;
    appendChild: (child: RefNode) => RefNode;
    getAttribute: (k: string) => string | null;
    hasAttribute: (k: string) => boolean;
    contains: (other: unknown) => boolean;
    closest: (sel: string) => RefNode | null;
    querySelectorAll: (sel: string) => RefNode[];
    getBoundingClientRect: () => MockRect;
  }

  const matchesRefSel = (node: RefNode, selector: string): boolean => {
    const parts = selector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of parts) {
      if (part === '*') return true;
      const tagLower = node.tagName.toLowerCase();
      if (part === tagLower) return true;
      if (part === '[role="textbox"][contenteditable]') {
        if (node.attributes.role === 'textbox' && 'contenteditable' in node.attributes) return true;
      }
      if (part.startsWith('[') && part.endsWith(']')) {
        const inner = part.slice(1, -1);
        if (inner.includes('*=')) {
          const [k, rawV] = inner.split('*=');
          const v = (rawV ?? '').replace(/^["']|["']$/g, '');
          if ((node.attributes[k!] ?? '').includes(v)) return true;
        } else if (inner.includes('=')) {
          const [k, rawV] = inner.split('=');
          const v = (rawV ?? '').replace(/^["']|["']$/g, '');
          if ((node.attributes[k!] ?? null) === v) return true;
        } else if (inner in node.attributes) {
          return true;
        }
      }
    }
    return false;
  };

  const makeNode = (
    tagName: string,
    rect: MockRect,
    opts: {
      attrs?: Record<string, string>;
      text?: string;
      src?: string;
      computedStyle?: Record<string, string>;
      style?: Record<string, string>;
      isContentEditable?: boolean;
    } = {},
  ): RefNode => {
    const node: RefNode = {
      nodeType: tagName === '#text' ? 3 : 1,
      tagName: tagName.toUpperCase(),
      attributes: { ...(opts.attrs ?? {}) },
      children: [],
      childNodes: [],
      parentNode: null,
      parentElement: null,
      isConnected: true,
      style: { ...(opts.style ?? {}) },
      computedStyle: {
        display: 'block',
        visibility: 'visible',
        pointerEvents: 'auto',
        opacity: '1',
        backgroundImage: 'none',
        ...(opts.computedStyle ?? {}),
      },
      src: opts.src,
      currentSrc: opts.src,
      complete: Boolean(opts.src),
      naturalWidth: opts.src ? rect.width * 2 : 0,
      naturalHeight: opts.src ? rect.height * 2 : 0,
      width: rect.width,
      height: rect.height,
      className: opts.attrs?.class ?? '',
      innerText: opts.text ?? '',
      textContent: opts.text ?? '',
      nodeValue: tagName === '#text' ? opts.text ?? '' : undefined,
      isContentEditable: opts.isContentEditable,
      rect,
      appendChild(child: RefNode) {
        child.parentNode = this;
        child.parentElement = this;
        this.children.push(child);
        this.childNodes.push(child);
        if (child.textContent) {
          this.textContent = `${this.textContent}${child.textContent}`;
          this.innerText = this.textContent;
        }
        return child;
      },
      getAttribute(k: string) {
        return this.attributes[k] ?? null;
      },
      hasAttribute(k: string) {
        return k in this.attributes;
      },
      contains(other: unknown): boolean {
        if (other === this) return true;
        return this.children.some((c) => c.contains(other));
      },
      closest(sel: string) {
        let curr: RefNode | null = this;
        while (curr) {
          if (matchesRefSel(curr, sel)) return curr;
          curr = curr.parentElement;
        }
        return null;
      },
      querySelectorAll(sel: string): RefNode[] {
        const out: RefNode[] = [];
        const walk = (root: RefNode): void => {
          for (const child of root.children) {
            if (matchesRefSel(child, sel)) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      },
      getBoundingClientRect() {
        return this.rect;
      },
    };
    if (opts.text && tagName !== '#text') {
      const txt = makeNode('#text', rect, { text: opts.text });
      txt.parentNode = node;
      txt.parentElement = node;
      node.childNodes.push(txt);
    }
    return node;
  };

  const body = makeNode('body', makeRect(0, 0, 1440, 900));
  const mainCol = makeNode('main', makeRect(200, 40, 1180, 820));
  body.appendChild(mainCol);

  // Top "所有媒体" gallery with 3 large uploaded images (240x140) — MUST NOT be counted as composer refs!
  const galleryRow = makeNode('div', makeRect(220, 90, 820, 160));
  galleryRow.appendChild(makeNode('img', makeRect(220, 90, 240, 140), { src: 'https://storage.googleapis.com/flow/gal1.webp' }));
  galleryRow.appendChild(makeNode('img', makeRect(470, 90, 240, 140), { src: 'https://storage.googleapis.com/flow/gal2.webp' }));
  galleryRow.appendChild(makeNode('img', makeRect(720, 90, 240, 140), { src: 'https://storage.googleapis.com/flow/gal3.webp' }));
  mainCol.appendChild(galleryRow);

  // Floating composer card whose width equals full-width prompt editor (520px == 520px; previously failed +16px check!)
  const composerCard = makeNode('div', makeRect(440, 460, 520, 360));
  const refStrip = makeNode('div', makeRect(452, 472, 496, 52), {
    attrs: { role: 'listbox' },
  });
  // Chip 1: Tailwind `pointer-events: none` img with full 1024x576 natural dimensions (must count as composer ref, NEVER as gallery candidate!)
  const chip1 = makeNode('button', makeRect(454, 474, 44, 44));
  const chip1Img = makeNode('img', makeRect(454, 474, 44, 44), {
    src: 'https://storage.googleapis.com/flow/ref_goggles.webp',
    computedStyle: { pointerEvents: 'none' },
  });
  chip1Img.naturalWidth = 1024;
  chip1Img.naturalHeight = 576;
  chip1.appendChild(chip1Img);
  // Chip 2: pointer-events: none img inside chip button
  const chip2 = makeNode('button', makeRect(506, 474, 44, 44));
  chip2.appendChild(
    makeNode('img', makeRect(506, 474, 44, 44), {
      src: 'https://storage.googleapis.com/flow/ref_arthur_2x2.webp',
      computedStyle: { pointerEvents: 'none' },
    }),
  );
  // Chip 3: CSS computed background-image thumbnail + stacked img at same coords (must dedupe to 1!)
  const chip3 = makeNode('div', makeRect(558, 474, 44, 44), {
    computedStyle: {
      pointerEvents: 'none',
      backgroundImage: 'url("https://storage.googleapis.com/flow/ref_room.webp")',
    },
  });
  chip3.appendChild(
    makeNode('img', makeRect(558, 474, 44, 44), {
      src: 'https://storage.googleapis.com/flow/ref_room.webp',
      computedStyle: { pointerEvents: 'none' },
    }),
  );
  refStrip.appendChild(chip1);
  refStrip.appendChild(chip2);
  refStrip.appendChild(chip3);

  const promptAndBar = makeNode('div', makeRect(440, 530, 520, 290));
  const fullWidthPrompt = makeNode('div', makeRect(440, 536, 520, 220), {
    attrs: { role: 'textbox', contenteditable: 'true' },
    text: 'Continuity Anchors: Arthur Vance... Aspect ratio 16:9.',
    isContentEditable: true,
  });
  const toolbar = makeNode('div', makeRect(452, 768, 496, 40));
  const plusBtn = makeNode('button', makeRect(456, 770, 34, 34), { text: '+' });
  const specPill = makeNode('button', makeRect(700, 770, 170, 34), {
    attrs: { 'aria-haspopup': 'dialog' },
    text: 'Nano Banana Pro x4',
  });
  // Small icon inside specPill must NOT be counted as an attached ref
  specPill.appendChild(
    makeNode('img', makeRect(708, 779, 16, 16), {
      src: 'https://flow.google.com/banana_icon.png',
    }),
  );
  const submitBtn = makeNode('button', makeRect(910, 770, 36, 36), {
    attrs: { 'aria-label': '创建图片' },
    text: '→',
  });
  submitBtn.disabled = false;

  toolbar.appendChild(plusBtn);
  toolbar.appendChild(specPill);
  toolbar.appendChild(submitBtn);
  promptAndBar.appendChild(fullWidthPrompt);
  promptAndBar.appendChild(toolbar);
  composerCard.appendChild(refStrip);
  composerCard.appendChild(promptAndBar);
  mainCol.appendChild(composerCard);

  // External Radix popover with thumbnails — MUST be excluded from composer ref count!
  const externalPopover = makeNode('div', makeRect(440, 300, 320, 150), {
    attrs: { 'data-radix-popper-content-wrapper': '' },
  });
  externalPopover.appendChild(
    makeNode('img', makeRect(460, 320, 48, 48), {
      src: 'https://storage.googleapis.com/flow/popover_pick.webp',
    }),
  );
  body.appendChild(externalPopover);

  let registeredListener: RuntimeMsgListener | null = null;
  const sandbox: Record<string, unknown> = {
    window: {
      innerWidth: 1440,
      innerHeight: 900,
      getComputedStyle: (el: RefNode) => el.computedStyle,
      getSelection: () => ({ removeAllRanges: () => {}, addRange: () => {} }),
      HTMLTextAreaElement: function HTMLTextAreaElement() {},
      HTMLInputElement: function HTMLInputElement() {},
    },
    document: {
      body,
      activeElement: body,
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    },
    location: {
      href: 'https://flow.google.com/project/3c4e709d-4284-419c-9923-4a37d2717c1d',
      pathname: '/project/3c4e709d-4284-419c-9923-4a37d2717c1d',
    },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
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
    setTimeout,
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
    parseFloat,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  vm.runInNewContext(flowScript, sandbox);
  const listener = registeredListener as RuntimeMsgListener | null;
  assert.ok(listener);

  const callMsg = (msg: Record<string, unknown>): Record<string, unknown> => {
    let captured: Record<string, unknown> = {};
    listener(msg, {}, (res) => {
      captured = res;
    });
    return captured;
  };

  const uiSnap = callMsg({ type: 'ext:locate_flow_ui' });
  assert.equal(uiSnap.composerRefCount, 3, 'locate_flow_ui must count all 3 composer ref thumbnails');
  assert.equal(uiSnap.submitDisabled, false, 'submit arrow button must be detected as enabled');
  assert.ok(uiSnap.submitPoint, 'submitPoint must be resolved on the full-width composer card');

  const countSnap = callMsg({ type: 'ext:count_flow_composer_refs' });
  assert.equal(countSnap.attachedCount, 3, 'count_flow_composer_refs must match 3 attached refs and exclude gallery/popover/toolbar icons');
  assert.equal(countSnap.galleryCount, 3, 'galleryCount should reflect ONLY the 3 large uploaded gallery items and NEVER the 1024px naturalWidth 44x44 composer chip');

  const cleanup = sandbox.__stagecutFlowCleanup as (() => void) | undefined;
  cleanup?.();
});

test('saveAndMountImageCandidates blocks re-encoded Bible reference masters, prevents cross-shot duplicates, and never broadcasts across shots', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-antipollution-'));
  process.env.STAGECUT_PROJECTS_ROOT = temp;
  t.after(async () => {
    await fs.rm(temp, { recursive: true, force: true });
  });

  const { execFileSync } = await import('node:child_process');
  const projectStore = await import('../src/server/services/projectStore');
  const coachService = await import('../src/server/services/geminiCoachService');
  const connectorService = await import('../src/server/services/externalConnectorService');

  const project = await projectStore.createProject({
    title: '防图库污染测试',
    aspectRatio: '16:9',
  });
  const ep = project.defaultEpisodeId;

  await coachService.initCoachSession(project.id, {
    episodeId: ep,
    rawPremise: '审讯室内的特工拿起护目镜审视画面。',
    shotCount: 3,
    preferGeminiWeb: false,
  });

  // Synthesize two visually distinct raster PNG/WebP fixtures via ffmpeg, plus a re-encoded WebP copy of Master A
  const makeTestImage = (filter: string, fmt: 'png' | 'webp', quality = '85'): Buffer =>
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      filter,
      '-frames:v',
      '1',
      ...(fmt === 'webp' ? ['-c:v', 'libwebp', '-quality', quality, '-f', 'webp'] : ['-f', 'image2pipe', '-vcodec', 'png']),
      'pipe:1',
    ]);

  const masterGogglesPng = makeTestImage('testsrc2=size=320x180:duration=1', 'png');
  const masterGogglesReencodedWebp = makeTestImage('testsrc2=size=320x180:duration=1', 'webp', '60');
  const shot01DistinctPng = makeTestImage('mandelbrot=size=320x180', 'png');
  const shot02DistinctPng = makeTestImage('smptehdbars=size=320x180', 'png');

  // Ensure bytes genuinely differ (simulating Google Flow CDN re-encoding)
  assert.notEqual(
    masterGogglesPng.toString('base64'),
    masterGogglesReencodedWebp.toString('base64'),
  );

  // 1. Save masterGogglesPng as a Bible prop master
  const bible = await projectStore.getBible(project.id);
  const propId = bible.props[0]?.id ?? 'prop_01';
  const savedProp = await connectorService.saveAndMountImageCandidates({
    projectId: project.id,
    episodeId: ep,
    role: 'prop_master',
    targetEntityId: propId,
    source: 'flow',
    images: [{ mimeType: 'image/png', dataBase64: masterGogglesPng.toString('base64') }],
  });
  assert.equal(savedProp.savedPaths.length, 1);

  // 2. Save shot_01 with 1 clean image + 1 bounced re-encoded copy of the prop master -> ONLY the clean image must be kept!
  const savedShot1 = await connectorService.saveAndMountImageCandidates({
    projectId: project.id,
    episodeId: ep,
    role: 'shot_keyframe_a',
    shotId: 'shot_01',
    source: 'flow',
    images: [
      { mimeType: 'image/webp', dataBase64: masterGogglesReencodedWebp.toString('base64') },
      { mimeType: 'image/png', dataBase64: shot01DistinctPng.toString('base64') },
    ],
    allowEmptyAfterFilter: true,
  });
  assert.equal(savedShot1.savedPaths.length, 1, 'Must filter out re-encoded Bible prop master');
  assert.equal(savedShot1.skippedDuplicateCount, 1);

  // 3. Verify Coach Step 8 actions: ONLY shot_01 received the candidate — shot_02 & shot_03 MUST NOT be polluted even though actionId & targetEntityId were omitted!
  const coachAfterShot1 = await coachService.getCoachSession(project.id, ep);
  const step8 = coachAfterShot1?.steps.find((s) => s.stepNumber === 8);
  const actShot1 = step8?.actions.find((a) => a.targetRole === 'shot_keyframe_a' && a.targetEntityId === 'shot_01');
  const actShot2 = step8?.actions.find((a) => a.targetRole === 'shot_keyframe_a' && a.targetEntityId === 'shot_02');
  const actShot3 = step8?.actions.find((a) => a.targetRole === 'shot_keyframe_a' && a.targetEntityId === 'shot_03');
  assert.equal(actShot1?.candidatePaths?.length, 1, 'shot_01 action must receive its own candidate');
  assert.equal(actShot2?.candidatePaths?.length ?? 0, 0, 'shot_02 action must NOT be polluted by shot_01');
  assert.equal(actShot3?.candidatePaths?.length ?? 0, 0, 'shot_03 action must NOT be polluted by shot_01');

  // 4. Pull into shot_02 when Flow gallery contains [masterGogglesReencoded, shot01Distinct, shot02Distinct, shot02Distinct] -> ONLY 1 copy of shot02Distinct survives!
  const savedShot2 = await connectorService.saveAndMountImageCandidates({
    projectId: project.id,
    episodeId: ep,
    role: 'shot_keyframe_a',
    targetEntityId: 'shot_02',
    shotId: 'shot_02',
    source: 'flow',
    images: [
      { mimeType: 'image/webp', dataBase64: masterGogglesReencodedWebp.toString('base64') },
      { mimeType: 'image/png', dataBase64: shot01DistinctPng.toString('base64') },
      { mimeType: 'image/png', dataBase64: shot02DistinctPng.toString('base64') },
      { mimeType: 'image/png', dataBase64: shot02DistinctPng.toString('base64') },
    ],
    allowEmptyAfterFilter: true,
  });
  assert.equal(savedShot2.savedPaths.length, 1, 'shot_02 must skip bounced master, shot_01 image, and batch duplicate');
  assert.equal(savedShot2.skippedDuplicateCount, 3);
});

test('v2.4.2 Flow landing entry strips icon ligatures and 16:9->9:16 skips redundant mode click & supports nested aspect dropdown', async () => {
  const flowScript = await fs.readFile(
    path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge', 'content', 'flow-content.js'),
    'utf8',
  );
  const swScript = await fs.readFile(
    path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge', 'background', 'service-worker.js'),
    'utf8',
  );

  // 1. Flow content script: landing page button `<button><span class="google-symbols">add</span>新建项目</button>`
  const makeEl = (
    tagName: string,
    rect: MockRect,
    opts: { attrs?: Record<string, string>; text?: string } = {},
  ): MockNode => {
    const node: MockNode = {
      nodeType: tagName === '#text' ? 3 : 1,
      tagName: tagName.toUpperCase(),
      attributes: { ...(opts.attrs ?? {}) },
      children: [],
      childNodes: [],
      parentNode: null,
      parentElement: null,
      isConnected: true,
      style: {},
      className: opts.attrs?.class ?? '',
      innerText: opts.text ?? '',
      textContent: opts.text ?? '',
      nodeValue: tagName === '#text' ? opts.text ?? '' : undefined,
      clickCount: 0,
      focusCount: 0,
      blurCount: 0,
      rect,
      appendChild(child: MockNode) {
        child.parentNode = this;
        child.parentElement = this;
        this.children.push(child);
        this.childNodes.push(child);
        if (child.textContent) {
          this.textContent = `${this.textContent}${child.textContent}`;
          this.innerText = this.textContent;
        }
        return child;
      },
      replaceChildren() {},
      setAttribute(k: string, v: string) {
        this.attributes[k] = String(v);
      },
      getAttribute(k: string) {
        return this.attributes[k] ?? null;
      },
      hasAttribute(k: string) {
        return k in this.attributes;
      },
      contains(other: unknown) {
        if (other === this) return true;
        return this.children.some((c) => c.contains(other));
      },
      closest() {
        return null;
      },
      querySelectorAll(sel: string) {
        const res: MockNode[] = [];
        const walk = (n: MockNode) => {
          for (const ch of n.children) {
            if (matchesSimpleSelector(ch, sel)) res.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return res;
      },
      querySelector(sel: string) {
        return this.querySelectorAll(sel)[0] ?? null;
      },
      getBoundingClientRect() {
        return this.rect;
      },
      focus() {
        this.focusCount += 1;
      },
      blur() {
        this.blurCount += 1;
      },
      click() {
        this.clickCount += 1;
      },
      dispatchEvent() {
        return true;
      },
    };
    return node;
  };

  const landingRoot = makeEl('body', makeRect(0, 0, 1280, 800));
  const newProjBtn = makeEl('button', makeRect(540, 360, 160, 44));
  const iconSpan = makeEl('span', makeRect(548, 370, 20, 20), { attrs: { class: 'google-symbols' } });
  iconSpan.appendChild(makeEl('#text', makeRect(0, 0, 0, 0), { text: 'add' }));
  newProjBtn.appendChild(iconSpan);
  newProjBtn.appendChild(makeEl('#text', makeRect(0, 0, 0, 0), { text: '新建项目' }));
  landingRoot.appendChild(newProjBtn);

  let flowListener: RuntimeMsgListener | null = null;
  const flowSandbox: Record<string, unknown> = {
    window: {
      innerHeight: 800,
      innerWidth: 1280,
      getComputedStyle: () => ({ display: 'flex', visibility: 'visible', opacity: '1' }),
    },
    document: {
      body: landingRoot,
      documentElement: landingRoot,
      querySelectorAll: (sel: string) => landingRoot.querySelectorAll(sel),
      querySelector: (sel: string) => landingRoot.querySelector(sel),
    },
    location: { href: 'https://flow.google.com/', pathname: '/' },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    chrome: {
      runtime: {
        lastError: null,
        sendMessage: (_p: unknown, cb?: () => void) => cb?.(),
        onMessage: {
          addListener: (fn: RuntimeMsgListener) => {
            flowListener = fn;
          },
          removeListener: () => {
            flowListener = null;
          },
        },
      },
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Promise,
    Set,
    Map,
    Array,
    RegExp,
    String,
    Number,
    Boolean,
    Object,
  };
  flowSandbox.globalThis = flowSandbox;
  vm.runInNewContext(flowScript, flowSandbox);
  assert.ok(flowListener);

  let entryResp: Record<string, unknown> = {};
  (flowListener as RuntimeMsgListener)({ type: 'ext:locate_flow_project_entry' }, {}, (res) => {
    entryResp = res;
  });
  assert.equal(entryResp.inProject, false);
  assert.ok(entryResp.point, 'must locate 新建项目 button even with google-symbols "add" ligature');
  assert.equal(entryResp.label, '新建项目');

  // 2. Service worker driveFlowTabViaComputerUse: already in Image mode (16:9), target 9:16 inside nested aspect combobox!
  let currentAspect: '16:9' | '9:16' = '16:9';
  let aspectDropdownOpen = false;
  let popoverOpen = false;
  let modeClickedWrongly = 0;
  let submitClicks = 0;
  let popoverQueriesWithMode = 0;

  const swSandbox: Record<string, unknown> = {
    __STAGECUT_TEST_NO_BOOTSTRAP: true,
    chrome: {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        session: { get: async () => ({}), set: async () => {} },
      },
      alarms: {
        get: async () => null,
        create: async () => {},
        onAlarm: { addListener() {} },
      },
      runtime: {
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        onMessage: { addListener() {} },
      },
      windows: { get: async () => ({ state: 'normal' }), update: async () => {} },
      debugger: {
        attach: async () => {},
        detach: async () => {},
        sendCommand: async (_t: unknown, method: string, params: Record<string, unknown> = {}) => {
          if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') {
            if (params.x === 680 && params.y === 740) popoverOpen = true;
            else if (params.x === 620 && params.y === 560) modeClickedWrongly += 1;
            else if (params.x === 650 && params.y === 610) aspectDropdownOpen = true;
            else if (params.x === 650 && params.y === 650 && aspectDropdownOpen) {
              currentAspect = '9:16';
              aspectDropdownOpen = false;
            } else if (params.x === 480 && params.y === 690) {
              popoverOpen = false;
              aspectDropdownOpen = false;
            } else if (params.x === 910 && params.y === 740) {
              submitClicks += 1;
            }
          }
          return {};
        },
        onEvent: { addListener() {} },
        onDetach: { addListener() {} },
      },
      tabs: {
        sendMessage: async (_tabId: number, payload: Record<string, unknown>) => {
          if (payload.type === 'ext:locate_flow_project_entry') {
            return { ok: true, inProject: true, signInVisible: false, point: null };
          }
          if (payload.type === 'ext:locate_flow_ui') {
            return {
              ok: true,
              signInVisible: false,
              promptPoint: { x: 480, y: 690 },
              promptCurrentText: submitClicks > 0 ? '' : 'Ultra-detailed cinema portrait of Ah Jie',
              specPillPoint: { x: 680, y: 740 },
              specPillText: 'Nano Banana Pro x4',
              specPillMode: 'image',
              specPillAspect: currentAspect,
              submitPoint: { x: 910, y: 740 },
              submitDisabled: false,
              baselineImageUrls: [],
              baselineVideoUrls: [],
              attachedRefCount: 0,
              generatingIndicatorVisible: submitClicks > 0,
            };
          }
          if (payload.type === 'ext:locate_flow_popover') {
            if (payload.mode) popoverQueriesWithMode += 1;
            if (!popoverOpen) return { ok: true, modePoint: null, ratioPoint: null, ratioDropdownPoint: null, debugLabels: [] };
            if (aspectDropdownOpen) {
              return {
                ok: true,
                modePoint: null,
                ratioPoint: { x: 650, y: 650 },
                ratioDropdownPoint: null,
                debugLabels: ['纵向 (9:16)', '横向 (16:9)'],
              };
            }
            return {
              ok: true,
              modePoint: payload.mode ? { x: 620, y: 560 } : null,
              ratioPoint: null,
              ratioDropdownPoint: { x: 650, y: 610 },
              debugLabels: ['图片', '视频', '宽高比 横向 (16:9)'],
            };
          }
          if (payload.type === 'ext:focus_flow_prompt') {
            return { ok: true, promptPoint: { x: 480, y: 690 } };
          }
          if (payload.type === 'ext:ensure_flow_prompt_filled') {
            return {
              ok: true,
              filled: true,
              text: payload.prompt,
              submitPoint: { x: 910, y: 740 },
              submitDisabled: false,
            };
          }
          if (payload.type === 'ext:check_flow_submit_ack') {
            return { ok: true, acked: submitClicks > 0, promptCleared: submitClicks > 0, generating: submitClicks > 0 };
          }
          return { ok: true };
        },
        onUpdated: { addListener() {}, removeListener() {} },
        onRemoved: { addListener() {} },
      },
      scripting: { executeScript: async () => [] },
    },
    WebSocket: class {
      static OPEN = 1;
      readyState = 0;
      addEventListener() {}
      send() {}
      close() {}
    },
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
  swSandbox.globalThis = swSandbox;
  vm.runInNewContext(swScript, swSandbox);
  const exportsObj = swSandbox.__stagecutSwExports as {
    driveFlowTabViaComputerUse: (tabId: number, opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };

  const res = await exportsObj.driveFlowTabViaComputerUse(77, {
    mode: 'image',
    prompt: 'Ultra-detailed cinema portrait of Ah Jie',
    aspectRatio: '9:16',
    attachments: [],
    autoSubmit: true,
  });

  assert.equal(popoverQueriesWithMode, 0, 'must NEVER request mode switch when Flow is already in image mode');
  assert.equal(modeClickedWrongly, 0, 'must NEVER click mode/model dropdown when only aspect ratio needs switching');
  assert.equal(currentAspect, '9:16', 'must open nested aspect dropdown and switch to 9:16');
  assert.equal(res.submitted, true, 'must cleanly submit once 9:16 is verified');
  assert.equal(submitClicks, 1);
});

test('v2.4.3 settles shifted empty-canvas submitPoint, bypasses Trash toast obstruction, and uses hit-probe safely', async () => {
  const swScript = await fs.readFile(
    path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge', 'background', 'service-worker.js'),
    'utf8',
  );

  type Scenario = 'settled_shift' | 'toast_obscured' | 'probe_miss_fallback' | 'probe_hit_no_double';
  let scenario: Scenario = 'settled_shift';
  let locateCallsAfterType = 0;
  let typed = false;
  let submitted = false;
  let cdpClickCoords: Array<{ x: number; y: number }> = [];
  let domSubmitClicks = 0;
  let probeArmed = false;

  const sandbox: Record<string, unknown> = {
    __STAGECUT_TEST_NO_BOOTSTRAP: true,
    chrome: {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        session: { get: async () => ({}), set: async () => {} },
      },
      alarms: {
        get: async () => null,
        create: async () => {},
        onAlarm: { addListener() {} },
      },
      runtime: {
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        onMessage: { addListener() {} },
      },
      windows: { get: async () => ({ state: 'normal' }), update: async () => {} },
      debugger: {
        attach: async () => {},
        detach: async () => {},
        sendCommand: async (_t: unknown, method: string, params: Record<string, unknown> = {}) => {
          if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') {
            const x = Number(params.x);
            const y = Number(params.y);
            cdpClickCoords.push({ x, y });
            if (scenario === 'settled_shift' && x === 910 && y === 760) {
              submitted = true;
            }
          }
          return {};
        },
        onEvent: { addListener() {} },
        onDetach: { addListener() {} },
      },
      tabs: {
        sendMessage: async (_tabId: number, payload: Record<string, unknown>) => {
          if (payload.type === 'ext:locate_flow_project_entry') {
            return { ok: true, inProject: true, signInVisible: false, point: null };
          }
          if (payload.type === 'ext:focus_flow_prompt') {
            return { ok: true, promptPoint: { x: 480, y: 500 } };
          }
          if (payload.type === 'ext:ensure_flow_prompt_filled') {
            typed = true;
            locateCallsAfterType = 0;
            return {
              ok: true,
              filled: true,
              promptCurrentText: String(payload.prompt ?? ''),
              submitPoint: { x: 910, y: 520 }, // stale pre-expansion coordinate!
              submitDisabled: false,
            };
          }
          if (payload.type === 'ext:arm_flow_submit_probe') {
            probeArmed = true;
            return { ok: true, armed: true };
          }
          if (payload.type === 'ext:read_flow_submit_probe') {
            const wasArmed = probeArmed;
            probeArmed = false;
            return {
              ok: true,
              armed: wasArmed,
              buttonReceivedClick: scenario === 'probe_hit_no_double',
              buttonReceivedPointerDown: scenario === 'probe_hit_no_double',
              anyDocumentClick: true,
              hitTag: scenario === 'probe_hit_no_double' ? 'button:创建' : 'div:textarea',
            };
          }
          if (payload.type === 'ext:click_flow_submit_dom') {
            domSubmitClicks += 1;
            submitted = true;
            return { ok: true, clicked: true };
          }
          if (payload.type === 'ext:locate_flow_ui') {
            if (typed) locateCallsAfterType += 1;
            const y =
              scenario === 'settled_shift'
                ? locateCallsAfterType <= 1
                  ? 680
                  : 760
                : 760;
            return {
              ok: true,
              inProject: true,
              signInVisible: false,
              promptPoint: { x: 480, y: 690 },
              promptCurrentText: submitted ? '' : 'Ultra-detailed killer Ah Jie prompt',
              specPillPoint: { x: 680, y },
              specPillText: 'Nano Banana Pro x4',
              specPillMode: 'image',
              specPillAspect: '9:16',
              submitPoint: { x: 910, y },
              submitDisabled: false,
              submitObscured: scenario === 'toast_obscured',
              submitHitDesc: scenario === 'toast_obscured' ? 'div[role=status]:已移至回收站' : 'button:创建',
              submitLabel: '创建',
              generatingIndicatorVisible: submitted,
              baselineImageUrls: [],
              baselineVideoUrls: [],
              baselineImageCount: 0,
              baselineVideoCount: 0,
            };
          }
          return { ok: true };
        },
        onUpdated: { addListener() {}, removeListener() {} },
        onRemoved: { addListener() {} },
      },
      scripting: { executeScript: async () => [] },
    },
    setTimeout: (fn: () => void) => {
      fn();
      return 1;
    },
    clearTimeout() {},
    URL,
    console,
    Promise,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Uint8Array,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(swScript, sandbox);
  const exportsObj = sandbox.__stagecutSwExports as {
    driveFlowTabViaComputerUse: (tabId: number, opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };

  const resetCase = (next: Scenario) => {
    scenario = next;
    locateCallsAfterType = 0;
    typed = false;
    submitted = false;
    cdpClickCoords = [];
    domSubmitClicks = 0;
    probeArmed = false;
  };

  // 1. Empty-canvas composer shifted from y=520 -> 680 -> 760: MUST click settled (910, 760), NOT stale (910, 520)!
  resetCase('settled_shift');
  const r1 = await exportsObj.driveFlowTabViaComputerUse(88, {
    mode: 'image',
    prompt: 'Ultra-detailed killer Ah Jie prompt',
    aspectRatio: '9:16',
    attachments: [],
    autoSubmit: true,
  });
  assert.equal(r1.submitted, true);
  assert.equal(
    cdpClickCoords.some((p) => p.x === 910 && p.y === 760),
    true,
    'must click settled submit coordinate (910, 760)',
  );
  assert.equal(
    cdpClickCoords.some((p) => p.x === 910 && p.y === 520),
    false,
    'must NEVER click stale pre-expansion coordinate (910, 520)',
  );
  assert.equal(domSubmitClicks, 0);

  // 2. Trash toast obscuring `->`: MUST skip CDP click on toast and fire direct DOM click!
  resetCase('toast_obscured');
  const r2 = await exportsObj.driveFlowTabViaComputerUse(88, {
    mode: 'image',
    prompt: 'Ultra-detailed killer Ah Jie prompt',
    aspectRatio: '9:16',
    attachments: [],
    autoSubmit: true,
  });
  assert.equal(r2.submitted, true);
  assert.equal(cdpClickCoords.some((p) => p.x === 910), false, 'must NOT CDP-click obscured toast');
  assert.equal(domSubmitClicks, 1);

  // 3. CDP click proved by armed probe to have MISSED submitBtnEl -> fire exactly ONE DOM fallback & succeed!
  resetCase('probe_miss_fallback');
  const r3 = await exportsObj.driveFlowTabViaComputerUse(88, {
    mode: 'image',
    prompt: 'Ultra-detailed killer Ah Jie prompt',
    aspectRatio: '9:16',
    attachments: [],
    autoSubmit: true,
  });
  assert.equal(r3.submitted, true);
  assert.equal(domSubmitClicks, 1, 'must recover with single DOM click when hit probe proves CDP missed');

  // 4. CDP click proved by armed probe to have HIT submitBtnEl -> NEVER double-click even if Flow ack is slow!
  resetCase('probe_hit_no_double');
  const r4 = await exportsObj.driveFlowTabViaComputerUse(88, {
    mode: 'image',
    prompt: 'Ultra-detailed killer Ah Jie prompt',
    aspectRatio: '9:16',
    attachments: [],
    autoSubmit: true,
  });
  assert.equal(r4.submitted, false);
  assert.equal(domSubmitClicks, 0, 'must NEVER double-click when hit probe confirms submit button received click');
});
