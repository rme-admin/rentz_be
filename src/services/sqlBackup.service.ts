import fs from "node:fs";
import path from "node:path";
import { prisma } from "../config/prisma";

export const SQL_BACKUP_DIR = path.resolve(process.cwd(), "backups", "sql");

function escapeIdent(ident: string): string {
  return `\`${ident.replace(/`/g, "``")}\``;
}

function escapeSqlString(val: string): string {
  return (
    "'" +
    val
      .replace(/\\/g, "\\\\")
      .replace(/\0/g, "\\0")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r")
      .replace(/\x1a/g, "\\Z")
      .replace(/'/g, "\\'") +
    "'"
  );
}

function formatSqlDate(date: Date): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `'${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(
    date.getUTCHours()
  )}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}'`;
}

function serializeSqlValue(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "boolean") return val ? "1" : "0";
  if (typeof val === "number") return Number.isFinite(val) ? String(val) : "NULL";
  if (typeof val === "bigint") return val.toString();
  if (val instanceof Date) return formatSqlDate(val);
  if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
    return `0x${Buffer.from(val).toString("hex")}`;
  }
  if (typeof val === "object") {
    return escapeSqlString(JSON.stringify(val));
  }
  return escapeSqlString(String(val));
}

export async function listDatabaseTables(): Promise<string[]> {
  const raw = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>("SHOW TABLES");
  return raw
    .map((row) => String(Object.values(row)[0] || ""))
    .filter((name) => Boolean(name) && name !== "database_backup_logs");
}

export interface GeneratedSqlBackup {
  filename: string;
  filePath: string;
  sizeBytes: number;
  sqlContent: string;
  tablesIncluded: string[];
  rowCounts: Record<string, number>;
}

export async function generateSqlBackup(options?: {
  prefix?: string;
  tables?: string[];
}): Promise<GeneratedSqlBackup> {
  const allTables = await listDatabaseTables();
  const targetTables =
    options?.tables && options.tables.length > 0
      ? allTables.filter((t) => options.tables!.includes(t))
      : allTables;

  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .replace("Z", "");
  const prefix = options?.prefix || "rentz_backup";
  const filename = `${prefix}_${stamp}.sql`;

  const lines: string[] = [
    "-- RentZ MySQL Database Backup",
    `-- Generated at: ${new Date().toISOString()}`,
    `-- Tables (${targetTables.length}): ${targetTables.join(", ")}`,
    "",
    "SET NAMES utf8mb4;",
    "SET FOREIGN_KEY_CHECKS = 0;",
    "SET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';",
    "",
  ];

  const rowCounts: Record<string, number> = {};

  for (const tableName of targetTables) {
    const quoted = escapeIdent(tableName);
    const createRows = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SHOW CREATE TABLE ${quoted}`
    );
    const createSql = createRows[0] ? String(Object.values(createRows[0])[1] || "") : "";

    lines.push(`-- ------------------------------------------------------`);
    lines.push(`-- Table structure & data for ${quoted}`);
    lines.push(`-- ------------------------------------------------------`);
    if (createSql) {
      lines.push(`DROP TABLE IF EXISTS ${quoted};`);
      lines.push(`${createSql};`);
    }

    const dataRows = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT * FROM ${quoted}`
    );
    rowCounts[tableName] = dataRows.length;

    if (dataRows.length > 0) {
      const cols = Object.keys(dataRows[0]);
      const colSql = cols.map(escapeIdent).join(", ");
      const chunkSize = 100;
      for (let i = 0; i < dataRows.length; i += chunkSize) {
        const chunk = dataRows.slice(i, i + chunkSize);
        const valueTuples = chunk.map((row) => {
          const vals = cols.map((c) => serializeSqlValue(row[c]));
          return `(${vals.join(", ")})`;
        });
        lines.push(`INSERT INTO ${quoted} (${colSql}) VALUES\n  ${valueTuples.join(",\n  ")};`);
      }
    }
    lines.push("");
  }

  lines.push("SET FOREIGN_KEY_CHECKS = 1;");
  lines.push("");

  const sqlContent = lines.join("\n");
  const sizeBytes = Buffer.byteLength(sqlContent, "utf8");

  fs.mkdirSync(SQL_BACKUP_DIR, { recursive: true });
  const filePath = path.join(SQL_BACKUP_DIR, filename);
  fs.writeFileSync(filePath, sqlContent, "utf8");

  return {
    filename,
    filePath,
    sizeBytes,
    sqlContent,
    tablesIncluded: targetTables,
    rowCounts,
  };
}

export async function resetAutoIncrementCounters(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  tableNames: string[]
): Promise<string[]> {
  if (tableNames.length === 0) return [];
  const resetTables: string[] = [];

  for (const table of tableNames) {
    const quotedTable = escapeIdent(table);
    try {
      const cols = await tx.$queryRawUnsafe<Array<{ COLUMN_NAME: string; EXTRA: string }>>(
        `SELECT COLUMN_NAME, EXTRA FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table.replace(/'/g, "''")}' AND EXTRA LIKE '%auto_increment%'`
      );
      if (cols.length > 0) {
        await tx.$executeRawUnsafe(`ALTER TABLE ${quotedTable} AUTO_INCREMENT = 1`);
        resetTables.push(table);
      }
    } catch {
      // Ignore tables without auto_increment or read-only views
    }
  }
  return resetTables;
}
