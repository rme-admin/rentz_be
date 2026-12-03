import type { NextFunction, Request, Response } from "express";
import { createReadStream, createWriteStream, existsSync } from "fs";
import { mkdir, rename, unlink } from "fs/promises";
import { dirname, relative, resolve, sep } from "path";
import { pipeline } from "stream/promises";
// Default import: `import * as` drops `initialize` under esModuleInterop (it isn't an own property)
import catalyst from "zcatalyst-sdk-node";

/**
 * Durable copies of uploaded files in Catalyst Stratus.
 *
 * Uploads are still written to public/ on local disk, which acts as a cache. With
 * STORAGE_DRIVER=stratus (AppSail only) each file is also stored in the bucket, and
 * a file missing from disk (after a redeploy or restart) is fetched back on request.
 * Without the setting (local development) nothing here touches the network.
 *
 * The SDK authenticates with the admin credentials Catalyst injects into every
 * request reaching AppSail, so no keys are configured.
 */
const enabled = process.env.STORAGE_DRIVER === "stratus";
const bucketName = process.env.STRATUS_BUCKET ?? "";
const ROOT = resolve(process.cwd(), "public");

function bucket(req: Request) {
  return catalyst
    .initialize(req as unknown as Record<string, unknown>, { scope: "admin" })
    .stratus()
    .bucket(bucketName);
}

// Bucket key = path relative to the app folder, e.g. "public/products/123-photo.jpg"
function keyFor(filePath: string): string {
  const absolute = resolve(filePath);
  if (!absolute.startsWith(ROOT + sep)) {
    throw new Error(`Refusing to store a file outside public/: ${filePath}`);
  }
  return relative(process.cwd(), absolute).split(sep).join("/");
}

export async function saveFile(filePath: string, req: Request): Promise<void> {
  if (!enabled) return;
  await bucket(req).putObject(keyFor(filePath), createReadStream(filePath), { overwrite: true });
}

async function ensureLocalFile(filePath: string, req: Request): Promise<void> {
  if (existsSync(filePath)) return;
  const key = keyFor(filePath);
  const store = bucket(req);
  if (!(await store.headObject(key, { throwErr: false }))) return;

  await mkdir(dirname(filePath), { recursive: true });
  const partial = `${filePath}.${process.pid}.part`;
  try {
    await pipeline(await store.getObject(key), createWriteStream(partial));
    await rename(partial, filePath);
  } catch (error) {
    await unlink(partial).catch(() => undefined);
    throw error;
  }
}

/**
 * Before the static file handlers: restores a file missing from disk.
 * /uploads/x maps to public/uploads/x and /public/x to public/x.
 */
export function restorePublicFiles(req: Request, _res: Response, next: NextFunction) {
  if (!enabled || (req.method !== "GET" && req.method !== "HEAD")) return next();
  const match = /^\/(uploads|public)\/(.+)$/.exec(req.path);
  if (!match) return next();

  let filePath: string;
  try {
    filePath = resolve(ROOT, match[1] === "uploads" ? "uploads" : "", decodeURIComponent(match[2]));
    keyFor(filePath); // rejects ../ escapes
  } catch {
    return next();
  }
  ensureLocalFile(filePath, req).then(
    () => next(),
    (error) => {
      console.warn(`Could not restore ${req.path} from Stratus: ${(error as Error).message}`);
      next();
    }
  );
}
