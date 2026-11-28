import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { compute180DegreeRig, ROOM_PRESETS } from '../../shared/presets';
import {
  SCHEMA_VERSION,
  type AgentQueueFile,
  type ProjectMeta,
  type SeriesBible,
  type StageActorState,
  type StageLayout,
  type Storyboard,
  type VideoEncoderId,
} from '../../shared/types';
import { probeHardware } from './hardwareProfiler';
import { getProjectDir } from './projectStore';

export const DEMO_PROJECT_ID = 'neon-rain-interrogation';

function runFfmpeg(args: readonly string[], timeoutMs = 15000): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const child = spawn('ffmpeg', [...args], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        child.kill();
        resolve(false);
      }
    }, timeoutMs);
    child.on('error', () => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(false);
      }
    });
    child.on('close', (code) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(code === 0);
      }
    });
  });
}

function createSolidPngBuffer(
  width: number,
  height: number,
  bgRgb: [number, number, number],
  accentLeftRgb: [number, number, number],
  accentRightRgb: [number, number, number],
): Buffer {
  const rowStride = width * 4 + 1;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      const inLeftActor =
        x > width * 0.18 && x < width * 0.36 && y > height * 0.24 && y < height * 0.88;
      const inRightActor =
        x > width * 0.64 && x < width * 0.82 && y > height * 0.28 && y < height * 0.88;
      const isSafeFrame =
        ((x === Math.round(width * 0.1) || x === Math.round(width * 0.9)) &&
          y >= height * 0.1 &&
          y <= height * 0.9) ||
        ((y === Math.round(height * 0.1) || y === Math.round(height * 0.9)) &&
          x >= width * 0.1 &&
          x <= width * 0.9);

      if (isSafeFrame) {
        raw[px] = 148;
        raw[px + 1] = 163;
        raw[px + 2] = 184;
        raw[px + 3] = 255;
      } else if (inLeftActor) {
        raw[px] = accentLeftRgb[0];
        raw[px + 1] = accentLeftRgb[1];
        raw[px + 2] = accentLeftRgb[2];
        raw[px + 3] = 255;
      } else if (inRightActor) {
        raw[px] = accentRightRgb[0];
        raw[px + 1] = accentRightRgb[1];
        raw[px + 2] = accentRightRgb[2];
        raw[px + 3] = 255;
      } else {
        raw[px] = bgRgb[0];
        raw[px + 1] = bgRgb[1];
        raw[px + 2] = bgRgb[2];
        raw[px + 3] = 255;
      }
    }
  }

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }

  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = (crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
    }
    return (c ^ 0xffffffff) >>> 0;
  };

  const makeChunk = (type: string, data: Buffer): Buffer => {
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createSineWavBuffer(durationSec: number, freqHz: number, gain = 0.18): Buffer {
  const sampleRate = 24000;
  const numSamples = Math.max(1, Math.floor(sampleRate * durationSec));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const env = Math.min(1, i / 800, (numSamples - i) / 1200);
    const sample = Math.sin(2 * Math.PI * freqHz * t) * gain * env;
    const pcm = Math.max(-32767, Math.min(32767, Math.round(sample * 32767)));
    buf.writeInt16LE(pcm, 44 + i * 2);
  }
  return buf;
}

function buildTurnaroundGridSvg(params: {
  charName: string;
  variantName: string;
  primaryColor: string;
  secondaryColor: string;
  heightCm: number;
}): string {
  const { charName, variantName, primaryColor, secondaryColor, heightCm } = params;
  const quadrants = [
    { x: 24, y: 24, label: 'FRONT 正面全身', yawNote: '0° Ortho' },
    { x: 524, y: 24, label: '3/4 VIEW 斜侧半身', yawNote: '45° Cinema' },
    { x: 24, y: 524, label: 'SIDE 正侧轮廓', yawNote: '90° Profile' },
    { x: 524, y: 524, label: 'BACK 背面结构', yawNote: '180° Rear' },
  ];

  const panels = quadrants
    .map(
      (q, idx) => `
    <g transform="translate(${q.x}, ${q.y})">
      <rect width="476" height="476" rx="14" fill="#0f172a" stroke="${primaryColor}" stroke-opacity="0.45" stroke-width="2"/>
      <line x1="238" y1="40" x2="238" y2="440" stroke="#334155" stroke-dasharray="6 6"/>
      <line x1="60" y1="130" x2="416" y2="130" stroke="#1e293b"/>
      <circle cx="238" cy="128" r="34" fill="${primaryColor}" fill-opacity="0.88"/>
      <rect x="${idx === 2 ? 216 : 190}" y="172" width="${idx === 2 ? 46 : 96}" height="136" rx="18" fill="${secondaryColor}" stroke="${primaryColor}" stroke-width="2"/>
      <rect x="200" y="314" width="32" height="106" rx="10" fill="#334155"/>
      <rect x="244" y="314" width="32" height="106" rx="10" fill="#334155"/>
      <text x="20" y="36" fill="#e2e8f0" font-family="system-ui, sans-serif" font-size="16" font-weight="700">${q.label}</text>
      <text x="456" y="36" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="13">${q.yawNote}</text>
      <text x="20" y="454" fill="#cbd5e1" font-family="system-ui, sans-serif" font-size="14">${charName} · ${variantName} (${heightCm}cm)</text>
    </g>`,
    )
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <rect width="1024" height="1024" fill="#090d16"/>
  ${panels}
</svg>
`;
}

function buildMasterCardSvg(title: string, subtitle: string, accent: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1120"/>
      <stop offset="100%" stop-color="#1e1b4b"/>
    </linearGradient>
  </defs>
  <rect width="960" height="540" fill="url(#bg)"/>
  <rect x="32" y="32" width="896" height="476" rx="16" fill="none" stroke="${accent}" stroke-opacity="0.5" stroke-width="2"/>
  <circle cx="480" cy="220" r="88" fill="${accent}" fill-opacity="0.22" stroke="${accent}" stroke-width="3"/>
  <circle cx="480" cy="198" r="38" fill="${accent}" fill-opacity="0.85"/>
  <path d="M412 284 C412 242, 548 242, 548 284" fill="${accent}" fill-opacity="0.65"/>
  <text x="480" y="376" text-anchor="middle" fill="#f8fafc" font-family="system-ui, sans-serif" font-size="30" font-weight="700">${title}</text>
  <text x="480" y="416" text-anchor="middle" fill="#94a3b8" font-family="system-ui, sans-serif" font-size="18">${subtitle}</text>
</svg>
`;
}

