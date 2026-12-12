/**
 * Loopback request guard for StageCut's single-port server (127.0.0.1:3210).
 *
 * Threats covered:
 * - Cross-site requests from arbitrary web pages: any request whose `Origin` is not a
 *   loopback page or the browser extension is rejected with 403 *before* the route runs
 *   (a CORS policy alone only hides the response; simple requests would still execute).
 * - DNS rebinding: the `Host` header must name a loopback host, so a hostile domain that
 *   re-resolves to 127.0.0.1 cannot become "same-origin" with the studio.
 * - Agent hijack: `/api/antigravity/*` (prompt → Antigravity agent execution) accepts only
 *   no-Origin callers (local Node/MCP/CLI) or loopback pages — never extensions or web pages.
 */
import type { IncomingHttpHeaders } from 'node:http';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export type OriginClass = 'none' | 'loopback' | 'extension' | 'foreign';

export const LOOPBACK_HOSTNAMES: readonly string[] = ['127.0.0.1', 'localhost', '::1', '[::1]'];

const EXTENSION_ORIGIN_RE = /^chrome-extension:\/\/[a-p]{32}$/;
const AGENT_ROUTE_PREFIX = '/api/antigravity';

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  if (LOOPBACK_HOSTNAMES.includes(host)) return true;
  // RFC 6761: `*.localhost` always resolves to loopback in browsers (used by the Cindy embed:
  // `stagecut.localhost`) and cannot be re-pointed by public DNS.
  return host.endsWith('.localhost');
}

/** Hostname part of a `Host` header (`[::1]:3210` → `[::1]`, `localhost:3210` → `localhost`). */
export function hostnameFromHostHeader(hostHeader: string | undefined): string | null {
  const raw = (hostHeader ?? '').trim().toLowerCase();
  if (!raw) return null;
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    if (end < 0) return null;
    const rest = raw.slice(end + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
    return raw.slice(0, end + 1);
  }
  const match = raw.match(/^([a-z0-9.-]+)(?::(\d{1,5}))?$/);
  return match?.[1] ?? null;
}

export function readTrustedExtraHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.STAGECUT_TRUSTED_HOSTS ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export function isAllowedHostHeader(
  hostHeader: string | undefined,
  extraTrustedHosts: readonly string[] = [],
): boolean {
  const hostname = hostnameFromHostHeader(hostHeader);
  if (!hostname) return false;
  return isLoopbackHostname(hostname) || extraTrustedHosts.includes(hostname);
}

export function classifyOrigin(origin: string | undefined): OriginClass {
  if (origin === undefined) return 'none';
  const value = origin.trim();
  if (EXTENSION_ORIGIN_RE.test(value)) return 'extension';
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return 'foreign'; // includes the opaque `null` origin of sandboxed frames / file://
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'foreign';
  if (parsed.username || parsed.password || (parsed.pathname && parsed.pathname !== '/')) {
    return 'foreign';
  }
  return isLoopbackHostname(parsed.hostname) ? 'loopback' : 'foreign';
}

export function isLoopbackRemoteAddress(remoteAddress: string | undefined): boolean {
  const addr = (remoteAddress ?? '').trim().toLowerCase();
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function isAgentRoute(pathname: string): boolean {
  return pathname === AGENT_ROUTE_PREFIX || pathname.startsWith(`${AGENT_ROUTE_PREFIX}/`);
}

export type LoopbackAccessDecision =
  | { kind: 'allow'; originClass: OriginClass }
  | { kind: 'public_health' }
  | { kind: 'deny'; reason: 'bad_host' | 'foreign_origin' | 'agent_route_origin' };

export interface LoopbackAccessInput {
  method: string;
  pathname: string;
  host: string | undefined;
  origin: string | undefined;
  extraTrustedHosts?: readonly string[];
}

export function decideLoopbackAccess(input: LoopbackAccessInput): LoopbackAccessDecision {
  if (!isAllowedHostHeader(input.host, input.extraTrustedHosts)) {
    return { kind: 'deny', reason: 'bad_host' };
  }
  const originClass = classifyOrigin(input.origin);
  if (isAgentRoute(input.pathname)) {
    return originClass === 'none' || originClass === 'loopback'
      ? { kind: 'allow', originClass }
      : { kind: 'deny', reason: 'agent_route_origin' };
  }
  if (originClass === 'foreign') {
    // The Antigravity/Cindy MCP shells poll liveness from their own (non-loopback) origin.
    const method = input.method.toUpperCase();
    if ((method === 'GET' || method === 'HEAD') && input.pathname === '/api/health') {
      return { kind: 'public_health' };
    }
    return { kind: 'deny', reason: 'foreign_origin' };
  }
  return { kind: 'allow', originClass };
}

const DENY_MESSAGES: Record<Extract<LoopbackAccessDecision, { kind: 'deny' }>['reason'], string> = {
  bad_host: 'StageCut 只接受本机地址访问（127.0.0.1 / localhost）。',
  foreign_origin: '已拦截来自外部网页的请求：请在本机 StageCut 窗口内操作。',
  agent_route_origin: 'Antigravity 指令接口只接受本机 StageCut 页面或本地进程调用。',
};

/**
 * Express middleware: mount before `cors()` and every route. Loopback and extension origins
 * get their own origin echoed back; foreign origins never reach a route.
 */
export function createLoopbackGuard(
  options: { extraTrustedHosts?: readonly string[] } = {},
): RequestHandler {
  const extraTrustedHosts = options.extraTrustedHosts ?? readTrustedExtraHosts();
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;
    const decision = decideLoopbackAccess({
      method: req.method,
      pathname: req.path,
      host: req.headers.host,
      origin,
      extraTrustedHosts,
    });

    if (decision.kind === 'deny') {
      res.status(403).json({ ok: false, error: DENY_MESSAGES[decision.reason], code: decision.reason });
      return;
    }
    if (decision.kind === 'public_health') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, status: 'ok', name: 'stagecut' });
      return;
    }

    if (origin !== undefined && decision.originClass !== 'none') {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS');
        const requested = req.headers['access-control-request-headers'];
        res.setHeader(
          'Access-Control-Allow-Headers',
          typeof requested === 'string' && requested ? requested : 'Content-Type, X-StageCut-Root',
        );
        res.setHeader('Access-Control-Max-Age', '600');
        res.status(204).end();
        return;
      }
    }
    next();
  };
}

/** Same Host/Origin policy for the `/ws` WebSocket upgrade (WebSockets bypass CORS entirely). */
export function isAllowedUpgradeRequest(
  headers: IncomingHttpHeaders,
  extraTrustedHosts: readonly string[] = readTrustedExtraHosts(),
): boolean {
  if (!isAllowedHostHeader(headers.host, extraTrustedHosts)) return false;
  const origin = typeof headers.origin === 'string' ? headers.origin : undefined;
  return classifyOrigin(origin) !== 'foreign';
}
