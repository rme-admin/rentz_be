import { prisma } from "../config/prisma";

export interface CashfreeDbConfig {
  clientId: string;
  clientSecret: string;
  environment: "sandbox" | "production";
  ekycMode: "manual" | "automatic";
  lenderEkycMode: "manual" | "automatic";
  highValueThreshold: number; // Default ₹5000
  ekycExpiryDays: number; // Default 365
  extensionDeadlineHours: number; // Default 36
}

export const DEFAULT_CASHFREE_CONFIG: CashfreeDbConfig = {
  clientId: "",
  clientSecret: "",
  environment: "sandbox",
  ekycMode: "manual",
  lenderEkycMode: "manual",
  highValueThreshold: 5000,
  ekycExpiryDays: 365,
  extensionDeadlineHours: 36,
};

export async function getCashfreeConfigFromDb(): Promise<CashfreeDbConfig> {
  const row = await prisma.platformConfig.findUnique({
    where: { key: "cashfree_config" },
  });
  if (!row) return DEFAULT_CASHFREE_CONFIG;
  const val = row.value as Partial<CashfreeDbConfig>;
  return {
    clientId: val.clientId || "",
    clientSecret: val.clientSecret || "",
    environment: val.environment === "production" ? "production" : "sandbox",
    ekycMode: val.ekycMode === "automatic" ? "automatic" : "manual",
    lenderEkycMode: val.lenderEkycMode === "automatic" ? "automatic" : "manual",
    highValueThreshold:
      typeof val.highValueThreshold === "number" && val.highValueThreshold > 0
        ? val.highValueThreshold
        : 5000,
    ekycExpiryDays:
      typeof val.ekycExpiryDays === "number" && val.ekycExpiryDays > 0
        ? val.ekycExpiryDays
        : 365,
    extensionDeadlineHours:
      typeof val.extensionDeadlineHours === "number" && val.extensionDeadlineHours > 0
        ? val.extensionDeadlineHours
        : 36,
  };
}

function getBaseUrl(env: "sandbox" | "production"): string {
  return env === "production"
    ? "https://api.cashfree.com/verification"
    : "https://sandbox.cashfree.com/verification";
}

async function requireCashfreeConfig(): Promise<CashfreeDbConfig> {
  const cfg = await getCashfreeConfigFromDb();
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error(
      "Cashfree Verification API credentials are not configured. Please add Client ID & Client Secret in Admin Panel → Cashfree eKYC & Age Rules."
    );
  }
  return cfg;
}

export function calculateAgeFromDob(dobStr: string): number {
  const trimmed = dobStr.trim();
  // Support Cashfree DD-MM-YYYY / DD/MM/YYYY as well as YYYY-MM-DD
  let dob: Date;
  const ddmmyyyy = trimmed.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (ddmmyyyy) {
    dob = new Date(Number(ddmmyyyy[3]), Number(ddmmyyyy[2]) - 1, Number(ddmmyyyy[1]));
  } else {
    dob = new Date(trimmed);
  }
  if (Number.isNaN(dob.getTime())) return 0;
  const today = new Date();
  let age = today.getFullYear() - dob.getFullYear();
  const m = today.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) {
    age--;
  }
  return Math.max(0, age);
}