async function synthesizeDemoShotMedia(params: {
  shotIndex: number;
  mp4Path: string;
  dialogueWavPath: string;
  ambienceWavPath: string;
  vocalsWavPath: string;
  ffmpegAvailable: boolean;
  encoder: VideoEncoderId;
  bgHex: string;
  boxLeftX: number;
  boxRightX: number;
  toneFreqHz: number;
}): Promise<void> {
  const {
    mp4Path,
    dialogueWavPath,
    ambienceWavPath,
    vocalsWavPath,
    ffmpegAvailable,
    encoder,
    bgHex,
    boxLeftX,
    boxRightX,
    toneFreqHz,
  } = params;

  await fs.mkdir(path.dirname(mp4Path), { recursive: true });
  await fs.mkdir(path.dirname(dialogueWavPath), { recursive: true });

  // Always write crisp deterministic WAV stems first (fast & zero external deps)
  const dialogueBuf = createSineWavBuffer(4, toneFreqHz, 0.22);
  const ambienceBuf = createSineWavBuffer(4, 110, 0.06);
  await Promise.all([
    fs.writeFile(dialogueWavPath, dialogueBuf),
    fs.writeFile(vocalsWavPath, dialogueBuf),
    fs.writeFile(ambienceWavPath, ambienceBuf),
  ]);

  if (!ffmpegAvailable) {
    return;
  }

  // Synthesize a real playable 4s 1280x720 24fps H.264 MP4 using core lavfi filters (drawgrid + animated drawbox)
  const vf = [
    'drawgrid=w=160:h=90:t=1:c=white@0.08',
    'drawbox=x=80:y=56:w=1120:h=608:color=white@0.22:t=2',
    `drawbox=x='${boxLeftX}+t*18':y=190:w=220:h=410:color=0x38bdf8@0.78:t=fill`,
    `drawbox=x='${boxRightX}-t*14':y=215:w=200:h=385:color=0xf472b6@0.78:t=fill`,
    'drawbox=x=490:y=460:w=300:h=140:color=0x334155@0.92:t=fill',
  ].join(',');

  const ok = await runFfmpeg([
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `color=c=${bgHex}:s=1280x720:d=4:r=24`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${toneFreqHz}:sample_rate=24000:duration=4`,
    '-vf',
    vf,
    '-c:v',
    encoder,
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-shortest',
    mp4Path,
  ]);

  if (!ok && encoder !== 'libx264') {
    await runFfmpeg([
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=c=${bgHex}:s=1280x720:d=4:r=24`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${toneFreqHz}:sample_rate=24000:duration=4`,
      '-vf',
      vf,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-shortest',
      mp4Path,
    ]);
  }
}

export async function ensureDemoProject(): Promise<ProjectMeta> {
  const projectDir = getProjectDir(DEMO_PROJECT_ID);
  const projectJsonPath = path.join(projectDir, 'project.json');

  try {
    const [existingRaw, bibleRaw, sbRaw] = await Promise.all([
      fs.readFile(projectJsonPath, 'utf8'),
      fs.readFile(path.join(projectDir, 'bible', 'bible.json'), 'utf8'),
      fs.readFile(path.join(projectDir, 'episodes', 'ep01', 'storyboard.json'), 'utf8'),
    ]);
    const parsedMeta = JSON.parse(existingRaw) as ProjectMeta;
    const parsedBible = JSON.parse(bibleRaw) as { characters?: unknown[] };
    const parsedSb = JSON.parse(sbRaw) as { shots?: unknown[] };
    if (
      Array.isArray(parsedBible.characters) &&
      parsedBible.characters.length > 0 &&
      Array.isArray(parsedSb.shots) &&
      parsedSb.shots.length > 0
    ) {
      return parsedMeta;
    }
  } catch {
    // Proceed to generate or self-heal demo project on first run
  }

  const hw = await probeHardware();
  const nowIso = new Date().toISOString();

  await Promise.all([
    fs.mkdir(path.join(projectDir, 'bible', 'characters'), { recursive: true }),
    fs.mkdir(path.join(projectDir, 'bible', 'locations'), { recursive: true }),
    fs.mkdir(path.join(projectDir, 'bible', 'props'), { recursive: true }),
    fs.mkdir(path.join(projectDir, 'episodes', 'ep01', 'scenes', 'sc01'), { recursive: true }),
    fs.mkdir(path.join(projectDir, 'scenes', 'sc01'), { recursive: true }),
    fs.mkdir(path.join(projectDir, 'episodes', 'ep01', 'blockouts'), { recursive: true }),
    fs.mkdir(path.join(projectDir, 'episodes', 'ep01', 'keyframes'), { recursive: true }),
    fs.mkdir(path.join(projectDir, 'episodes', 'ep01', 'videos'), { recursive: true }),
    fs.mkdir(path.join(projectDir, 'episodes', 'ep01', 'audio'), { recursive: true }),
    fs.mkdir(path.join(projectDir, 'episodes', 'ep01', 'exports'), { recursive: true }),
  ]);

  // Write SVG turnaround 2x2 grids & concept art
  const linMasterRel = 'bible/characters/char_lin_master.svg';
  const linVar1Rel = 'bible/characters/char_lin_trench_2x2.svg';
  const linVar2Rel = 'bible/characters/char_lin_shirt_2x2.svg';
  const suMasterRel = 'bible/characters/char_su_master.svg';
  const suVar1Rel = 'bible/characters/char_su_jacket_2x2.svg';
  const suVar2Rel = 'bible/characters/char_su_injured_2x2.svg';
  const locIrRel = 'bible/locations/loc_interrogation.svg';
  const locCafeRel = 'bible/locations/loc_neon_cafe.svg';
  const propChipRel = 'bible/props/prop_prism_chip.svg';
  const propRecorderRel = 'bible/props/prop_reel_recorder.svg';

  await Promise.all([
    fs.writeFile(
      path.join(projectDir, linMasterRel),
      buildMasterCardSvg('林默 · Lin Mo', '重案组首席审讯官 · 骨相主卡 (181cm)', '#38bdf8'),
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, linVar1Rel),
      buildTurnaroundGridSvg({
        charName: '林默 Lin Mo',
        variantName: '雨夜深灰风衣',
        primaryColor: '#38bdf8',
        secondaryColor: '#1e293b',
        heightCm: 181,
      }),
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, linVar2Rel),
      buildTurnaroundGridSvg({
        charName: '林默 Lin Mo',
        variantName: '审讯室卷袖白衬衫',
        primaryColor: '#38bdf8',
        secondaryColor: '#64748b',
        heightCm: 181,
      }),
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, suMasterRel),
      buildMasterCardSvg('苏晚 · Su Wan', '零号记忆黑客 · 骨相主卡 (168cm)', '#f472b6'),
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, suVar1Rel),
      buildTurnaroundGridSvg({
        charName: '苏晚 Su Wan',
        variantName: '赛博机能黑夹克',
        primaryColor: '#f472b6',
        secondaryColor: '#31102f',
        heightCm: 168,
      }),
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, suVar2Rel),
      buildTurnaroundGridSvg({
        charName: '苏晚 Su Wan',
        variantName: '雨夜战损染血外套',
        primaryColor: '#fb7185',
        secondaryColor: '#4c0519',
        heightCm: 168,
      }),
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, locIrRel),
      buildMasterCardSvg(
        '第零号地下审讯室',
        '绑定 3D 白模: interrogation_room · 北侧单向观察镜 / 南侧安全机位区',
        '#0ea5e9',
      ),
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, locCafeRel),
      buildMasterCardSvg(
        '街角霓虹雨夜咖啡馆',
        '绑定 3D 白模: neon_cafe_booth · 西侧雨窗霓虹 / 中轴皮质卡座',
        '#ec4899',
      ),
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, propChipRel),
      buildMasterCardSvg(
        '“零号记忆”棱镜存储芯',
        '关键信物 · 六棱透明晶体泛青色微光（归属：苏晚）',
        '#22d3ee',
      ),
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, propRecorderRel),
      buildMasterCardSvg(
        '双盘磁带审讯录音机',
        '电子证物 · 拉丝钢机身与常亮红色 REC 指示灯（归属：林默）',
        '#ef4444',
      ),
      'utf8',
    ),
  ]);

  const bible: SeriesBible = {
    schemaVersion: SCHEMA_VERSION,
    characters: [
      {
        id: 'char_lin',
        name: '林默 (Lin Mo)',
        role: '重案组首席审讯官',
        boneStructurePrompt:
          '32-year-old East Asian male detective, sharp jawline, deep-set calm dark eyes, subtle thin scar across left eyebrow, damp short black hair, realistic pores',
        mannequinColor: '#38bdf8',
        heightCm: 181,
        defaultVoice: 'zh-CN-YunxiNeural',
        masterImage: linMasterRel,
        variants: [
          {
            id: 'var_lin_shirt',
            name: '审讯室卷袖白衬衫',
            wardrobePrompt:
              'rolled-up crisp off-white dress shirt, loosened dark tie, shoulder holster straps, silver wristwatch',
            gridImage2x2: linVar2Rel,
            status: 'ready',
          },
          {
            id: 'var_lin_trench',
            name: '雨夜深灰风衣',
            wardrobePrompt:
              'rain-soaked charcoal trench coat over dark turtleneck, water droplets on wool collar',
            gridImage2x2: linVar1Rel,
            status: 'ready',
          },
        ],
      },
      {
        id: 'char_su',
        name: '苏晚 (Su Wan)',
        role: '记忆黑客 · 零号证人',
        boneStructurePrompt:
          '26-year-old East Asian female hacker, high cheekbones, piercing cool amber-brown eyes, asymmetric short black bob cut, tiny silver neural port on right temple',
        mannequinColor: '#f472b6',
        heightCm: 168,
        defaultVoice: 'zh-CN-XiaoyiNeural',
        masterImage: suMasterRel,
        variants: [
          {
            id: 'var_su_jacket',
            name: '赛博机能黑夹克',
            wardrobePrompt:
              'matte black cropped techwear jacket with subtle cyan reflective piping, fingerless tactical gloves',
            gridImage2x2: suVar1Rel,
            status: 'ready',
          },
          {
            id: 'var_su_injured',
            name: '雨夜战损染血外套',
            wardrobePrompt:
              'torn damp techwear jacket with rain streaks and dark graze mark on left sleeve, pale tense expression',
            gridImage2x2: suVar2Rel,
            status: 'ready',
          },
        ],
      },
    ],
    locations: [
      {
        id: 'loc_interrogation',
        name: '第零号地下审讯室',
        roomPreset: 'interrogation_room',
        compassNotes:
          '北墙（-Z）为宽幅单向观察玻璃，东墙（+X）为重型铁门，中央横置金属审讯桌；林默固定坐西侧（面向东），苏晚固定坐东侧（面向西），所有机位严格驻留南侧（+Z）180° 安全半区。',
        lightingMood: '顶置孤立冷白荧光灯管直打桌面，单向镜反射幽蓝冷光，背景深灰高反差暗部',
        environmentPrompt:
          'brutalist underground interrogation room, cold overhead fluorescent tube, dark concrete walls, one-way mirror on north wall, brushed steel table in center',
        conceptImage: locIrRel,
        status: 'ready',
      },
      {
        id: 'loc_neon_cafe',
        name: '街角霓虹雨夜咖啡馆',
        roomPreset: 'neon_cafe_booth',
        compassNotes:
          '西墙（-X）为整面雨水滑落的落地玻璃窗，北侧（-Z）为意式浓缩吧台，中轴线红棕色皮质双人卡座。',
        lightingMood: '窗外洋红与青色赛博霓虹侧逆光，桌面暖琥珀色复古小台灯',
        environmentPrompt:
          'retro cyberpunk diner booth at night, heavy rain streaking neon magenta and cyan reflections across west window, warm amber table lamp',
        conceptImage: locCafeRel,
        status: 'ready',
      },
    ],
    props: [
      {
        id: 'prop_chip',
        name: '“零号记忆”棱镜存储芯',
        category: 'token',
        anchorPrompt:
          'hexagonal translucent quartz memory drive core, faint internal cyan bioluminescent circuitry, brushed titanium cap, thumb-sized',
        referenceImage: propChipRel,
        ownerCharacterId: 'char_su',
        status: 'ready',
      },
      {
        id: 'prop_recorder',
        name: '双盘磁带审讯录音机',
        category: 'device',
        anchorPrompt:
          'vintage heavy-duty brushed steel dual-reel analog police tape recorder, glowing red REC indicator LED, spinning magnetic tape reels',
        referenceImage: propRecorderRel,
        ownerCharacterId: 'char_lin',
        status: 'ready',
      },
    ],
  };

  // Stage Layout (180-degree Shot-Reverse-Shot in Interrogation Room)
  const actorLin: StageActorState = {
    characterId: 'char_lin',
    variantId: 'var_lin_shirt',
    label: '林默 (Lin Mo)',
    color: '#38bdf8',
    heightCm: 181,
    position: [-1.15, 0, 0],
    bodyYawDeg: 90,
    pose: 'sitting_upright',
    headYawDeg: 0,
    headPitchDeg: -2,
    lookAtTarget: [1.15, 1.15, 0],
  };

  const actorSu: StageActorState = {
    characterId: 'char_su',
    variantId: 'var_su_jacket',
    label: '苏晚 (Su Wan)',
    color: '#f472b6',
    heightCm: 168,
    position: [1.15, 0, 0],
    bodyYawDeg: -90,
    pose: 'sitting_slumped',
    headYawDeg: 0,
    headPitchDeg: 4,
    lookAtTarget: [-1.15, 1.25, 0],
  };

  const rig = compute180DegreeRig(actorLin, actorSu, 1);
  const closeupChipCam = {
    id: 'cam_cu_chip',
    name: 'CU 85mm 桌面证物与苏晚手部特写',
    preset: 'closeup_b' as const,
    focalLengthMm: 85 as const,
    position: [-0.25, 1.12, 1.18] as [number, number, number],
    target: [0.32, 0.82, 0.02] as [number, number, number],
  };

  const otsBLinEndCam = {
    ...rig.otsB,
    id: 'cam_ots_b_push',
    name: 'OTS-B 50mm 推近林默撑桌施压 (Frame B)',
    position: [
      Number((rig.otsB.position[0] - 0.28).toFixed(3)),
      Number((rig.otsB.position[1] + 0.06).toFixed(3)),
      Number((rig.otsB.position[2] - 0.14).toFixed(3)),
    ] as [number, number, number],
    target: [-0.95, 1.34, 0] as [number, number, number],
  };

  const stageLayout: StageLayout = {
    schemaVersion: SCHEMA_VERSION,
    sceneId: 'sc01',
    roomPreset: 'interrogation_room',
    safeSideSign: 1,
    actors: [actorLin, actorSu],
    fixtures: ROOM_PRESETS.interrogation_room.fixtures,
    cameras: [...rig.cameras, closeupChipCam],
  };

  // Write deterministic PNG blockouts & keyframes
  const blockoutSpecs = [
    { rel: 'episodes/ep01/blockouts/shot_01_A.png', bg: [15, 23, 42] as [number, number, number], l: [56, 189, 248] as [number, number, number], r: [244, 114, 182] as [number, number, number] },
    { rel: 'episodes/ep01/blockouts/shot_02_A.png', bg: [17, 24, 39] as [number, number, number], l: [30, 64, 175] as [number, number, number], r: [244, 114, 182] as [number, number, number] },
    { rel: 'episodes/ep01/blockouts/shot_03_A.png', bg: [15, 23, 42] as [number, number, number], l: [56, 189, 248] as [number, number, number], r: [131, 24, 67] as [number, number, number] },
    { rel: 'episodes/ep01/blockouts/shot_03_B.png', bg: [12, 20, 38] as [number, number, number], l: [14, 165, 233] as [number, number, number], r: [131, 24, 67] as [number, number, number] },
    { rel: 'episodes/ep01/blockouts/shot_04_A.png', bg: [8, 25, 38] as [number, number, number], l: [34, 211, 238] as [number, number, number], r: [244, 114, 182] as [number, number, number] },
  ];

  await Promise.all(
    blockoutSpecs.map((b) =>
      fs.writeFile(
        path.join(projectDir, b.rel),
        createSolidPngBuffer(640, 360, b.bg, b.l, b.r),
      ),
    ),
  );

  // Synthesize 4 playable MP4 takes + WAV stems
  const shotSynthConfigs = [
    { idx: 1, id: 'shot_01', bgHex: '0x0f172a', boxLeftX: 210, boxRightX: 820, tone: 220 },
    { idx: 2, id: 'shot_02', bgHex: '0x16132b', boxLeftX: 110, boxRightX: 690, tone: 330 },
    { idx: 3, id: 'shot_03', bgHex: '0x0c192c', boxLeftX: 310, boxRightX: 930, tone: 262 },
    { idx: 4, id: 'shot_04', bgHex: '0x091e26', boxLeftX: 460, boxRightX: 680, tone: 440 },
  ];

  await Promise.all(
    shotSynthConfigs.map((cfg) =>
      synthesizeDemoShotMedia({
        shotIndex: cfg.idx,
        mp4Path: path.join(projectDir, `episodes/ep01/videos/${cfg.id}_take1.mp4`),
        dialogueWavPath: path.join(projectDir, `episodes/ep01/audio/${cfg.id}_dialogue.wav`),
        ambienceWavPath: path.join(projectDir, `episodes/ep01/audio/${cfg.id}_ambience.wav`),
        vocalsWavPath: path.join(projectDir, `episodes/ep01/audio/${cfg.id}_vocals.wav`),
        ffmpegAvailable: hw.ffmpegAvailable,
        encoder: hw.preferredEncoder,
        bgHex: cfg.bgHex,
        boxLeftX: cfg.boxLeftX,
        boxRightX: cfg.boxRightX,
        toneFreqHz: cfg.tone,
      }),
    ),
  );

  const storyboard: Storyboard = {
    schemaVersion: SCHEMA_VERSION,
    episodeId: 'ep01',
    title: '第 1 集 · 《霓虹雨夜：第零号审讯》样板场',
    scenes: [
      {
        id: 'sc01',
        index: 1,
        title: '第一场 · 第零号审讯室正反打对峙',
        locationId: 'loc_interrogation',
        timeOfDay: '雨夜 02:17 / Rainy Night',
        summary:
          '重案组审讯官林默就“零号记忆棱镜芯”与黑客证人苏晚展开高压正反打交锋，全程严守南侧 180° 安全机位轴线。',
      },
    ],
    shots: [
      {
        id: 'shot_01',
        sceneId: 'sc01',
        index: 1,
        title: '双人对峙全景主镜 (Master)',
        shotSize: 'WS',
        focalLengthMm: 35,
        cameraPreset: 'master',
        interpolationMode: 'single',
        durationSec: 4,
        characterIds: ['char_lin', 'char_su'],
        variantMap: {
          char_lin: 'var_lin_shirt',
          char_su: 'var_su_jacket',
        },
        locationId: 'loc_interrogation',
        propIds: ['prop_recorder'],
        actionSummary:
          '冷白顶光笼罩金属审讯桌，林默端坐画面左侧按下磁带录音机，苏晚倚靠画面右侧铁椅冷眼相向。',
        motionDescription:
          'Subtle slow dolly forward from south safe zone, overhead fluorescent hum, tape reels spinning.',
        speakerCharacterId: 'char_lin',
        dialogue: '凌晨两点十七分，零号审讯开始。苏晚，昨晚咖啡馆停电那三分钟，你在哪？',
        veoPrompt:
          '35mm wide master shot from south camera zone inside dark brutalist interrogation room, north one-way mirror glowing faint cyan in background, detective Lin Mo in rolled white shirt sitting screen-left, hacker Su Wan in black techwear jacket sitting screen-right, steel tape recorder with red LED on metal table.',
        cameraRigA: rig.master,
        blockoutAPath: 'episodes/ep01/blockouts/shot_01_A.png',
        keyframeACandidates: [
          {
            id: 'kf_s01_a1',
            path: 'episodes/ep01/blockouts/shot_01_A.png',
            source: 'demo',
            createdAt: nowIso,
            notes: '35mm Master 构图预览帧',
          },
        ],
        keyframeBCandidates: [],
        activeKeyframeAId: 'kf_s01_a1',
        videoCandidates: hw.ffmpegAvailable
          ? [
              {
                id: 'vid_s01_t1',
                path: 'episodes/ep01/videos/shot_01_take1.mp4',
                source: 'demo',
                durationSec: 4,
                createdAt: nowIso,
                width: 1280,
                height: 720,
                hasEmbeddedAudio: true,
                notes: '预置合成样片 Take 1',
              },
            ]
          : [],
        activeVideoId: hw.ffmpegAvailable ? 'vid_s01_t1' : undefined,
        audioTracks: {
          dialogueTtsPath: 'episodes/ep01/audio/shot_01_dialogue.wav',
          dialogueDurationSec: 4,
          dialogueEngine: 'demo',
          vocalsStemPath: 'episodes/ep01/audio/shot_01_vocals.wav',
          ambienceStemPath: 'episodes/ep01/audio/shot_01_ambience.wav',
          ambienceGainDb: -6,
          stemMode: 'demo',
        },
        continuityAudit: {
          passed: true,
          score: 98,
          checkedAt: nowIso,
          issues: [],
        },
        status: hw.ffmpegAvailable ? 'video_ready' : 'keyframe_ready',
      },
      {
        id: 'shot_02',
        sceneId: 'sc01',
        index: 2,
        title: '过林默肩正打苏晚 (OTS-A)',
        shotSize: 'MCU',
        focalLengthMm: 50,
        cameraPreset: 'ots_a',
        interpolationMode: 'single',
        durationSec: 4,
        characterIds: ['char_lin', 'char_su'],
        variantMap: {
          char_lin: 'var_lin_shirt',
          char_su: 'var_su_jacket',
        },
        locationId: 'loc_interrogation',
        propIds: ['prop_recorder'],
        actionSummary:
          '摄影机位于林默右后方（左前景保留林默虚化肩颈），画面右侧苏晚微微抬眸看向左侧，嘴角浮现冷笑。',
        motionDescription:
          '50mm shallow depth-of-field OTS shot, Su Wan slightly tilts head up and smirks toward screen-left.',
        speakerCharacterId: 'char_su',
        dialogue: '林警官，你们单向镜后面的老式磁带，装得下真正的零号记忆吗？',
        veoPrompt:
          '50mm over-the-shoulder medium close-up, blurred white shirt shoulder of Lin Mo on screen-left foreground, sharp focus on Su Wan on screen-right looking screen-left, amber eyes reflecting cold fluorescent light, tiny silver temple port.',
        cameraRigA: rig.otsA,
        blockoutAPath: 'episodes/ep01/blockouts/shot_02_A.png',
        keyframeACandidates: [
          {
            id: 'kf_s02_a1',
            path: 'episodes/ep01/blockouts/shot_02_A.png',
            source: 'demo',
            createdAt: nowIso,
            notes: '50mm OTS-A 过肩正打预览帧',
          },
        ],
        keyframeBCandidates: [],
        activeKeyframeAId: 'kf_s02_a1',
        videoCandidates: hw.ffmpegAvailable
          ? [
              {
                id: 'vid_s02_t1',
                path: 'episodes/ep01/videos/shot_02_take1.mp4',
                source: 'demo',
                durationSec: 4,
                createdAt: nowIso,
                width: 1280,
                height: 720,
                hasEmbeddedAudio: true,
                notes: '预置合成样片 Take 1',
              },
            ]
          : [],
        activeVideoId: hw.ffmpegAvailable ? 'vid_s02_t1' : undefined,
        audioTracks: {
          dialogueTtsPath: 'episodes/ep01/audio/shot_02_dialogue.wav',
          dialogueDurationSec: 4,
          dialogueEngine: 'demo',
          vocalsStemPath: 'episodes/ep01/audio/shot_02_vocals.wav',
          ambienceStemPath: 'episodes/ep01/audio/shot_02_ambience.wav',
          ambienceGainDb: -6,
          stemMode: 'demo',
        },
        continuityAudit: {
          passed: true,
          score: 97,
          checkedAt: nowIso,
          issues: [],
        },
        status: hw.ffmpegAvailable ? 'video_ready' : 'keyframe_ready',
      },
      {
        id: 'shot_03',
        sceneId: 'sc01',
        index: 3,
        title: '过苏晚肩反打林默撑桌施压 (OTS-B A➔B)',
        shotSize: 'MCU',
        focalLengthMm: 50,
        cameraPreset: 'ots_b',
        interpolationMode: 'start_end',
        durationSec: 4,
        characterIds: ['char_lin', 'char_su'],
        variantMap: {
          char_lin: 'var_lin_shirt',
          char_su: 'var_su_jacket',
        },
        locationId: 'loc_interrogation',
        propIds: ['prop_chip', 'prop_recorder'],
        actionSummary:
          '同侧安全轴线反打：右前景虚化苏晚肩廓，左侧林默由端坐猛然前倾双手撑桌（A➔B 首尾双帧插值），将棱镜芯片推至桌心。',
        motionDescription:
          'Start-to-end keyframe interpolation: camera subtly pushes in as Lin Mo leans forward planting both hands on steel table.',
        speakerCharacterId: 'char_lin',
        dialogue: '别绕圈子。这枚棱镜存储芯，是在咖啡馆后巷积水里找到的。',
        veoPrompt:
          '50mm reverse over-the-shoulder shot from south safe axis, blurred black jacket shoulder of Su Wan on screen-right, sharp focus on detective Lin Mo screen-left leaning forward pressing hands onto metal table, intense gaze toward screen-right.',
        cameraRigA: rig.otsB,
        cameraRigB: otsBLinEndCam,
        blockoutAPath: 'episodes/ep01/blockouts/shot_03_A.png',
        blockoutBPath: 'episodes/ep01/blockouts/shot_03_B.png',
        keyframeACandidates: [
          {
            id: 'kf_s03_a1',
            path: 'episodes/ep01/blockouts/shot_03_A.png',
            source: 'demo',
            createdAt: nowIso,
            notes: 'Frame A: 林默端坐起幅',
          },
        ],
        keyframeBCandidates: [
          {
            id: 'kf_s03_b1',
            path: 'episodes/ep01/blockouts/shot_03_B.png',
            source: 'demo',
            createdAt: nowIso,
            notes: 'Frame B: 林默撑桌前倾落幅',
          },
        ],
        activeKeyframeAId: 'kf_s03_a1',
        activeKeyframeBId: 'kf_s03_b1',
        videoCandidates: hw.ffmpegAvailable
          ? [
              {
                id: 'vid_s03_t1',
                path: 'episodes/ep01/videos/shot_03_take1.mp4',
                source: 'demo',
                durationSec: 4,
                createdAt: nowIso,
                width: 1280,
                height: 720,
                hasEmbeddedAudio: true,
                notes: 'A➔B 双帧插值样片 Take 1',
              },
            ]
          : [],
        activeVideoId: hw.ffmpegAvailable ? 'vid_s03_t1' : undefined,
        audioTracks: {
          dialogueTtsPath: 'episodes/ep01/audio/shot_03_dialogue.wav',
          dialogueDurationSec: 4,
          dialogueEngine: 'demo',
          vocalsStemPath: 'episodes/ep01/audio/shot_03_vocals.wav',
          ambienceStemPath: 'episodes/ep01/audio/shot_03_ambience.wav',
          ambienceGainDb: -6,
          stemMode: 'demo',
        },
        continuityAudit: {
          passed: true,
          score: 99,
          checkedAt: nowIso,
          issues: [],
        },
        status: hw.ffmpegAvailable ? 'video_ready' : 'keyframe_ready',
      },
      {
        id: 'shot_04',
        sceneId: 'sc01',
        index: 4,
        title: '85mm 棱镜存储芯与指尖特写 (CU)',
        shotSize: 'CU',
        focalLengthMm: 85,
        cameraPreset: 'closeup_b',
        interpolationMode: 'single',
        durationSec: 4,
        characterIds: ['char_su'],
        variantMap: {
          char_su: 'var_su_jacket',
        },
        locationId: 'loc_interrogation',
        propIds: ['prop_chip'],
        actionSummary:
          '85mm 极浅景深特写：金属桌面上的六棱透明存储芯泛起幽青微光，苏晚戴战术半指手套的指尖缓缓按住芯片顶端。',
        motionDescription:
          '85mm macro close-up, glowing cyan hexagonal crystal chip on brushed steel table, gloved fingertips gently pressing down.',
        speakerCharacterId: 'char_su',
        dialogue: '一旦在这里读取它，整座城市的霓虹都会熄灭。',
        veoPrompt:
          '85mm macro cinema close-up, hexagonal translucent quartz memory chip glowing cyan on dark brushed steel table, female hand in black fingerless tactical glove entering from screen-right to press the crystal core, shallow bokeh red REC LED in background.',
        cameraRigA: closeupChipCam,
        blockoutAPath: 'episodes/ep01/blockouts/shot_04_A.png',
        keyframeACandidates: [
          {
            id: 'kf_s04_a1',
            path: 'episodes/ep01/blockouts/shot_04_A.png',
            source: 'demo',
            createdAt: nowIso,
            notes: '85mm 关键道具特写预览帧',
          },
        ],
        keyframeBCandidates: [],
        activeKeyframeAId: 'kf_s04_a1',
        videoCandidates: hw.ffmpegAvailable
          ? [
              {
                id: 'vid_s04_t1',
                path: 'episodes/ep01/videos/shot_04_take1.mp4',
                source: 'demo',
                durationSec: 4,
                createdAt: nowIso,
                width: 1280,
                height: 720,
                hasEmbeddedAudio: true,
                notes: '预置合成样片 Take 1',
              },
            ]
          : [],
        activeVideoId: hw.ffmpegAvailable ? 'vid_s04_t1' : undefined,
        audioTracks: {
          dialogueTtsPath: 'episodes/ep01/audio/shot_04_dialogue.wav',
          dialogueDurationSec: 4,
          dialogueEngine: 'demo',
          vocalsStemPath: 'episodes/ep01/audio/shot_04_vocals.wav',
          ambienceStemPath: 'episodes/ep01/audio/shot_04_ambience.wav',
          ambienceGainDb: -6,
          stemMode: 'demo',
        },
        continuityAudit: {
          passed: true,
          score: 96,
          checkedAt: nowIso,
          issues: [],
        },
        status: hw.ffmpegAvailable ? 'video_ready' : 'keyframe_ready',
      },
    ],
  };

  const projectMeta: ProjectMeta = {
    schemaVersion: SCHEMA_VERSION,
    id: DEMO_PROJECT_ID,
    title: '霓虹雨夜：第零号审讯 (Neon Rain: Interrogation #0)',
    synopsis:
      '开箱预置 4 镜 180° 正反打样板短片：重案组审讯官林默与记忆黑客苏晚围绕“零号记忆棱镜芯”展开雨夜审讯交锋。',
    aspectRatio: '16:9',
    fps: 24,
    stylePrompt:
      'neo-noir cyberpunk thriller cinema, ARRI Alexa Mini LF, anamorphic lens flare, high-contrast cold fluorescent and cyan neon rim light, realistic skin texture',
    defaultEpisodeId: 'ep01',
    episodes: [
      {
        id: 'ep01',
        title: '第 1 集 · 第零号审讯',
        index: 1,
      },
    ],
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const queueFile: AgentQueueFile = {
    schemaVersion: SCHEMA_VERSION,
    projectId: DEMO_PROJECT_ID,
    updatedAt: nowIso,
    tasks: [],
  };

  await Promise.all([
    fs.writeFile(projectJsonPath, `${JSON.stringify(projectMeta, null, 2)}\n`, 'utf8'),
    fs.writeFile(
      path.join(projectDir, 'bible', 'bible.json'),
      `${JSON.stringify(bible, null, 2)}\n`,
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, 'episodes', 'ep01', 'storyboard.json'),
      `${JSON.stringify(storyboard, null, 2)}\n`,
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, 'episodes', 'ep01', 'scenes', 'sc01', 'stage_layout.json'),
      `${JSON.stringify(stageLayout, null, 2)}\n`,
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, 'scenes', 'sc01', 'stage_layout.json'),
      `${JSON.stringify(stageLayout, null, 2)}\n`,
      'utf8',
    ),
    fs.writeFile(
      path.join(projectDir, 'agent_queue.json'),
      `${JSON.stringify(queueFile, null, 2)}\n`,
      'utf8',
    ),
  ]);

  return projectMeta;
}
