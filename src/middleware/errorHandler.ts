import { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";

export class AppError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
    this.name = "AppError";
  }
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
) {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }

  if (err instanceof ZodError) {
    const details = err.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    }));
    const first = details[0];
    const specificError = first
      ? first.path && (first.message.startsWith("Too ") || first.message === "Invalid input")
        ? `${first.path}: ${first.message}`
        : first.message
      : "Validation failed";
    res.status(400).json({
      error: specificError,
      details,
    });
    return;
  }

  if (typeof err === "object" && err !== null && "code" in err) {
    const prismaErr = err as { code?: string; meta?: { target?: string[] } };
    if (prismaErr.code === "P2002") {
      const targetFields = Array.isArray(prismaErr.meta?.target)
        ? prismaErr.meta!.target.join(", ")
        : "";
      res.status(409).json({
        error: targetFields ? `Duplicate value for ${targetFields}` : "Resource already exists",
        fields: prismaErr.meta?.target,
      });
      return;
    }
    if (prismaErr.code === "P2025") {
      res.status(404).json({ error: "Resource not found" });
      return;
    }
  }

  console.error("Unhandled error:", err);
  res.status(500).json({ error: "Internal server error" });
}
