// onnxruntime-node ships ~550MB of binaries: CUDA/TensorRT GPU providers and
// darwin/win32/arm64 builds. Vercel functions are linux x64 CPU-only, and the
// unzipped serverless limit is 250MB — prune the rest after install.
// Idempotent and a no-op where files are already gone.
import { rmSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bin = join(root, "node_modules/onnxruntime-node/bin");
if (!existsSync(bin)) process.exit(0);

import { readdirSync, statSync } from "fs";
let removed = 0;
function rmrf(p) {
  if (!existsSync(p)) return;
  rmSync(p, { recursive: true, force: true });
  removed++;
}

for (const napi of readdirSync(bin)) {
  const napiDir = join(bin, napi);
  if (!statSync(napiDir).isDirectory()) continue;
  for (const platform of readdirSync(napiDir)) {
    const pDir = join(napiDir, platform);
    if (!statSync(pDir).isDirectory()) continue;
    for (const arch of readdirSync(pDir)) {
      const aDir = join(pDir, arch);
      if (!statSync(aDir).isDirectory()) continue;
      if (platform === "linux" && arch === "x64") {
        for (const f of readdirSync(aDir)) {
          if (/providers_(cuda|tensorrt)/.test(f)) rmrf(join(aDir, f));
        }
      } else {
        rmrf(aDir);
      }
    }
  }
}
if (removed) console.log(`prune-onnxruntime: ${removed} élément(s) supprimé(s)`);
