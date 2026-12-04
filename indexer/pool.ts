// Pool of persistent Node.js child workers for metadata extraction + thumbnails.
// sharp deadlocks inside Bun, so all sharp/ffprobe/exifr work happens in Node child
// processes. Each job has a hard watchdog: if it doesn't answer within the timeout,
// the child is killed (SIGKILL) and the file lands on the skip list.
import { spawn, ChildProcess } from "child_process";
import * as fs from "fs";
import * as readline from "readline";

const WORKER_SCRIPT = "/home/flo/Github/photos/indexer/media-worker.mjs";
const SKIP_FILE = "/home/flo/.cache/photos/skip.txt";
const JOB_TIMEOUT_MS = 120_000;

export type WorkerResult = {
  id: string;
  ok: boolean;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  phash: string | null;
  exif: {
    takenAt?: string;
    modifyDate?: string;
    lat?: number;
    lon?: number;
    camera?: string;
    width?: number;
    height?: number;
  } | null;
  error?: string;
};

function findNode(): string {
  const candidates = [
    process.env.NODE_BINARY,
    "/home/flo/.nvm/versions/node/v26.10.0/bin/node",
    "/usr/bin/node",
    "/usr/local/bin/node",
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return "node";
}

export function loadSkipList(): Set<string> {
  try {
    return new Set(
      fs.readFileSync(SKIP_FILE, "utf8").split("\n").filter(Boolean),
    );
  } catch {
    return new Set();
  }
}

export function addToSkipList(boxPath: string) {
  fs.mkdirSync("/home/flo/.cache/photos", { recursive: true });
  fs.appendFileSync(SKIP_FILE, boxPath + "\n");
}

const NODE_BIN = findNode();

class Lane {
  child: ChildProcess | null = null;
  rl: readline.Interface | null = null;
  pending: {
    resolve: (r: WorkerResult) => void;
    timer: ReturnType<typeof setTimeout>;
    id: string;
  } | null = null;
  onTimeout: (id: string) => void;

  constructor(onTimeout: (id: string) => void) {
    this.onTimeout = onTimeout;
  }

  private ensureChild() {
    if (this.child && !this.child.killed) return;
    this.child = spawn(NODE_BIN, [WORKER_SCRIPT], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    this.rl = readline.createInterface({ input: this.child.stdout! });
    this.rl.on("line", (line) => {
      if (!this.pending) return;
      try {
        const result = JSON.parse(line) as WorkerResult;
        clearTimeout(this.pending.timer);
        const resolve = this.pending.resolve;
        this.pending = null;
        resolve(result);
      } catch {
        // malformed line — ignore
      }
    });
    this.child.on("exit", () => {
      if (this.pending) {
        clearTimeout(this.pending.timer);
        const p = this.pending;
        this.pending = null;
        p.resolve({
          id: p.id,
          ok: false,
          width: null,
          height: null,
          durationMs: null,
          phash: null,
          exif: null,
          error: "worker exited unexpectedly",
        });
      }
      this.child = null;
    });
  }

  async runJob(job: {
    id: string;
    file: string;
    kind: "photo" | "video";
    smOut: string;
    lgOut: string;
  }): Promise<WorkerResult> {
    this.ensureChild();
    return new Promise<WorkerResult>((resolve) => {
      const timer = setTimeout(() => {
        // watchdog: child is wedged — kill it hard; it respawns lazily
        const p = this.pending;
        this.pending = null;
        try {
          this.child?.kill("SIGKILL");
        } catch {
          // already dead
        }
        this.child = null;
        this.onTimeout(job.file);
        resolve({
          id: job.id,
          ok: false,
          width: null,
          height: null,
          durationMs: null,
          phash: null,
          exif: null,
          error: `timeout after ${JOB_TIMEOUT_MS / 1000}s`,
        });
        if (p) clearTimeout(p.timer);
      }, JOB_TIMEOUT_MS);
      this.pending = { resolve, timer, id: job.id };
      this.child!.stdin!.write(JSON.stringify(job) + "\n");
    });
  }

  destroy() {
    try {
      this.child?.kill("SIGKILL");
    } catch {
      // ignore
    }
    this.child = null;
  }
}

export class WorkerPool {
  lanes: Lane[];
  private nextLane = 0;
  onTimeout: (file: string) => void;

  constructor(size: number, onTimeout: (file: string) => void) {
    this.onTimeout = onTimeout;
    this.lanes = Array.from({ length: size }, () => new Lane(onTimeout));
  }

  async runJob(job: {
    id: string;
    file: string;
    kind: "photo" | "video";
    smOut: string;
    lgOut: string;
  }): Promise<WorkerResult> {
    const lane = this.lanes[this.nextLane++ % this.lanes.length];
    return lane.runJob(job);
  }

  destroy() {
    for (const lane of this.lanes) lane.destroy();
  }
}
