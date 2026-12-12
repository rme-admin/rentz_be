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

function humanizeField(path: string): string {
  const map: Record<string, string> = {
    firstName: "First Name",
    lastName: "Last Name",
    email: "Email Address",
    phone: "Phone Number",
    password: "Password",
    panNumber: "PAN Number",
    aadhaarNumber: "Aadhaar Number",
    dob: "Date of Birth",
    deliveryAddress: "Delivery Address",
    startDate: "Start Date",
    endDate: "End Date",
    slug: "URL Slug",
    title: "Title",
    termsAccepted: "Terms & Conditions",
    idNumber: "ID Number",
    idType: "ID Type",
  };
  const last = path.split(".").pop() || path;
  if (map[last]) return map[last];
  return last
    .replace(/([A-Z])/g, " $1")
    .replace(/[_-]+/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase())
    .trim();
}

function formatZodIssue(path: string, message: string): string {
  const label = path ? humanizeField(path) : "Field";
  if (message.startsWith("Too small: expected string to have >=1 ")) {
    return `${label} is required.`;
  }
  const minMatch = message.match(/Too small: expected string to have >=(\d+)/);
  if (minMatch) {
    return `${label} must be at least ${minMatch[1]} characters.`;
  }
  const maxMatch = message.match(/Too big: expected string to have <=(\d+)/);
  if (maxMatch) {
    return `${label} must be at most ${maxMatch[1]} characters.`;
  }
  if (message === "Invalid input" || message === "Required") {
    return `Please enter a valid ${label}.`;
  }
  return message;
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
    const details = err.issues.map((issue) => {
      const path = issue.path.join(".");
      return {
        path,
        message: formatZodIssue(path, issue.message),
      };
    });
    const specificError = details[0]?.message || "Please check your input and try again.";
    res.status(400).json({
      error: specificError,
      details,
    });
    return;
  }

  if (typeof err === "object" && err !== null && "code" in err) {
    const prismaErr = err as { code?: string; meta?: { target?: string[] | string } };
    if (prismaErr.code === "P2002") {
      const targetStr = Array.isArray(prismaErr.meta?.target)
        ? prismaErr.meta!.target.join(",").toLowerCase()
        : String(prismaErr.meta?.target || "").toLowerCase();
      let friendly = "This record already exists. Please check your details and try again.";
      if (targetStr.includes("phone")) {
        friendly = "This phone number is already registered. Please try logging in instead.";
      } else if (targetStr.includes("email")) {
        friendly = "An account with this email is already registered. Please try logging in instead.";
      } else if (targetStr.includes("slug")) {
        friendly = "This URL slug is already in use. Please choose a different one.";
      }
      res.status(409).json({
        error: friendly,
        fields: prismaErr.meta?.target,
      });
      return;
    }
    if (prismaErr.code === "P2025") {
      res.status(404).json({ error: "The requested record was not found." });
      return;
    }
  }

  console.error("Unhandled error:", err);
  res.status(500).json({ error: "An unexpected server error occurred. Please try again." });
}
