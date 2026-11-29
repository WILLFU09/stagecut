import {
  ASPECT_SPECS,
  type AspectRatio,
  type AspectSpec,
  type FocalLengthMm,
  type MannequinPoseId,
  type PropCategory,
  type RoomPresetId,
  type ShotSize,
  type StageActorState,
  type StageCameraRig,
  type StageFixture,
  type Vec3Tuple,
} from './types';

export { ASPECT_SPECS };
export type { AspectRatio, AspectSpec, FocalLengthMm, MannequinPoseId, RoomPresetId };

export const STUDIO_DIRS = {
  rootFolderName: 'AI影视制片工坊',
  scripts: '01_剧本与导演讲义',
  masters: '02_角色与场景母版',
  mastersCharacters: '02_角色与场景母版/演员角色',
  mastersLocations: '02_角色与场景母版/拍摄场地',
  mastersProps: '02_角色与场景母版/关键道具',
  mastersUploads: '02_角色与场景母版/参考素材',
  blockouts: '03_3D机位构图草图',
  keyframes: '04_同构首尾关键帧',
  videos: '05_Flow动态视频原片',
  audio: '06_配音与环境音效',
  exports: '07_成片与剪辑工程',
  system: '99_系统工程档案',
} as const;

export const FOCAL_LENGTH_OPTIONS: readonly FocalLengthMm[] = [16, 35, 50, 85] as const;

export const SHOT_SIZE_OPTIONS: ReadonlyArray<{
  id: ShotSize;
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'EWS', labelZh: 'EWS 大远景', labelEn: 'EWS Extreme Wide' },
  { id: 'WS', labelZh: 'WS 全景', labelEn: 'WS Wide Shot' },
  { id: 'MS', labelZh: 'MS 中景', labelEn: 'MS Medium Shot' },
  { id: 'MCU', labelZh: 'MCU 中近景', labelEn: 'MCU Medium Close-Up' },
  { id: 'CU', labelZh: 'CU 特写', labelEn: 'CU Close-Up' },
  { id: 'ECU', labelZh: 'ECU 大特写', labelEn: 'ECU Extreme Close-Up' },
];

export const PROP_CATEGORY_OPTIONS: ReadonlyArray<{
  id: PropCategory;
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'token', labelZh: '核心信物', labelEn: 'Key Token' },
  { id: 'document', labelZh: '档案证物', labelEn: 'Evidence / File' },
  { id: 'device', labelZh: '电子终端', labelEn: 'Device / Gadget' },
  { id: 'weapon', labelZh: '武器装备', labelEn: 'Weapon / Gear' },
  { id: 'vehicle', labelZh: '载具交通', labelEn: 'Vehicle' },
  { id: 'other', labelZh: '其他道具', labelEn: 'Other Prop' },
];

export const EDGE_TTS_VOICE_OPTIONS: ReadonlyArray<{
  id: string;
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'zh-CN-YunxiNeural', labelZh: '云希（青年冷峻男声）', labelEn: 'Yunxi (Young Male, Calm)' },
  { id: 'zh-CN-YunjianNeural', labelZh: '云健（沉稳硬汉男声）', labelEn: 'Yunjian (Deep Male, Firm)' },
  { id: 'zh-CN-XiaoxiaoNeural', labelZh: '晓晓（细腻都市女声）', labelEn: 'Xiaoxiao (Urban Female)' },
  { id: 'zh-CN-XiaoyiNeural', labelZh: '晓伊（清冷悬疑女声）', labelEn: 'Xiaoyi (Cool Female)' },
  { id: 'en-US-GuyNeural', labelZh: 'Guy（美式男声）', labelEn: 'Guy (US Male)' },
  { id: 'en-US-AriaNeural', labelZh: 'Aria（美式女声）', labelEn: 'Aria (US Female)' },
];

export interface RoomPresetSpec {
  id: RoomPresetId;
  nameZh: string;
  nameEn: string;
  compassSummaryZh: string;
  compassSummaryEn: string;
  lightingDefaultZh: string;
  lightingDefaultEn: string;
  dimensions: Vec3Tuple;
  floorColor: string;
  wallColor: string;
  ambientColor: string;
  keyLightColor: string;
  keyLightPosition: Vec3Tuple;
  fixtures: StageFixture[];
}

