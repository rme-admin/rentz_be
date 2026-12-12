import { Router } from "express";
import fs from "fs/promises";
import path from "path";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { saveFile } from "../services/objectStore";

const router = Router();

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "application/pdf",
  "video/mp4",
  "video/webm",
  "video/quicktime",
]);

const uploadSchema = z.object({
  fileName: z.string().min(1),
  mimeType: z.string().min(1),
  dataUrl: z.string().min(10),
  folder: z.enum(["products", "uploads"]).optional().default("uploads"),
});

router.post("/", requireAuth, async (req, res) => {
  const { fileName, mimeType, dataUrl, folder } = uploadSchema.parse(req.body);

  if (!ALLOWED_MIME_TYPES.has(mimeType.toLowerCase())) {
    throw new AppError(
      "Only JPG, PNG, WEBP images, MP4/WEBM/MOV videos, and PDF files are allowed.",
      400
    );
  }

  const base64Match = dataUrl.match(/^data:[^;]+;base64,(.+)$/);
  const base64Data = base64Match ? base64Match[1] : dataUrl;
  const buffer = Buffer.from(base64Data, "base64");

  if (buffer.length === 0 || buffer.length > 50 * 1024 * 1024) {
    throw new AppError("File size must be between 1 byte and 50 MB.", 400);
  }

  const targetDir = path.resolve(process.cwd(), "public", folder);
  await fs.mkdir(targetDir, { recursive: true });

  const ext =
    mimeType.toLowerCase() === "application/pdf"
      ? ".pdf"
      : path.extname(fileName) || ".jpg";
  const safeBase = path
    .basename(fileName, path.extname(fileName))
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 40);
  const storedName = `${Date.now()}-${safeBase || "doc"}${ext}`;
  const filePath = path.join(targetDir, storedName);

  await fs.writeFile(filePath, buffer);
  await saveFile(filePath, req);

  const relativePath = `/public/${folder}/${storedName}`;
  res.status(201).json({
    path: relativePath,
    url: relativePath,
    fileName: storedName,
    mimeType,
  });
});

export default router;
