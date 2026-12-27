import sharp from "sharp";
import path from "node:path";
import fs from "node:fs/promises";
import type { CompositionSpec } from "../shared/types.js";

function escapeXml(value: string): string {
  return value
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/[<>&'"]/g, (character) => {
    const replacements: Record<string, string> = {
      "<": "&lt;",
      ">": "&gt;",
      "&": "&amp;",
      "'": "&apos;",
      '"': "&quot;"
    };
    return replacements[character] ?? character;
    });
}

async function roundedImage(input: Buffer, width: number, height: number, radius: number): Promise<Buffer> {
  const safeRadius = Math.max(0, Math.min(radius, Math.floor(Math.min(width, height) / 2)));
  const mask = Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${width}" height="${height}" rx="${safeRadius}" fill="#fff"/>
    </svg>`
  );
  return sharp(input)
    .resize(width, height, { fit: "fill" })
    .ensureAlpha()
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toBuffer();
}

export async function composeScreenshot(
  framedPath: string,
  outputPath: string,
  spec: CompositionSpec,
  pageUrl: string
): Promise<void> {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  // Node file I/O handles Windows long paths consistently; libvips file I/O does not.
  const framed = await fs.readFile(framedPath);
  const metadata = await sharp(framed).metadata();
  if (!metadata.width || !metadata.height) throw new Error("Framed screenshot has no readable dimensions.");

  const headerHeight = spec.browserFrame ? 38 : 0;
  const captionHeight = spec.title ? (spec.subtitle ? 92 : 66) : 0;
  const availableWidth = Math.max(1, spec.width - spec.padding * 2);
  const availableHeight = Math.max(1, spec.height - spec.padding * 2 - headerHeight - captionHeight);
  const scale = Math.min(availableWidth / metadata.width, availableHeight / metadata.height);
  const imageWidth = Math.max(1, Math.round(metadata.width * scale));
  const imageHeight = Math.max(1, Math.round(metadata.height * scale));
  const panelWidth = imageWidth;
  const panelHeight = imageHeight + headerHeight;
  const left = Math.round((spec.width - panelWidth) / 2);
  const top = spec.padding + Math.max(0, Math.round((availableHeight - imageHeight) / 2));
  const imageTop = top + headerHeight;
  const radius = Math.min(spec.radius, Math.floor(Math.min(panelWidth, panelHeight) / 4));

  const image = await roundedImage(framed, imageWidth, imageHeight, spec.browserFrame ? Math.max(0, radius - 2) : radius);
  const host = (() => {
    try {
      const parsed = new URL(pageUrl);
      const local = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname);
      return `${local ? parsed.hostname : parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
    } catch {
      return pageUrl;
    }
  })();

  const shadow = spec.shadow
    ? `<rect x="${left}" y="${top}" width="${panelWidth}" height="${panelHeight}" rx="${radius}"
         fill="rgba(4,8,14,.38)" filter="url(#shadow)"/>`
    : "";
  const browserFrame = spec.browserFrame
    ? `<rect x="${left}" y="${top}" width="${panelWidth}" height="${panelHeight}" rx="${radius}" fill="#f7f8fa"/>
       <path d="M ${left} ${top + headerHeight} H ${left + panelWidth}" stroke="#d9dde4" stroke-width="1"/>
       <circle cx="${left + 18}" cy="${top + 19}" r="4" fill="#ef6a67"/>
       <circle cx="${left + 31}" cy="${top + 19}" r="4" fill="#eab65c"/>
       <circle cx="${left + 44}" cy="${top + 19}" r="4" fill="#67bf7c"/>
       <rect x="${left + 64}" y="${top + 9}" width="${Math.max(40, panelWidth - 80)}" height="20" rx="10" fill="#e9ebef"/>
       <text x="${left + panelWidth / 2}" y="${top + 23}" text-anchor="middle"
         font-family="Segoe UI,Arial,sans-serif" font-size="10" fill="#69707d">${escapeXml(host)}</text>`
    : "";

  const captionTop = top + panelHeight + 24;
  const title = spec.title
    ? `<text x="${spec.width / 2}" y="${captionTop + 18}" text-anchor="middle"
        font-family="Segoe UI,Arial,sans-serif" font-size="25" font-weight="650" fill="#f6f8fb">${escapeXml(spec.title)}</text>`
    : "";
  const subtitle = spec.subtitle
    ? `<text x="${spec.width / 2}" y="${captionTop + 47}" text-anchor="middle"
        font-family="Segoe UI,Arial,sans-serif" font-size="14" fill="#aeb7c4">${escapeXml(spec.subtitle)}</text>`
    : "";

  const overlay = Buffer.from(
    `<svg width="${spec.width}" height="${spec.height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="shadow" x="-30%" y="-30%" width="160%" height="180%">
          <feDropShadow dx="0" dy="18" stdDeviation="20" flood-color="#000000" flood-opacity=".42"/>
        </filter>
      </defs>
      ${shadow}
      ${browserFrame}
      ${title}
      ${subtitle}
    </svg>`
  );

  await fs.writeFile(outputPath, await sharp({
    create: {
      width: spec.width,
      height: spec.height,
      channels: 4,
      background: spec.background
    }
  })
    .composite([
      { input: overlay, left: 0, top: 0 },
      { input: image, left, top: imageTop }
    ])
    .png({ compressionLevel: 9 })
    .toBuffer());
}

export async function createErrorArtwork(outputPath: string, width: number, height: number, message: string): Promise<void> {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const safe = escapeXml(message.slice(0, 260));
  const svg = Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#12171f"/>
      <rect x="64" y="64" width="${width - 128}" height="${height - 128}" rx="24" fill="#1b222d" stroke="#343f4d"/>
      <circle cx="112" cy="112" r="16" fill="#d46a6a"/>
      <path d="M106 106l12 12m0-12l-12 12" stroke="#fff" stroke-width="3" stroke-linecap="round"/>
      <text x="144" y="121" font-family="Segoe UI,Arial,sans-serif" font-size="24" font-weight="650" fill="#f3f5f8">Capture failed</text>
      <foreignObject x="96" y="160" width="${width - 192}" height="${height - 240}">
        <div xmlns="http://www.w3.org/1999/xhtml" style="font: 16px/1.55 'Segoe UI',Arial,sans-serif; color:#bac3cf; overflow-wrap:anywhere;">${safe}</div>
      </foreignObject>
    </svg>`
  );
  await fs.writeFile(outputPath, await sharp(svg).png().toBuffer());
}
