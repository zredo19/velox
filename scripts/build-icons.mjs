// Builds every Velox icon (desktop, in-app logo, landing and phone) from the drawings in design/icon.
//
//   node scripts/build-icons.mjs 11j-zorro-blanco 11j-chico
//
// The first drawing is used from 48 px up. The second one is used at 16, 24 and 32 px, where
// the fine details of the first would vanish (it can be left out to use a single drawing).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const [full, small = full] = process.argv.slice(2);
if (!full) throw new Error("Usage: node scripts/build-icons.mjs <drawing> [small drawing]");

const source = (name) => join(root, "design/icon", `${name}.svg`);
const icons = join(root, "src-tauri/icons");
const tauriCli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
const tmp = mkdtempSync(join(tmpdir(), "velox-icons-"));

function render(file, sizes) {
  const args = [tauriCli, "icon", file, "-o", tmp, ...sizes.flatMap((size) => ["-p", `${size}`])];
  execFileSync(process.execPath, args, { stdio: ["ignore", "ignore", "inherit"] });
  return sizes.map((size) => ({ size, png: readFileSync(join(tmp, `${size}x${size}.png`)) }));
}

/** ICO container with one PNG per size. */
function ico(layers) {
  const header = Buffer.alloc(6 + 16 * layers.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(layers.length, 4);
  let offset = header.length;
  layers.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size % 256, at);
    header.writeUInt8(size % 256, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...layers.map(({ png }) => png)]);
}

/** One SVG with both drawings: the small one shows up when the logo is drawn at 32 px or less. */
function logo() {
  const inner = (name, id) =>
    readFileSync(source(name), "utf8")
      .replace(/^[^]*?<svg[^>]*>|<\/svg>\s*$/g, "")
      .replace(/(\bid="|url\(#)/g, `$1${id}-`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<style>.small{display:none}@media (max-width:32px){.full{display:none}.small{display:inline}}</style>
<g class="full">${inner(full, "full")}</g>
<g class="small">${inner(small, "small")}</g>
</svg>
`;
}

/**
 * Phones cut the icon to their own shape: the tile fills the whole square and the fox stays
 * inside the centre circle that no launcher crops.
 */
function phoneDrawing() {
  const svg = readFileSync(source(full), "utf8");
  // Some drawings also use the tile as a clip path, so every copy of it has to grow.
  const tile = /d="M512 256C[^"]*Z"/g;
  const foxScale = /scale\(([\d.]+)\)/;
  if (!tile.test(svg) || !foxScale.test(svg)) throw new Error(`${full} has no background tile: phones need one`);
  const filled = svg
    .replace(tile, 'd="M0 0H512V512H0Z"')
    .replace(foxScale, (_, scale) => `scale(${Math.min(Number(scale), 0.66)})`);
  const file = join(tmp, "phone.svg");
  writeFileSync(file, filled);
  return file;
}

try {
  writeFileSync(join(icons, "icon.ico"), ico([...render(source(small), [16, 24, 32]), ...render(source(full), [48, 64, 256])]));
  copyFileSync(join(tmp, "32x32.png"), join(icons, "32x32.png"));
  render(source(full), [128]);
  copyFileSync(join(tmp, "128x128.png"), join(icons, "128x128.png"));
  for (const file of ["src/assets/velox-icon.svg", "landing/public/favicon.svg", "public/mobile/icon.svg"]) {
    writeFileSync(join(root, file), logo());
  }
  for (const { size, png } of render(phoneDrawing(), [192, 512])) {
    writeFileSync(join(root, `public/mobile/icon-${size}.png`), png);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`Velox icon: ${full} (48 px and up), ${small} (16 to 32 px)`);
