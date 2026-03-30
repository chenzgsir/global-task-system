import fs from "node:fs/promises";
import path from "node:path";

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

/** 临时文件同目录 rename，保证同卷原子替换 */
export async function atomicWriteFile(
  finalPath: string,
  data: string | Buffer
): Promise<void> {
  const dir = path.dirname(finalPath);
  const base = path.basename(finalPath);
  const tmp = path.join(dir, `.${base}.${process.pid}.${Date.now()}.tmp`);
  await ensureDir(dir);
  await fs.writeFile(tmp, data, { encoding: typeof data === "string" ? "utf8" : undefined });
  await fs.rename(tmp, finalPath);
}
