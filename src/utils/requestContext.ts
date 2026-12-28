import { AsyncLocalStorage } from "node:async_hooks";
import type { NextFunction, Request, Response } from "express";

interface RequestContextStore {
  frontendOrigin?: string;
}

const requestStorage = new AsyncLocalStorage<RequestContextStore>();
let lastKnownSiteOrigin: string | undefined;

function isLocalhost(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0";
  } catch {
    return true;
  }
}

function normalizeOrigin(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
    return undefined;
  }
  try {
    return new URL(trimmed).origin;
  } catch {
    return undefined;
  }
}

export function extractFrontendOriginFromRequest(req: Request): string | undefined {
  const origin = normalizeOrigin(req.get("origin"));
  if (origin) return origin;
  const referer = normalizeOrigin(req.get("referer"));
  if (referer) return referer;
  return undefined;
}

export function requestContextMiddleware(req: Request, _res: Response, next: NextFunction) {
  const frontendOrigin = extractFrontendOriginFromRequest(req);
  if (frontendOrigin && !isLocalhost(frontendOrigin)) {
    lastKnownSiteOrigin = frontendOrigin;
  }
  requestStorage.run({ frontendOrigin }, () => next());
}

export function getActiveRequestOrigin(): string | undefined {
  return requestStorage.getStore()?.frontendOrigin;
}

export function getLastKnownSiteOrigin(): string | undefined {
  return lastKnownSiteOrigin;
}
