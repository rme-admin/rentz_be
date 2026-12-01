import { Request, Response, NextFunction } from "express";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { prisma } from "../config/prisma";
import type { User, UserRole } from "../../generated/prisma/client";

export interface AccessJwtPayload {
  userId: string;
  email: string;
  role: UserRole;
  sessionId: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: User;
      sessionId?: string;
    }
  }
}

export function signAccessToken(
  user: Pick<User, "id" | "email" | "role">,
  sessionId: string
): string {
  return jwt.sign(
    { userId: user.id, email: user.email, role: user.role, sessionId },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.ACCESS_TOKEN_EXPIRES_IN as jwt.SignOptions["expiresIn"] }
  );
}

export function generateRefreshToken(): string {
  return crypto.randomBytes(48).toString("hex");
}

export function hashRefreshToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function parseDeviceName(userAgent?: string): string {
  if (!userAgent) return "Unknown Device";
  const ua = userAgent.toLowerCase();
  const browser = ua.includes("edg/")
    ? "Edge"
    : ua.includes("chrome")
    ? "Chrome"
    : ua.includes("firefox")
    ? "Firefox"
    : ua.includes("safari")
    ? "Safari"
    : ua.includes("curl")
    ? "cURL"
    : "Browser";

  const os = ua.includes("iphone")
    ? "iPhone"
    : ua.includes("ipad")
    ? "iPad"
    : ua.includes("android")
    ? "Android"
    : ua.includes("mac os") || ua.includes("macintosh")
    ? "macOS"
    : ua.includes("windows")
    ? "Windows"
    : ua.includes("linux")
    ? "Linux"
    : "Unknown OS";

  return `${browser} on ${os}`;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const token = authHeader.slice(7).trim();
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessJwtPayload;

    const [user, session] = await Promise.all([
      prisma.user.findUnique({ where: { id: decoded.userId } }),
      decoded.sessionId
        ? prisma.session.findUnique({ where: { id: decoded.sessionId } })
        : Promise.resolve(null),
    ]);

    if (!user || !user.isActive) {
      res.status(401).json({ error: "Account not found or deactivated" });
      return;
    }

    if (decoded.sessionId && (!session || session.revokedAt !== null || session.expiresAt < new Date())) {
      res.status(401).json({ error: "Session expired or revoked" });
      return;
    }

    req.user = user;
    req.sessionId = decoded.sessionId;
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired access token" });
  }
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    next();
  };
}