export async function initCashfreeDigiLocker(params: {
  verificationId: string;
  redirectUrl: string;
}) {
  const cfg = await requireCashfreeConfig();
  const res = await fetch(`${getBaseUrl(cfg.environment)}/digilocker`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-client-id": cfg.clientId,
      "x-client-secret": cfg.clientSecret,
    },
    body: JSON.stringify({
      verification_id: params.verificationId,
      document_requested: ["AADHAAR"],
      redirect_url: params.redirectUrl,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Cashfree DigiLocker init failed: ${errText}`);
  }

  const data = (await res.json()) as {
    verification_id?: string;
    reference_id?: number;
    url?: string;
    status?: string;
  };
  if (!data.url) {
    throw new Error("Cashfree DigiLocker did not return a consent URL.");
  }
  return {
    mode: "cashfree" as const,
    verificationId: data.verification_id || params.verificationId,
    url: data.url,
    status: data.status || "PENDING",
  };
}

export async function fetchCashfreeDigiLockerAadhaar(verificationId: string) {
  const cfg = await requireCashfreeConfig();
  const baseUrl = getBaseUrl(cfg.environment);
  const headers = {
    "x-client-id": cfg.clientId,
    "x-client-secret": cfg.clientSecret,
  };

  const statusRes = await fetch(
    `${baseUrl}/digilocker?verification_id=${encodeURIComponent(verificationId)}`,
    { method: "GET", headers }
  );
  if (!statusRes.ok) {
    const errText = await statusRes.text();
    throw new Error(`Cashfree DigiLocker status check failed: ${errText}`);
  }
  const statusData = (await statusRes.json()) as {
    status?: string;
    message?: string;
  };
  if (statusData.status !== "AUTHENTICATED") {
    throw new Error(
      statusData.message ||
        `DigiLocker verification status is ${statusData.status || "PENDING"}. Please complete DigiLocker consent.`
    );
  }

  const docRes = await fetch(
    `${baseUrl}/digilocker/document/AADHAAR?verification_id=${encodeURIComponent(verificationId)}`,
    { method: "GET", headers }
  );
  if (!docRes.ok) {
    const errText = await docRes.text();
    throw new Error(`Cashfree DigiLocker Aadhaar fetch failed: ${errText}`);
  }

  const doc = (await docRes.json()) as {
    name?: string;
    dob?: string;
    uid?: string;
    gender?: string;
    photo_link?: string;
    split_address?: Record<string, string | undefined>;
  };

  const verifiedName = (doc.name || "").trim();
  const dob = (doc.dob || "").trim();
  const age = calculateAgeFromDob(dob);
  const uidDigits = (doc.uid || "").replace(/\D/g, "");
  const aadhaarLast4 = uidDigits.slice(-4) || (doc.uid || "").slice(-4);
  const rawPhoto = doc.photo_link || "";
  const photoUrl =
    rawPhoto && !rawPhoto.startsWith("http") && !rawPhoto.startsWith("data:")
      ? `data:image/jpeg;base64,${rawPhoto}`
      : rawPhoto;

  const addrParts = doc.split_address
    ? [
        doc.split_address.house,
        doc.split_address.street,
        doc.split_address.landmark,
        doc.split_address.vtc,
        doc.split_address.dist,
        doc.split_address.state,
        doc.split_address.pincode,
      ].filter(Boolean)
    : [];

  return {
    verifiedName,
    dob,
    age,
    aadhaarLast4,
    photoUrl,
    gender: doc.gender || "",
    address: addrParts.join(", "),
  };
}

export async function verifyCashfreePan(params: { panNumber: string; name: string }) {
  const cfg = await requireCashfreeConfig();
  const res = await fetch(`${getBaseUrl(cfg.environment)}/pan`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-client-id": cfg.clientId,
      "x-client-secret": cfg.clientSecret,
    },
    body: JSON.stringify({
      pan: params.panNumber.toUpperCase().trim(),
      name: params.name.trim(),
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Cashfree PAN verification failed: ${errText}`);
  }

  const data = (await res.json()) as {
    valid?: boolean;
    registered_name?: string;
    pan?: string;
  };
  if (!data.valid) {
    throw new Error("PAN card could not be verified with Cashfree.");
  }
  return {
    verified: true,
    registeredName: data.registered_name || params.name,
    panNumber: (data.pan || params.panNumber).toUpperCase(),
  };
}

export async function verifyCashfreeBank(params: {
  accountNumber: string;
  ifsc: string;
  name: string;
}) {
  const cfg = await requireCashfreeConfig();
  const res = await fetch(`${getBaseUrl(cfg.environment)}/bank-account/sync`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-client-id": cfg.clientId,
      "x-client-secret": cfg.clientSecret,
    },
    body: JSON.stringify({
      bank_account: params.accountNumber.trim(),
      ifsc: params.ifsc.toUpperCase().trim(),
      name: params.name.trim(),
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Cashfree Bank verification failed: ${errText}`);
  }

  const data = (await res.json()) as {
    account_status?: string;
    name_at_bank?: string;
  };
  if (data.account_status && data.account_status !== "VALID") {
    throw new Error("Bank account could not be verified with Cashfree.");
  }
  return {
    verified: true,
    nameAtBank: data.name_at_bank || params.name,
    accountLast4: params.accountNumber.slice(-4),
    ifsc: params.ifsc.toUpperCase(),
  };
}
