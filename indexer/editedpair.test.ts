// tiny test for the takeout edited-pair base-name regex used by dedupe()
function baseName(p: string): string {
  return p.replace(/-(edited|modifié|modifie)(\(\d+\))?(\.[^.]+)$/i, "$3");
}
const cases: [string, string][] = [
  ["X-edited.jpg", "X.jpg"],
  ["X-edited(1).jpg", "X.jpg"],
  ["X-modifié.JPG", "X.JPG"],
  ["X-modifie.png", "X.png"],
  ["X.jpg", "X.jpg"], // untouched — no edited suffix
  ["Y-edited-final.jpg", "Y-edited-final.jpg"], // suffix not at end
];
let fail = 0;
for (const [input, expected] of cases) {
  const got = baseName(input);
  if (got !== expected) {
    console.error(`FAIL baseName(${input}) = ${got}, want ${expected}`);
    fail++;
  }
}
if (fail === 0) console.log(`${cases.length}/${cases.length} edited-pair regex tests PASS`);
process.exit(fail ? 1 : 0);