export const ROOM_PRESETS: Record<RoomPresetId, RoomPresetSpec> = {
  interrogation_room: {
    id: 'interrogation_room',
    nameZh: '审讯室（冷光单向镜）',
    nameEn: 'Interrogation Room (One-Way Mirror)',
    compassSummaryZh: '北墙单向观察镜（-Z），东侧重型铁门（+X），中央金属审讯长桌，南侧摄影安全区（+Z）',
    compassSummaryEn: 'North (-Z) one-way mirror, East (+X) steel door, center metal table, South (+Z) camera zone',
    lightingDefaultZh: '顶置孤立冷白荧光灯管 + 观察镜边缘幽蓝反光',
    lightingDefaultEn: 'Overhead cold fluorescent tube + subtle cyan rim off one-way glass',
    dimensions: [6.0, 3.2, 5.6],
    floorColor: '#1e2430',
    wallColor: '#283140',
    ambientColor: '#475569',
    keyLightColor: '#e2e8f0',
    keyLightPosition: [0, 2.9, 0],
    fixtures: [
      {
        id: 'ir_north_mirror',
        labelZh: '北墙单向观察镜',
        labelEn: 'North One-Way Mirror',
        kind: 'window',
        position: [0, 1.65, -2.74],
        size: [3.2, 1.3, 0.08],
        color: '#0f172a',
        emissive: '#0ea5e9',
      },
      {
        id: 'ir_east_door',
        labelZh: '东墙重型铁门',
        labelEn: 'East Heavy Steel Door',
        kind: 'door',
        position: [2.94, 1.05, -1.2],
        size: [0.08, 2.1, 1.0],
        color: '#334155',
      },
      {
        id: 'ir_table',
        labelZh: '中央金属审讯桌',
        labelEn: 'Metal Interrogation Table',
        kind: 'table',
        position: [0, 0.38, 0],
        size: [1.6, 0.76, 0.85],
        color: '#475569',
      },
      {
        id: 'ir_chair_west',
        labelZh: '西侧审讯官椅',
        labelEn: 'West Detective Chair',
        kind: 'chair',
        position: [-1.15, 0.24, 0],
        size: [0.5, 0.48, 0.5],
        color: '#1e293b',
      },
      {
        id: 'ir_chair_east',
        labelZh: '东侧受审铁椅',
        labelEn: 'East Suspect Chair',
        kind: 'chair',
        position: [1.15, 0.24, 0],
        size: [0.5, 0.48, 0.5],
        color: '#1e293b',
      },
      {
        id: 'ir_pendant_lamp',
        labelZh: '顶置审讯冷光灯箱',
        labelEn: 'Overhead Pendant Light',
        kind: 'lamp',
        position: [0, 2.65, 0],
        size: [1.1, 0.1, 0.35],
        color: '#f8fafc',
        emissive: '#cbd5e1',
      },
    ],
  },
  neon_cafe_booth: {
    id: 'neon_cafe_booth',
    nameZh: '街角咖啡馆卡座',
    nameEn: 'Corner Cafe Booth',
    compassSummaryZh: '西侧落地玻璃窗透入冷暖街景光影（-X），北侧吧台（-Z），中轴双人对坐皮质卡座',
    compassSummaryEn: 'West (-X) street-facing glass window, North (-Z) counter, center leather diner booth',
    lightingDefaultZh: '窗外街景冷暖侧逆光 + 桌面暖黄小台灯',
    lightingDefaultEn: 'Street window warm/cool rim light + warm amber table lamp',
    dimensions: [6.4, 3.2, 5.8],
    floorColor: '#1f1726',
    wallColor: '#2d1f36',
    ambientColor: '#701a75',
    keyLightColor: '#f59e0b',
    keyLightPosition: [-2.2, 2.0, 0],
    fixtures: [
      {
        id: 'cafe_west_window',
        labelZh: '西侧街景落地窗',
        labelEn: 'West Street Window',
        kind: 'window',
        position: [-3.14, 1.5, 0],
        size: [0.08, 2.0, 3.6],
        color: '#1e1b4b',
        emissive: '#ec4899',
      },
      {
        id: 'cafe_north_bar',
        labelZh: '北侧复古吧台',
        labelEn: 'North Espresso Bar',
        kind: 'desk',
        position: [0.6, 0.55, -2.2],
        size: [3.2, 1.1, 0.7],
        color: '#3f2722',
      },
      {
        id: 'cafe_table',
        labelZh: '卡座木纹餐桌',
        labelEn: 'Booth Table',
        kind: 'table',
        position: [-1.2, 0.37, 0.2],
        size: [1.2, 0.74, 0.8],
        color: '#78350f',
      },
      {
        id: 'cafe_sofa_north',
        labelZh: '北侧卡座长椅',
        labelEn: 'North Booth Sofa',
        kind: 'chair',
        position: [-1.2, 0.42, -0.65],
        size: [1.3, 0.84, 0.6],
        color: '#7f1d1d',
      },
      {
        id: 'cafe_sofa_south',
        labelZh: '南侧卡座长椅',
        labelEn: 'South Booth Sofa',
        kind: 'chair',
        position: [-1.2, 0.42, 1.05],
        size: [1.3, 0.84, 0.6],
        color: '#7f1d1d',
      },
    ],
  },
  executive_office: {
    id: 'executive_office',
    nameZh: '高空摩天楼总裁办',
    nameEn: 'Skyscraper Executive Office',
    compassSummaryZh: '北侧全景百叶落地窗俯瞰城市天际线（-Z），偏北宽大黑胡桃老板台，西侧真皮会客沙发（-X）',
    compassSummaryEn: 'North (-Z) skyline floor-to-ceiling window, north-center executive desk, West (-X) sofa',
    lightingDefaultZh: '城市夜景冷蓝天际线背光 + 桌面建筑师暖光台灯',
    lightingDefaultEn: 'City skyline cool blue backlight + warm architectural desk lamp',
    dimensions: [7.6, 3.6, 6.8],
    floorColor: '#1c1917',
    wallColor: '#292524',
    ambientColor: '#334155',
    keyLightColor: '#fde68a',
    keyLightPosition: [1.2, 2.8, 1.4],
    fixtures: [
      {
        id: 'exec_skyline_window',
        labelZh: '北侧全景天际线落地窗',
        labelEn: 'North Skyline Window',
        kind: 'window',
        position: [0, 1.8, -3.34],
        size: [5.8, 2.8, 0.08],
        color: '#0f172a',
        emissive: '#38bdf8',
      },
      {
        id: 'exec_desk',
        labelZh: '黑胡桃总裁办公桌',
        labelEn: 'Executive Walnut Desk',
        kind: 'desk',
        position: [0, 0.39, -1.1],
        size: [2.2, 0.78, 0.95],
        color: '#451a03',
      },
      {
        id: 'exec_boss_chair',
        labelZh: '高背真皮大班椅',
        labelEn: 'Executive Leather Chair',
        kind: 'chair',
        position: [0, 0.55, -2.0],
        size: [0.68, 1.1, 0.68],
        color: '#1c1917',
      },
      {
        id: 'exec_west_sofa',
        labelZh: '西侧会客长沙发',
        labelEn: 'West Lounge Sofa',
        kind: 'chair',
        position: [-2.6, 0.4, 0.9],
        size: [0.85, 0.8, 2.2],
        color: '#334155',
      },
    ],
  },
  rainy_bedroom: {
    id: 'rainy_bedroom',
    nameZh: '雨夜公寓卧房',
    nameEn: 'Rainy Apartment Bedroom',
    compassSummaryZh: '东侧飘窗映出雨滴投影（+X），北墙靠床头（-Z），西墙衣柜与房门（-X）',
    compassSummaryEn: 'East (+X) bay window with rain shadows, North (-Z) bed headboard, West (-X) wardrobe & door',
    lightingDefaultZh: '窗外青灰路灯散射光 + 床头微弱琥珀色壁灯',
    lightingDefaultEn: 'Diffused slate streetlight from East window + dim amber bedside sconce',
    dimensions: [5.2, 3.0, 4.8],
    floorColor: '#231f20',
    wallColor: '#322d31',
    ambientColor: '#475569',
    keyLightColor: '#fdba74',
    keyLightPosition: [-1.4, 1.6, -1.6],
    fixtures: [
      {
        id: 'bed_main',
        labelZh: '北侧双人床',
        labelEn: 'Queen Bed',
        kind: 'bed',
        position: [0, 0.28, -1.1],
        size: [1.8, 0.56, 2.1],
        color: '#334155',
      },
      {
        id: 'bed_east_window',
        labelZh: '东侧雨夜飘窗',
        labelEn: 'East Rain Bay Window',
        kind: 'window',
        position: [2.54, 1.45, -0.3],
        size: [0.08, 1.7, 2.2],
        color: '#1e293b',
        emissive: '#64748b',
      },
      {
        id: 'bed_west_door',
        labelZh: '西墙卧室房门',
        labelEn: 'West Bedroom Door',
        kind: 'door',
        position: [-2.54, 1.05, 1.1],
        size: [0.08, 2.1, 0.95],
        color: '#44403c',
      },
      {
        id: 'bed_nightstand',
        labelZh: '床头柜与暖光灯',
        labelEn: 'Nightstand & Lamp',
        kind: 'lamp',
        position: [-1.25, 0.35, -1.85],
        size: [0.48, 0.7, 0.45],
        color: '#78350f',
        emissive: '#f59e0b',
      },
    ],
  },
  alleyway_corner: {
    id: 'alleyway_corner',
    nameZh: '赛博后巷拐角（积水反光）',
    nameEn: 'Cyberpunk Wet Alley Corner',
    compassSummaryZh: '北端铁丝网死胡同与霓虹灯牌（-Z），东西两侧高耸砖墙与排风管道，地面潮湿积水倒影',
    compassSummaryEn: 'North (-Z) chain-link fence & neon sign, East/West brick canyon walls, wet asphalt puddles',
    lightingDefaultZh: '高挂青红双色故障霓虹招牌 + 地面水洼镜面反光',
    lightingDefaultEn: 'High cyan/crimson flickering neon signage + wet asphalt specular reflections',
    dimensions: [5.4, 4.4, 8.0],
    floorColor: '#0f172a',
    wallColor: '#1e293b',
    ambientColor: '#0e7490',
    keyLightColor: '#22d3ee',
    keyLightPosition: [-1.5, 3.4, -2.0],
    fixtures: [
      {
        id: 'alley_neon_sign',
        labelZh: '北墙竖排霓虹灯牌',
        labelEn: 'Vertical Neon Sign',
        kind: 'lamp',
        position: [-1.8, 2.8, -3.7],
        size: [0.7, 1.8, 0.2],
        color: '#0f172a',
        emissive: '#06b6d4',
      },
      {
        id: 'alley_dumpster',
        labelZh: '东墙工业垃圾箱掩体',
        labelEn: 'East Metal Dumpster',
        kind: 'prop_block',
        position: [1.85, 0.6, -0.8],
        size: [1.1, 1.2, 1.8],
        color: '#14532d',
      },
      {
        id: 'alley_pillar',
        labelZh: '西侧蒸汽排风立柱',
        labelEn: 'West Steam Pipe Pillar',
        kind: 'pillar',
        position: [-2.2, 2.0, 0.6],
        size: [0.5, 4.0, 0.5],
        color: '#334155',
      },
    ],
  },
};

