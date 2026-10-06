import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

export async function createJobTempDir(jobId: string) {
  const dir = join(tmpdir(), "workout-import", jobId);
  await mkdir(dir, { recursive: true });
  return dir;
}

export async function cleanupTempDir(dir: string) {
  await rm(dir, { recursive: true, force: true });
}

export async function createDownloadTempDir() {
  const parent = join(tmpdir(), "workout-import");
  await mkdir(parent, { recursive: true });
  return mkdtemp(join(parent, "delivery-"));
}
