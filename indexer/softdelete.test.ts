// unit-style checks for computeDeletions — run with: bun indexer/softdelete.test.ts
import { computeDeletions } from "./softdelete";

let failures = 0;
function expect(name: string, cond: boolean) {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}`);
  if (!cond) failures++;
}

const rows = [
  { id: "1", path: "phone/a.jpg" },
  { id: "2", path: "phone/b.jpg" },
  { id: "3", path: "whatsapp/pictures/c.jpg" },
  { id: "4", path: "whatsapp/videos/d.mp4" },
  { id: "5", path: "takeout/album/e.jpg" },
];

// case 1: file gone under fully-walked root → deleted
{
  const plan = computeDeletions(
    rows,
    [{ prefix: "phone", limited: false }],
    new Set(["phone/a.jpg"]),
  );
  expect("gone file is deleted", plan.toDelete.length === 1 && plan.toDelete[0] === "2");
  expect("no warning", plan.warnings.length === 0);
}

// case 2: limited root → nothing deleted
{
  const plan = computeDeletions(rows, [{ prefix: "phone", limited: true }], new Set());
  expect("limited root skips deletion", plan.toDelete.length === 0);
}

// case 3: root not walked → nothing deleted even if missing
{
  const plan = computeDeletions(rows, [{ prefix: "whatsapp/pictures", limited: false }], new Set(["whatsapp/pictures/c.jpg"]));
  expect("unwalked root rows untouched", plan.toDelete.length === 0);
}

// case 4: safety valve — mass disappearance skipped with warning
{
  const many = Array.from({ length: 100 }, (_, i) => ({ id: `m${i}`, path: `phone/f${i}.jpg` }));
  const plan = computeDeletions(many, [{ prefix: "phone", limited: false }], new Set());
  expect("mass loss blocked", plan.toDelete.length === 0);
  expect("warning emitted", plan.warnings.length === 1 && plan.warnings[0].includes("WARNING"));
}

// case 5: small loss under the valve passes
{
  const many = Array.from({ length: 100 }, (_, i) => ({ id: `m${i}`, path: `phone/f${i}.jpg` }));
  const found = new Set(many.slice(5).map((r) => r.path)); // 5 missing = 5%
  const plan = computeDeletions(many, [{ prefix: "phone", limited: false }], found);
  expect("small loss allowed", plan.toDelete.length === 5);
}

// case 6: two whatsapp roots are independent prefixes
{
  const plan = computeDeletions(
    rows,
    [
      { prefix: "whatsapp/pictures", limited: false },
      { prefix: "whatsapp/videos", limited: false },
    ],
    new Set(["whatsapp/pictures/c.jpg", "whatsapp/videos/d.mp4"]),
  );
  expect("present files in both roots kept", plan.toDelete.length === 0);
}

process.exit(failures === 0 ? 0 : 1);
