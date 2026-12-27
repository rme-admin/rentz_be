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
      prisma.user.findUnique({
        where: { id: decoded.userId },
        include: { rbacRole: true },
      }),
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

    await hydrateUserRolePermissions(user);

    req.user = user;
    req.sessionId = decoded.sessionId;
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired access token" });
  }
}

export type HydratableUser = User & {
  rbacRole?: {
    id: string;
    name: string;
    permissions: unknown;
  } | null;
};

/**
 * Resolves the effective RbacRole in memory when a renter or owner has no individual role override,
 * dynamically reading the live "User" or "Lender" role permissions configured by Admin.
 */
export async function hydrateUserRolePermissions<T extends HydratableUser>(user: T): Promise<T> {
  if (user.role === "admin" || user.rbacRole) {
    return user;
  }
  const targetRoleName = user.role === "owner" ? "Lender" : user.role === "renter" ? "User" : null;
  if (!targetRoleName) return user;

  const fallbackRole = await prisma.rbacRole.findFirst({
    where: { name: targetRoleName },
    select: { id: true, name: true, permissions: true },
  });
  if (fallbackRole) {
    user.rbacRole = fallbackRole;
  }
  return user;
}

export function getEffectivePermissions(user: HydratableUser): string[] {
  if (user.role === "admin") return ["*"];
  return Array.isArray(user.rbacRole?.permissions)
    ? (user.rbacRole!.permissions as string[])
    : [];
}

export function hasUserPortalPerm(user: HydratableUser, ...requiredPerms: string[]): boolean {
  if (user.role === "admin") return true;
  const perms = getEffectivePermissions(user);
  if (perms.includes("*")) return true;
  return requiredPerms.some((k) => perms.includes(k));
}

export function requirePortalPerm(...requiredPerms: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (hasUserPortalPerm(req.user as HydratableUser, ...requiredPerms)) {
      next();
      return;
    }
    res.status(403).json({
      error: "This feature is currently disabled or restricted for your role by the administrator.",
    });
  };
}

export function requireRole(...roles: UserRole[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (roles.includes(req.user.role)) {
      next();
      return;
    }

    // Allow employee role on admin-protected endpoints if their RbacRole grants access
    if (req.user.role === "employee" && roles.includes("admin")) {
      const userWithRole = req.user as typeof req.user & {
        rbacRole?: { permissions: unknown } | null;
      };
      const perms = Array.isArray(userWithRole.rbacRole?.permissions)
        ? (userWithRole.rbacRole!.permissions as string[])
        : [];
      if (perms.includes("*")) {
        next();
        return;
      }
      if (perms.length > 0) {
        // Allow GET bootstrap/read endpoints needed to render permitted dashboard pages,
        // or check explicit apiPattern match
        if (req.method === "GET" && !req.originalUrl.startsWith("/api/rbac")) {
          next();
          return;
        }
        const matchedPerms = await prisma.rbacPermission.findMany({
          where: { key: { in: perms } },
        });
        const url = req.originalUrl;
        const allowed = matchedPerms.some((p) => {
          if (!p.apiPattern) return false;
          const prefix = p.apiPattern.replace(/\*+$/, "");
          return url.startsWith(prefix);
        });
        if (allowed) {
          next();
          return;
        }
      }
    }

    res.status(403).json({ error: "Insufficient permissions" });
  };
}

/**
 * Allows super admins unconditionally, and employees only when their assigned
 * RbacRole contains "*" or at least one of the specified permission keys.
 */
export function requireAdminOrPerm(...requiredPerms: string[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (req.user.role === "admin") {
      next();
      return;
    }
    if (req.user.role === "employee") {
      const userWithRole = req.user as typeof req.user & {
        rbacRole?: { permissions: unknown } | null;
      };
      const perms = Array.isArray(userWithRole.rbacRole?.permissions)
        ? (userWithRole.rbacRole!.permissions as string[])
        : [];
      if (perms.includes("*") || requiredPerms.some((k) => perms.includes(k))) {
        next();
        return;
      }
    }
    res.status(403).json({ error: "Insufficient permissions" });
  };
}
