import { spawn } from 'node:child_process';
import os from 'node:os';
import type {
  ComputeBackend,
  GpuVendor,
  HardwareProfile,
  HardwareTier,
  VideoEncoderId,
} from '../../shared/types';

const ENCODER_PRIORITY: readonly VideoEncoderId[] = [
  'h264_nvenc',
  'h264_videotoolbox',
  'h264_amf',
  'h264_qsv',
  'libx264',
] as const;

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runProcess(
  command: string,
  args: readonly string[],
  timeoutMs = 4000,
): Promise<ExecResult> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';

    const child = spawn(command, [...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        resolve({ code: -1, stdout, stderr: `${stderr}\nTimeout` });
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: err.message });
      }
    });

    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout, stderr });
      }
    });
  });
}

interface RawGpuInfo {
  gpuName: string;
  vramMb: number;
  vendor: GpuVendor;
  driverVersion?: string;
  computeBackend: ComputeBackend;
  isBlackwell: boolean;
  cudaArch: string;
}

async function probeNvidiaSmi(): Promise<RawGpuInfo | null> {
  const res = await runProcess(
    'nvidia-smi',
    ['--query-gpu=name,memory.total,driver_version,compute_cap', '--format=csv,noheader,nounits'],
    4000,
  );
  if (res.code !== 0 || !res.stdout.trim()) {
    return null;
  }

  const lines = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let best: RawGpuInfo | null = null;
  for (const line of lines) {
    const parts = line.split(',').map((p) => p.trim());
    const name = parts[0] || 'NVIDIA GPU';
    const vramParsed = Number.parseFloat(parts[1] ?? '0');
    const vramMb = Number.isFinite(vramParsed) ? Math.round(vramParsed) : 0;
    const driverVersion = parts[2] || undefined;
    const computeCap = parts[3] || '';
    const capNum = Number.parseFloat(computeCap);
    const cudaArch = computeCap ? `sm_${computeCap.replace('.', '')}` : '';
    const isBlackwell =
      (Number.isFinite(capNum) && capNum >= 12.0) ||
      cudaArch.startsWith('sm_12') ||
      /RTX\s*50\d\d|Blackwell/i.test(name);

    const candidate: RawGpuInfo = {
      gpuName: name,
      vramMb,
      vendor: 'nvidia',
      driverVersion,
      computeBackend: 'cuda',
      isBlackwell,
      cudaArch,
    };

    if (!best || candidate.vramMb > best.vramMb) {
      best = candidate;
    }
  }

  return best;
}

async function probeDarwinGpu(): Promise<RawGpuInfo> {
  const brandRes = await runProcess('sysctl', ['-n', 'machdep.cpu.brand_string'], 2000);
  const cpuBrand = brandRes.stdout.trim();
  const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));

  if (/Apple\s+M\d/i.test(cpuBrand) || os.arch() === 'arm64') {
    const gpuName = cpuBrand || 'Apple Silicon Unified GPU';
    const usableVramMb = Math.round(totalMemMb * 0.7);
    return {
      gpuName,
      vramMb: usableVramMb,
      vendor: 'apple',
      computeBackend: 'mps',
      isBlackwell: false,
      cudaArch: '',
    };
  }

  return {
    gpuName: cpuBrand || 'macOS Integrated Graphics',
    vramMb: 1536,
    vendor: 'intel',
    computeBackend: 'cpu',
    isBlackwell: false,
    cudaArch: '',
  };
}

function classifyVendor(name: string): GpuVendor {
  if (/nvidia|geforce|quadro|rtx|gtx/i.test(name)) return 'nvidia';
  if (/amd|radeon|rx\s*\d/i.test(name)) return 'amd';
  if (/intel|iris|uhd|arc/i.test(name)) return 'intel';
  if (/apple/i.test(name)) return 'apple';
  return 'unknown';
}

