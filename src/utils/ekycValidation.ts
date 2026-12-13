import { prisma } from "../config/prisma";
import { AppError } from "../middleware/errorHandler";

export interface EkycFieldConfig {
  id: string;
  label: string;
  type: "text" | "date";
  required: boolean;
  minLength?: number;
  maxLength?: number;
  charPattern?: string;
}

export interface EkycDocConfig {
  id: string;
  name: string;
  description?: string;
  isRequired: boolean;
  allowPdfOrImage: boolean;
  fields: EkycFieldConfig[];
}

export interface EkycSetupConfig {
  documents: EkycDocConfig[];
}

export function validateEkycFieldValue(
  field: EkycFieldConfig,
  rawValue: string
): string | null {
  const val = (rawValue || "").trim();
  if (field.required && !val) {
    return `${field.label} is required.`;
  }
  if (!val) return null;

  if (field.type === "date") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) {
      return `${field.label} must be a valid date.`;
    }
    return null;
  }

  if (field.minLength && val.length < field.minLength) {
    return `${field.label} must be at least ${field.minLength} characters.`;
  }
  if (field.maxLength && val.length > field.maxLength) {
    return `${field.label} must be at most ${field.maxLength} characters.`;
  }

  const pattern = (field.charPattern || "").trim();
  if (!pattern) return null;

  const lower = pattern.toLowerCase();
  if (lower === "numeric") {
    if (!/^\d+$/.test(val)) return `${field.label} must contain digits only.`;
    return null;
  }
  if (lower === "alpha") {
    if (!/^[A-Za-z\s]+$/.test(val)) return `${field.label} must contain letters only.`;
    return null;
  }
  if (lower === "alphanumeric") {
    if (!/^[A-Za-z0-9]+$/.test(val)) {
      return `${field.label} must contain letters and digits only.`;
    }
    return null;
  }

  if (val.length !== pattern.length) {
    return `${field.label} must match format ${pattern} (${pattern.length} characters).`;
  }
  for (let i = 0; i < pattern.length; i++) {
    const p = pattern[i];
    const ch = val[i];
    if (p === "A" || p === "a") {
      if (!/[A-Za-z]/.test(ch)) {
        return `${field.label}: character ${i + 1} must be a letter (${pattern}).`;
      }
    } else if (p === "9" || p === "D" || p === "d") {
      if (!/[0-9]/.test(ch)) {
        return `${field.label}: character ${i + 1} must be a digit (${pattern}).`;
      }
    } else if (p === "*") {
      if (!/[A-Za-z0-9]/.test(ch)) {
        return `${field.label}: character ${i + 1} must be alphanumeric (${pattern}).`;
      }
    } else if (ch !== p) {
      return `${field.label}: character ${i + 1} must be "${p}" (${pattern}).`;
    }
  }
  return null;
}

export interface SubmittedDocSummary {
  id?: string;
  name?: string;
  docUrl?: string;
  fields?: Record<string, string>;
}

/**
 * Validates submitted eKYC documents strictly against the Admin-configured setup
 * stored in `platform_config` (`ekyc_setup_customer` or `ekyc_setup_lender`).
 */
export async function validateAgainstEkycSetup(
  setupKey: "ekyc_setup_customer" | "ekyc_setup_lender",
  submittedDocs: SubmittedDocSummary[]
): Promise<void> {
  const row = await prisma.platformConfig.findUnique({ where: { key: setupKey } });
  const setup = row?.value as Partial<EkycSetupConfig> | undefined;
  const configuredDocs = Array.isArray(setup?.documents) ? setup.documents : [];
  if (configuredDocs.length === 0) return;

  for (const docCfg of configuredDocs) {
    const match = submittedDocs.find(
      (s) =>
        (s.id && s.id === docCfg.id) ||
        (s.name && s.name.trim().toLowerCase() === docCfg.name.trim().toLowerCase())
    );
    const fieldsMap = match?.fields || {};
    const docUrl = (match?.docUrl || "").trim();
    const hasAnyValue =
      Boolean(docUrl) || Object.values(fieldsMap).some((v) => Boolean(String(v || "").trim()));

    if (docCfg.isRequired && docCfg.allowPdfOrImage && !docUrl) {
      throw new AppError(`Please upload ${docCfg.name} (PDF or Image).`, 400);
    }

    for (const fld of docCfg.fields || []) {
      const rawVal = String(fieldsMap[fld.label] ?? fieldsMap[fld.id] ?? "");
      const effectiveField: EkycFieldConfig = docCfg.isRequired
        ? fld
        : { ...fld, required: Boolean(fld.required && hasAnyValue) };
      const err = validateEkycFieldValue(effectiveField, rawVal);
      if (err) {
        throw new AppError(`${docCfg.name}: ${err}`, 400);
      }
    }
  }
}
