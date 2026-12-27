import { AppError } from "../middleware/errorHandler";

export type DeleteMode = "soft" | "hard";

export interface AuthUserLike {
  id: string;
  email: string;
  role: string;
  rbacRole?: { permissions?: unknown } | null;
}

export function getUserPermList(user?: AuthUserLike): string[] {
  if (!user) return [];
  if (user.role === "admin") return ["*"];
  return Array.isArray(user.rbacRole?.permissions)
    ? (user.rbacRole!.permissions as string[])
    : [];
}

export function hasAnyPerm(user: AuthUserLike | undefined, keys: string[]): boolean {
  const perms = getUserPermList(user);
  if (perms.includes("*")) return true;
  return keys.some((k) => perms.includes(k));
}

export function resolveDeleteAction(params: {
  user: AuthUserLike;
  requestedMode?: unknown;
  softPermKeys: string[];
  hardPermKeys: string[];
  allowOwnerBypass?: boolean;
  isOwner?: boolean;
}): DeleteMode {
  const { user, requestedMode, softPermKeys, hardPermKeys, allowOwnerBypass, isOwner } = params;

  const canHard =
    user.role === "admin" ||
    hasAnyPerm(user, hardPermKeys);
  const canSoft =
    canHard ||
    hasAnyPerm(user, softPermKeys) ||
    Boolean(allowOwnerBypass && isOwner);

  if (!canSoft && !canHard) {
    throw new AppError("You do not have permission to delete this record.", 403);
  }

  const wanted =
    typeof requestedMode === "string" && requestedMode.toLowerCase() === "hard"
      ? "hard"
      : typeof requestedMode === "string" && requestedMode.toLowerCase() === "soft"
      ? "soft"
      : null;

  if (wanted === "hard") {
    if (!canHard) {
      throw new AppError(
        "Only Admin or roles granted Hard Delete permission for this resource can permanently delete it.",
        403
      );
    }
    return "hard";
  }

  if (wanted === "soft") {
    if (!canSoft) {
      throw new AppError("You do not have Soft Delete permission for this resource.", 403);
    }
    return "soft";
  }

  // Default when caller did not specify ?mode=soft|hard:
  // Use soft if soft permission exists (recoverable default), else hard if role only has hard delete.
  return hasAnyPerm(user, softPermKeys) || user.role === "admin" || (allowOwnerBypass && isOwner)
    ? "soft"
    : "hard";
}