async function probeWindowsFallbackGpu(): Promise<RawGpuInfo> {
  const res = await runProcess(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion | ConvertTo-Json -Compress',
    ],
    4500,
  );

  if (res.code === 0 && res.stdout.trim()) {
    try {
      const parsed: unknown = JSON.parse(res.stdout.trim());
      const items = Array.isArray(parsed) ? parsed : [parsed];
      let best: RawGpuInfo | null = null;

      for (const raw of items) {
        if (typeof raw !== 'object' || raw === null) continue;
        const rec = raw as Record<string, unknown>;
        const name = typeof rec.Name === 'string' ? rec.Name.trim() : '';
        if (!name || /microsoft basic|virtual|parsec|rdp/i.test(name)) continue;

        const ramBytes = typeof rec.AdapterRAM === 'number' ? rec.AdapterRAM : 0;
        const vramMb = ramBytes > 0 ? Math.round(ramBytes / (1024 * 1024)) : 0;
        const driverVersion =
          typeof rec.DriverVersion === 'string' ? rec.DriverVersion : undefined;
        const vendor = classifyVendor(name);

        const candidate: RawGpuInfo = {
          gpuName: name,
          vramMb,
          vendor,
          driverVersion,
          computeBackend: vendor === 'nvidia' ? 'cuda' : 'cpu',
          isBlackwell: /RTX\s*50\d\d|Blackwell/i.test(name),
          cudaArch: /RTX\s*50\d\d|Blackwell/i.test(name) ? 'sm_120' : '',
        };

        if (!best || candidate.vramMb > best.vramMb) {
          best = candidate;
        }
      }

      if (best) return best;
    } catch {
      // Fall through to CPU baseline
    }
  }

  return {
    gpuName: os.cpus()[0]?.model?.trim() || 'CPU Integrated Fallback',
    vramMb: 0,
    vendor: 'cpu',
    computeBackend: 'cpu',
    isBlackwell: false,
    cudaArch: '',
  };
}

async function probeLinuxFallbackGpu(): Promise<RawGpuInfo> {
  const rocmRes = await runProcess('rocm-smi', ['--showproductname'], 2500);
  if (rocmRes.code === 0 && rocmRes.stdout.trim()) {
    return {
      gpuName: 'AMD ROCm GPU',
      vramMb: 8192,
      vendor: 'amd',
      computeBackend: 'rocm',
      isBlackwell: false,
      cudaArch: '',
    };
  }

  const lspciRes = await runProcess('sh', ['-c', 'lspci | grep -iE "vga|3d|display"'], 2500);
  if (lspciRes.code === 0 && lspciRes.stdout.trim()) {
    const firstLine = lspciRes.stdout.trim().split(/\r?\n/)[0] ?? '';
    const gpuName = firstLine.split(':').slice(2).join(':').trim() || firstLine;
    const vendor = classifyVendor(gpuName);
    return {
      gpuName,
      vramMb: 0,
      vendor,
      computeBackend: vendor === 'amd' ? 'rocm' : 'cpu',
      isBlackwell: false,
      cudaArch: '',
    };
  }

  return {
    gpuName: os.cpus()[0]?.model?.trim() || 'Linux CPU Fallback',
    vramMb: 0,
    vendor: 'cpu',
    computeBackend: 'cpu',
    isBlackwell: false,
    cudaArch: '',
  };
}

async function testSingleFrameEncoder(encoder: VideoEncoderId): Promise<boolean> {
  const res = await runProcess(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=256x256:r=24',
      '-frames:v',
      '1',
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      encoder,
      '-f',
      'null',
      '-',
    ],
    4000,
  );
  return res.code === 0;
}

async function probeFfmpegEncoders(): Promise<{
  ffmpegAvailable: boolean;
  availableEncoders: VideoEncoderId[];
  preferredEncoder: VideoEncoderId;
}> {
  const listRes = await runProcess('ffmpeg', ['-hide_banner', '-encoders'], 3500);
  if (listRes.code !== 0) {
    return {
      ffmpegAvailable: false,
      availableEncoders: [],
      preferredEncoder: 'libx264',
    };
  }

  const listedText = listRes.stdout;
  const compiledCandidates = ENCODER_PRIORITY.filter((enc) => listedText.includes(enc));
  const testResults = await Promise.all(
    compiledCandidates.map(async (enc) => ({
      enc,
      ok: await testSingleFrameEncoder(enc),
    })),
  );

  const availableEncoders = testResults.filter((r) => r.ok).map((r) => r.enc);
  if (availableEncoders.length === 0 && listedText.includes('libx264')) {
    availableEncoders.push('libx264');
  }

  const preferredEncoder = availableEncoders[0] ?? 'libx264';
  return {
    ffmpegAvailable: true,
    availableEncoders,
    preferredEncoder,
  };
}