export interface MannequinPoseSpec {
  id: MannequinPoseId;
  nameZh: string;
  nameEn: string;
  pelvisOffsetYFactor: number;
  eyeHeightFactor: number;
  torsoRotDeg: Vec3Tuple;
  leftUpperArmDeg: Vec3Tuple;
  leftForearmDeg: Vec3Tuple;
  rightUpperArmDeg: Vec3Tuple;
  rightForearmDeg: Vec3Tuple;
  leftThighDeg: Vec3Tuple;
  leftShinDeg: Vec3Tuple;
  rightThighDeg: Vec3Tuple;
  rightShinDeg: Vec3Tuple;
  defaultHeadYawDeg?: number;
  defaultHeadPitchDeg?: number;
}

export const MANNEQUIN_POSES: Record<MannequinPoseId, MannequinPoseSpec> = {
  standing_neutral: {
    id: 'standing_neutral',
    nameZh: '自然站立',
    nameEn: 'Standing Neutral',
    pelvisOffsetYFactor: 0.53,
    eyeHeightFactor: 0.93,
    torsoRotDeg: [0, 0, 0],
    leftUpperArmDeg: [4, 0, 8],
    leftForearmDeg: [-10, 0, 0],
    rightUpperArmDeg: [4, 0, -8],
    rightForearmDeg: [-10, 0, 0],
    leftThighDeg: [0, 0, 2],
    leftShinDeg: [2, 0, 0],
    rightThighDeg: [0, 0, -2],
    rightShinDeg: [2, 0, 0],
  },
  standing_confident: {
    id: 'standing_confident',
    nameZh: '气场叉腰站立',
    nameEn: 'Standing Confident',
    pelvisOffsetYFactor: 0.53,
    eyeHeightFactor: 0.94,
    torsoRotDeg: [-4, 6, 0],
    leftUpperArmDeg: [10, 0, 36],
    leftForearmDeg: [-65, 25, -35],
    rightUpperArmDeg: [10, 0, -36],
    rightForearmDeg: [-65, -25, 35],
    leftThighDeg: [-3, 0, 7],
    leftShinDeg: [4, 0, 0],
    rightThighDeg: [3, 0, -7],
    rightShinDeg: [4, 0, 0],
  },
  pointing_forward: {
    id: 'pointing_forward',
    nameZh: '抬手质问指认',
    nameEn: 'Pointing Forward',
    pelvisOffsetYFactor: 0.52,
    eyeHeightFactor: 0.92,
    torsoRotDeg: [6, -12, 0],
    leftUpperArmDeg: [12, 0, 10],
    leftForearmDeg: [-22, 0, 0],
    rightUpperArmDeg: [-82, 10, -4],
    rightForearmDeg: [-8, 0, 0],
    leftThighDeg: [8, 0, 4],
    leftShinDeg: [8, 0, 0],
    rightThighDeg: [-10, 0, -4],
    rightShinDeg: [10, 0, 0],
  },
  arms_crossed: {
    id: 'arms_crossed',
    nameZh: '抱臂审视',
    nameEn: 'Arms Crossed',
    pelvisOffsetYFactor: 0.53,
    eyeHeightFactor: 0.93,
    torsoRotDeg: [-3, 0, 0],
    leftUpperArmDeg: [-45, 25, -18],
    leftForearmDeg: [-85, 0, -50],
    rightUpperArmDeg: [-45, -25, 18],
    rightForearmDeg: [-85, 0, 50],
    leftThighDeg: [0, 0, 4],
    leftShinDeg: [2, 0, 0],
    rightThighDeg: [-4, 0, -5],
    rightShinDeg: [6, 0, 0],
  },
  sitting_upright: {
    id: 'sitting_upright',
    nameZh: '端坐对峙',
    nameEn: 'Sitting Upright',
    pelvisOffsetYFactor: 0.31,
    eyeHeightFactor: 0.72,
    torsoRotDeg: [2, 0, 0],
    leftUpperArmDeg: [-24, 0, 8],
    leftForearmDeg: [-66, 12, 0],
    rightUpperArmDeg: [-24, 0, -8],
    rightForearmDeg: [-66, -12, 0],
    leftThighDeg: [-88, 0, 5],
    leftShinDeg: [88, 0, 0],
    rightThighDeg: [-88, 0, -5],
    rightShinDeg: [88, 0, 0],
  },
  sitting_slumped: {
    id: 'sitting_slumped',
    nameZh: '颓坐倚靠（受审/疲惫）',
    nameEn: 'Sitting Slumped',
    pelvisOffsetYFactor: 0.29,
    eyeHeightFactor: 0.67,
    torsoRotDeg: [18, 0, 0],
    leftUpperArmDeg: [-15, 0, 12],
    leftForearmDeg: [-48, 22, 0],
    rightUpperArmDeg: [-15, 0, -12],
    rightForearmDeg: [-48, -22, 0],
    leftThighDeg: [-78, 0, 10],
    leftShinDeg: [68, 0, 0],
    rightThighDeg: [-78, 0, -10],
    rightShinDeg: [68, 0, 0],
    defaultHeadPitchDeg: 14,
  },
  leaning_forward: {
    id: 'leaning_forward',
    nameZh: '双手撑桌前倾施压',
    nameEn: 'Leaning Forward (Pressing)',
    pelvisOffsetYFactor: 0.48,
    eyeHeightFactor: 0.82,
    torsoRotDeg: [28, 0, 0],
    leftUpperArmDeg: [-46, 0, 14],
    leftForearmDeg: [-12, 0, 0],
    rightUpperArmDeg: [-46, 0, -14],
    rightForearmDeg: [-12, 0, 0],
    leftThighDeg: [-8, 0, 6],
    leftShinDeg: [12, 0, 0],
    rightThighDeg: [-8, 0, -6],
    rightShinDeg: [12, 0, 0],
    defaultHeadPitchDeg: -12,
  },
  kneeling: {
    id: 'kneeling',
    nameZh: '单膝/双膝跪地',
    nameEn: 'Kneeling',
    pelvisOffsetYFactor: 0.28,
    eyeHeightFactor: 0.66,
    torsoRotDeg: [8, 0, 0],
    leftUpperArmDeg: [10, 0, 12],
    leftForearmDeg: [-25, 0, 0],
    rightUpperArmDeg: [10, 0, -12],
    rightForearmDeg: [-25, 0, 0],
    leftThighDeg: [12, 0, 4],
    leftShinDeg: [125, 0, 0],
    rightThighDeg: [-85, 0, -4],
    rightShinDeg: [90, 0, 0],
  },
  lying_down: {
    id: 'lying_down',
    nameZh: '倒地仰卧',
    nameEn: 'Lying Down',
    pelvisOffsetYFactor: 0.09,
    eyeHeightFactor: 0.16,
    torsoRotDeg: [-88, 0, 0],
    leftUpperArmDeg: [0, 0, 28],
    leftForearmDeg: [-15, 0, 0],
    rightUpperArmDeg: [0, 0, -35],
    rightForearmDeg: [-25, 0, 0],
    leftThighDeg: [0, 0, 8],
    leftShinDeg: [6, 0, 0],
    rightThighDeg: [0, 0, -12],
    rightShinDeg: [14, 0, 0],
  },
  walking_stride: {
    id: 'walking_stride',
    nameZh: '迈步走位',
    nameEn: 'Walking Stride',
    pelvisOffsetYFactor: 0.51,
    eyeHeightFactor: 0.92,
    torsoRotDeg: [5, -6, 0],
    leftUpperArmDeg: [-26, 0, 8],
    leftForearmDeg: [-24, 0, 0],
    rightUpperArmDeg: [24, 0, -8],
    rightForearmDeg: [-18, 0, 0],
    leftThighDeg: [24, 0, 2],
    leftShinDeg: [18, 0, 0],
    rightThighDeg: [-28, 0, -2],
    rightShinDeg: [12, 0, 0],
  },
  defensive_step_back: {
    id: 'defensive_step_back',
    nameZh: '警觉后撤防御',
    nameEn: 'Defensive Step Back',
    pelvisOffsetYFactor: 0.47,
    eyeHeightFactor: 0.87,
    torsoRotDeg: [-8, 16, 0],
    leftUpperArmDeg: [-58, 15, 18],
    leftForearmDeg: [-65, 0, 0],
    rightUpperArmDeg: [-48, -15, -18],
    rightForearmDeg: [-72, 0, 0],
    leftThighDeg: [-32, 0, 8],
    leftShinDeg: [38, 0, 0],
    rightThighDeg: [18, 0, -8],
    rightShinDeg: [28, 0, 0],
  },
  looking_over_shoulder: {
    id: 'looking_over_shoulder',
    nameZh: '背身回眸',
    nameEn: 'Looking Over Shoulder',
    pelvisOffsetYFactor: 0.53,
    eyeHeightFactor: 0.93,
    torsoRotDeg: [0, 28, 0],
    leftUpperArmDeg: [8, 0, 10],
    leftForearmDeg: [-14, 0, 0],
    rightUpperArmDeg: [-12, 0, -10],
    rightForearmDeg: [-26, 0, 0],
    leftThighDeg: [-6, 0, 3],
    leftShinDeg: [4, 0, 0],
    rightThighDeg: [8, 0, -3],
    rightShinDeg: [6, 0, 0],
    defaultHeadYawDeg: 56,
  },
};

