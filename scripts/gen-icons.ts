// Generates PWA icons from a camera/photo glyph rendered with sharp.
import sharp from "sharp";
import * as fs from "fs";

const svg = (size: number, pad: number) => `
<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${size}" height="${size}" rx="${size * 0.18}" fill="#4f8ef7"/>
  <g transform="translate(${pad} ${pad}) scale(${(size - 2 * pad) / 24})" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M15 8h.01" />
    <path d="M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12z" />
    <path d="M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5" />
    <path d="M14 14l1 -1c.928 -.893 2.072 -.893 3 0l3 3" />
  </g>
</svg>`;

fs.mkdirSync("public/icons", { recursive: true });
for (const [name, size, pad] of [
  ["icon-192.png", 192, 40],
  ["icon-512.png", 512, 100],
  ["icon-maskable-512.png", 512, 128],
] as const) {
  await sharp(Buffer.from(svg(size, pad)))
    .png()
    .toFile(`public/icons/${name}`);
  console.log("wrote", name);
}
await sharp(Buffer.from(svg(180, 36)))
  .png()
  .toFile("public/apple-touch-icon.png");
console.log("wrote apple-touch-icon.png");