function classifyHardwareTier(gpu: RawGpuInfo): HardwareTier {
  if (gpu.computeBackend === 'cuda' || gpu.computeBackend === 'mps' || gpu.computeBackend === 'rocm') {
    if (gpu.vramMb >= 15000) return 'tier2';
    if (gpu.vramMb >= 6000) return 'tier1';
  }
  return 'tier0';
}

let cachedProfile: HardwareProfile | null = null;
let inFlightProbe: Promise<HardwareProfile> | null = null;

export function getCachedHardwareProfile(): HardwareProfile | null {
  return cachedProfile;
}

export async function probeHardware(forceRefresh = false): Promise<HardwareProfile> {
  if (cachedProfile && !forceRefresh) {
    return cachedProfile;
  }
  if (inFlightProbe && !forceRefresh) {
    return inFlightProbe;
  }

  inFlightProbe = (async (): Promise<HardwareProfile> => {
    const [nvidiaInfo, encoderInfo, uvRes] = await Promise.all([
      probeNvidiaSmi(),
      probeFfmpegEncoders(),
      runProcess('uv', ['--version'], 2500),
    ]);

    let gpu: RawGpuInfo;
    if (nvidiaInfo) {
      gpu = nvidiaInfo;
    } else if (process.platform === 'darwin') {
      gpu = await probeDarwinGpu();
    } else if (process.platform === 'win32') {
      gpu = await probeWindowsFallbackGpu();
    } else {
      gpu = await probeLinuxFallbackGpu();
    }

    const uvAvailable = uvRes.code === 0;
    const tier = classifyHardwareTier(gpu);
    const vramGbText = gpu.vramMb > 0 ? `${(gpu.vramMb / 1024).toFixed(1)} GB` : '共享显存 / Shared';
    const blackwellTagZh = gpu.isBlackwell ? ' · Blackwell sm_120 (cu128 就绪)' : '';
    const blackwellTagEn = gpu.isBlackwell ? ' · Blackwell sm_120 (cu128 Ready)' : '';

    const tierLabelZh =
      tier === 'tier2'
        ? 'Tier 2 旗舰本地算力档'
        : tier === 'tier1'
          ? 'Tier 1 进阶音轨分离档'
          : 'Tier 0 轻量化全闭环档';
    const tierLabelEn =
      tier === 'tier2'
        ? 'Tier 2 Flagship Local GPU'
        : tier === 'tier1'
          ? 'Tier 1 Demucs Stem GPU'
          : 'Tier 0 Lightweight Baseline';

    const summaryZh = `${tierLabelZh}｜${gpu.gpuName} (${vramGbText})${blackwellTagZh}｜编码器: ${
      encoderInfo.ffmpegAvailable ? encoderInfo.preferredEncoder : '未检测到 FFmpeg'
    }${uvAvailable ? '｜uv 已就绪' : ''}`;

    const summaryEn = `${tierLabelEn} | ${gpu.gpuName} (${vramGbText})${blackwellTagEn} | Encoder: ${
      encoderInfo.ffmpegAvailable ? encoderInfo.preferredEncoder : 'FFmpeg missing'
    }${uvAvailable ? ' | uv ready' : ''}`;

    const profile: HardwareProfile = {
      gpuName: gpu.gpuName,
      vramMb: gpu.vramMb,
      vendor: gpu.vendor,
      driverVersion: gpu.driverVersion,
      computeBackend: gpu.computeBackend,
      isBlackwell: gpu.isBlackwell,
      cudaArch: gpu.cudaArch,
      preferredEncoder: encoderInfo.preferredEncoder,
      availableEncoders: encoderInfo.availableEncoders,
      ffmpegAvailable: encoderInfo.ffmpegAvailable,
      uvAvailable,
      tier,
      summaryZh,
      summaryEn,
    };

    cachedProfile = profile;
    inFlightProbe = null;
    return profile;
  })();

  return inFlightProbe;
}