/**
 * Computes Three.js PerspectiveCamera vertical FOV (in degrees) from a 35mm full-frame
 * optical focal length (e.g. 16 / 35 / 50 / 85mm) and viewport aspect ratio (width / height).
 *
 * For landscape / scope (`aspectNum >= 1`), uses standard 36mm horizontal full-frame gate.
 * For vertical short-drama (`aspectNum < 1`, e.g. 9:16), models a physically 90°-rotated
 * cinema camera where the 36mm long gate runs vertically, preventing extreme fisheye distortion.
 */
export function computeVerticalFovDeg(focalMm: number, aspectNum: number): number {
  const safeFocal = Math.max(8, Math.min(300, Number.isFinite(focalMm) ? focalMm : 35));
  const safeAspect = Math.max(0.25, Math.min(4.0, Number.isFinite(aspectNum) ? aspectNum : 16 / 9));
  const sensorHeightMm = safeAspect >= 1 ? 36 / safeAspect : 36;
  const vFovRad = 2 * Math.atan(sensorHeightMm / (2 * safeFocal));
  return Number(((vFovRad * 180) / Math.PI).toFixed(2));
}

export type RigActorInput = Pick<StageActorState, 'position'> &
  Partial<Pick<StageActorState, 'heightCm' | 'pose' | 'characterId' | 'label'>>;

