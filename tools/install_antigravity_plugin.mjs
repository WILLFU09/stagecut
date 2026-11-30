#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SOURCE_DIR = path.join(REPO_ROOT, 'extensions', 'stagecut-antigravity-plugin');
const DEST_DIR = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'stagecut');

async function copyTree(srcDir, dstDir) {
  await fs.mkdir(dstDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      await copyTree(srcPath, dstPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, dstPath);
    }
  }
}

async function main() {
  await copyTree(SOURCE_DIR, DEST_DIR);

  const mcpConfig = {
    mcpServers: {
      studio: {
        command: process.execPath,
        args: ['${PLUGIN_ROOT}/bin/stagecut-mcp-server.mjs'],
        env: {
          STAGECUT_REPO_ROOT: REPO_ROOT,
          STAGECUT_APP_HTML: '${PLUGIN_ROOT}/ui/app.html',
          STAGECUT_PORT: process.env.STAGECUT_PORT || '3210'
        }
      }
    }
  };

  const configPath = path.join(DEST_DIR, 'mcp_config.json');
  await fs.writeFile(configPath, `${JSON.stringify(mcpConfig, null, 2)}\n`, 'utf8');

  // Verify the server starts and answers MCP initialize cleanly
  const serverPath = path.join(DEST_DIR, 'bin', 'stagecut-mcp-server.mjs');
  await new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [serverPath], {
      env: {
        ...process.env,
        STAGECUT_REPO_ROOT: REPO_ROOT,
        STAGECUT_APP_HTML: path.join(DEST_DIR, 'ui', 'app.html')
      },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let out = '';
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error('MCP server handshake timed out'));
    }, 5000);

    proc.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      if (out.includes('"protocolVersion"')) {
        clearTimeout(timer);
        proc.kill();
        resolve();
      }
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'installer', version: '1.0' } }
      })}\n`
    );
  });

  console.log(`[StageCut Plugin] Installed successfully -> ${DEST_DIR}`);
  console.log(`[StageCut Plugin] Repo root bound -> ${REPO_ROOT}`);
  console.log(`[StageCut Plugin] Node binary -> ${process.execPath}`);
}

main().catch((err) => {
  console.error('[StageCut Plugin] Install failed:', err);
  process.exit(1);
});