export interface ThreeCamera180Rig {
  lineStart: Vec3Tuple;
  lineEnd: Vec3Tuple;
  midpoint: Vec3Tuple;
  safeNormal: Vec3Tuple;
  master: StageCameraRig;
  otsA: StageCameraRig;
  otsB: StageCameraRig;
  cameras: [StageCameraRig, StageCameraRig, StageCameraRig];
}

function getActorEyeY(actor: RigActorInput): number {
  const heightM = Math.max(1.2, Math.min(2.3, (actor.heightCm ?? 175) / 100));
  const poseSpec = actor.pose ? MANNEQUIN_POSES[actor.pose] : MANNEQUIN_POSES.standing_neutral;
  return actor.position[1] + heightM * poseSpec.eyeHeightFactor;
}

function roundVec3(v: Vec3Tuple): Vec3Tuple {
  return [Number(v[0].toFixed(3)), Number(v[1].toFixed(3)), Number(v[2].toFixed(3))];
}

interface MasterFramingContext {
  roomPreset: RoomPresetId;
  aspectRatio: AspectRatio;
  fixtures?: readonly StageFixture[];
}

/** Intersect the open sightline with the fixture in its own (possibly rotated) axes. */
function fixtureBlocksSightline(from: Vec3Tuple, to: Vec3Tuple, fixture: StageFixture): boolean {
  const rotation = ((fixture.rotationYDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const localPoint = ([x, y, z]: Vec3Tuple): Vec3Tuple => {
    const dx = x - fixture.position[0];
    const dz = z - fixture.position[2];
    return [dx * cos - dz * sin, y - fixture.position[1], dx * sin + dz * cos];
  };
  const start = localPoint(from);
  const end = localPoint(to);
  let enter = 0;
  let exit = 1;
  for (let axis = 0; axis < 3; axis++) {
    const half = fixture.size[axis] * 0.5;
    const delta = end[axis] - start[axis];
    if (Math.abs(delta) < 0.00001) {
      if (Math.abs(start[axis]) > half) return false;
      continue;
    }
    const t1 = (-half - start[axis]) / delta;
    const t2 = (half - start[axis]) / delta;
    enter = Math.max(enter, Math.min(t1, t2));
    exit = Math.min(exit, Math.max(t1, t2));
    if (enter > exit) return false;
  }
  return true;
}

/**
 * Keep the 35mm two-shot on the existing side of the action line. A vertical gate
 * often needs more distance than a corner booth allows straight out to the side.
 * In that case turn along the SAME side before clipping either actor or crossing a wall.
 */
export function frameActorPair(
  actorA: RigActorInput,
  actorB: RigActorInput,
  safeSideSign: 1 | -1,
  context: MasterFramingContext,
): Pick<StageCameraRig, 'position' | 'target'> | null {
  const room = ROOM_PRESETS[context.roomPreset];
  const fixtures = context.fixtures ?? room.fixtures;
  const aspect = ASPECT_SPECS[context.aspectRatio].aspectNum;
  const tanV = Math.tan((computeVerticalFovDeg(35, aspect) * Math.PI) / 360);
  const tanH = tanV * aspect;
  const eyeA: Vec3Tuple = [actorA.position[0], getActorEyeY(actorA), actorA.position[2]];
  const eyeB: Vec3Tuple = [actorB.position[0], getActorEyeY(actorB), actorB.position[2]];
  const midX = (eyeA[0] + eyeB[0]) / 2;
  const midZ = (eyeA[2] + eyeB[2]) / 2;
  const length = Math.hypot(eyeB[0] - eyeA[0], eyeB[2] - eyeA[2]);
  const dx = length > 0.001 ? (eyeB[0] - eyeA[0]) / length : 1;
  const dz = length > 0.001 ? (eyeB[2] - eyeA[2]) / length : 0;
  const headTop = Math.max(eyeA[1], eyeB[1]) + 0.15;
  const bottom = Math.min(actorA.position[1], actorB.position[1]);
  // Include shoulder width on both figures and keep the heads inside the action-safe frame.
  const radius = Math.max(actorA.heightCm ?? 175, actorB.heightCm ?? 175) * 0.0014;
  const cameraY = (eyeA[1] + eyeB[1]) / 2 + 0.08;
  let best: Pick<StageCameraRig, 'position' | 'target'> | null = null;
  let bestCoverage = 0;
  const toWall = (mid: number, normal: number, size: number): number =>
    Math.abs(normal) < 0.00001 ? Infinity : (Math.sign(normal) * (size / 2 - 0.18) - mid) / normal;
  for (const degrees of [0, 15, -15, 30, -30, 40, -40, 50, -50, 55, -55, 60, -60, 65, -65]) {
    const yaw = (degrees * Math.PI) / 180;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const nx = -dz * safeSideSign * cos + dx * sin;
    const nz = dx * safeSideSign * cos + dz * sin;
    const nearDepth = (length / 2) * Math.abs(sin) + radius;
    const widthDepth = ((length / 2) * cos + radius) / (0.88 * tanH);
    const heightDepth = (headTop - bottom) / (2 * 0.86 * tanV);
    // A small setback from the room shell keeps the near clipping plane inside the set.
    const distance = Math.min(
      nearDepth + Math.max(widthDepth, heightDepth),
      toWall(midX, nx, room.dimensions[0]),
      toWall(midZ, nz, room.dimensions[2]),
    );
    if (distance <= nearDepth + 0.25) continue;
    const position: Vec3Tuple = [midX + nx * distance, cameraY, midZ + nz * distance];
    const blocked = fixtures.some((fixture) =>
      fixtureBlocksSightline(position, eyeA, fixture) || fixtureBlocksSightline(position, eyeB, fixture),
    );
    if (blocked) continue;
    const clearDepth = distance - nearDepth;
    const widthCoverage = Math.min(1, clearDepth / widthDepth);
    const heightCoverage = Math.min(1, clearDepth / heightDepth);
    // Prefer both actors in frame over a full-length view of only one.
    const coverage = widthCoverage * 0.8 + heightCoverage * 0.2;
    if (coverage <= bestCoverage) continue;
    bestCoverage = coverage;
    const targetY = Math.max((bottom + headTop) / 2, headTop - clearDepth * 0.86 * tanV);
    best = { position: roundVec3(position), target: roundVec3([midX, targetY, midZ]) };
    if (coverage >= 0.99999) break;
  }
  return best;
}

/**
 * Solves the 180-degree Line-of-Action 3-camera setup (Master + OTS-A + OTS-B)
 * strictly staying on the `safeSideSign` (+1 or -1) half-plane so screen direction
 * and eyeline continuity never flip between cuts.
 */
export function compute180DegreeRig(
  actorA: RigActorInput,
  actorB: RigActorInput,
  safeSideSign: 1 | -1 = 1,
  framing?: MasterFramingContext,
): ThreeCamera180Rig {
  const ax = actorA.position[0];
  const az = actorA.position[2];
  const bx = actorB.position[0];
  const bz = actorB.position[2];

  let dx = bx - ax;
  let dz = bz - az;
  let dist = Math.hypot(dx, dz);
  if (dist < 0.001) {
    dx = 1;
    dz = 0;
    dist = 1;
  } else {
    dx /= dist;
    dz /= dist;
  }

  const clampedDist = Math.max(1.2, Math.min(6.0, dist));
  const sign = safeSideSign === -1 ? -1 : 1;
  // Safe normal strictly perpendicular to A->B in XZ plane
  const nx = sign * -dz;
  const nz = sign * dx;

  const eyeA = getActorEyeY(actorA);
  const eyeB = getActorEyeY(actorB);
  const avgEyeY = (eyeA + eyeB) * 0.5;

  const midX = (ax + bx) * 0.5;
  const midZ = (az + bz) * 0.5;

  const masterDist = Math.max(2.5, clampedDist * 1.32);
  const fitted = framing?.roomPreset === 'neon_cafe_booth'
    ? frameActorPair(actorA, actorB, safeSideSign, framing)
    : null;
  const master: StageCameraRig = {
    id: 'cam_master',
    name: 'Master 35mm 全景主镜',
    preset: 'master',
    focalLengthMm: 35,
    position: fitted?.position ?? roundVec3([midX + nx * masterDist, avgEyeY + 0.06, midZ + nz * masterDist]),
    target: fitted?.target ?? roundVec3([midX, avgEyeY - 0.08, midZ]),
  };

  // OTS-A: Behind Actor A on safe side, shooting Actor B's face (50mm)
  const otsBackOffset = 0.68;
  const otsSideOffset = 0.44;
  const otsA: StageCameraRig = {
    id: 'cam_ots_a',
    name: `OTS-A 50mm 过肩拍 ${actorB.label ?? 'B'}`,
    preset: 'ots_a',
    focalLengthMm: 50,
    position: roundVec3([
      ax - dx * otsBackOffset + nx * otsSideOffset,
      eyeA + 0.04,
      az - dz * otsBackOffset + nz * otsSideOffset,
    ]),
    target: roundVec3([bx - nx * 0.06, eyeB - 0.03, bz - nz * 0.06]),
  };

  // OTS-B: Behind Actor B on the EXACT SAME safe side (+nx, +nz), shooting Actor A's face (50mm)
  const otsB: StageCameraRig = {
    id: 'cam_ots_b',
    name: `OTS-B 50mm 过肩拍 ${actorA.label ?? 'A'}`,
    preset: 'ots_b',
    focalLengthMm: 50,
    position: roundVec3([
      bx + dx * otsBackOffset + nx * otsSideOffset,
      eyeB + 0.04,
      bz + dz * otsBackOffset + nz * otsSideOffset,
    ]),
    target: roundVec3([ax - nx * 0.06, eyeA - 0.03, az - nz * 0.06]),
  };

  return {
    lineStart: roundVec3([ax, avgEyeY, az]),
    lineEnd: roundVec3([bx, avgEyeY, bz]),
    midpoint: roundVec3([midX, avgEyeY, midZ]),
    safeNormal: roundVec3([nx, 0, nz]),
    master,
    otsA,
    otsB,
    cameras: [master, otsA, otsB],
  };
}
