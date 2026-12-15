import { invoke } from "@tauri-apps/api/core";

export interface ExportFilter {
  name: string;
  extensions: string[];
}

export interface ExportDimensions {
  width: number;
  height: number;
}

export type ExportFormat = "svg" | "png" | "pdf";

export interface ExportOptions extends ExportDimensions {
  /** 1–8; 150·scale DPI metadata (2 → 300 DPI, 8 → 1200 DPI). */
  dpiScale: number;
  defaultName: string;
}

type PlotlyModule = typeof import("plotly.js");

let plotlyPromise: Promise<PlotlyModule> | null = null;

/** Load Plotly on demand so the export helpers stay out of the main chunk. */
function loadPlotly(): Promise<PlotlyModule> {
  if (plotlyPromise === null) {
    plotlyPromise = import("plotly.js").then((module) => {
      const withDefault = module as unknown as { default?: PlotlyModule };
      return withDefault.default ?? (module as unknown as PlotlyModule);
    });
  }
  return plotlyPromise;
}

export function graphDimensions(graphDiv: HTMLElement): ExportDimensions {
  const rect = graphDiv.getBoundingClientRect();
  const width = graphDiv.clientWidth || rect.width || 800;
  const height = graphDiv.clientHeight || rect.height || 600;
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
}

function decodeBase64(payload: string): Uint8Array {
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)),
    );
  }
  return btoa(binary);
}

/** Plotly returns a data URL for SVG and PNG; convert either form to bytes. */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) {
    return new TextEncoder().encode(dataUrl);
  }
  const metadata = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  if (/;base64/i.test(metadata)) {
    return decodeBase64(payload);
  }
  let text: string;
  try {
    text = decodeURIComponent(payload);
  } catch {
    text = payload;
  }
  return new TextEncoder().encode(text);
}

/* ------------------------------ PNG DPI --------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function writeUint32(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function makePhysChunk(pixelsPerMeter: number): Uint8Array {
  const chunk = new Uint8Array(4 + 4 + 9 + 4);
  writeUint32(chunk, 0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  writeUint32(chunk, 8, pixelsPerMeter);
  writeUint32(chunk, 12, pixelsPerMeter);
  chunk[16] = 1; // unit: metre
  const crc = crc32(chunk.subarray(4, 17));
  writeUint32(chunk, 17, crc);
  return chunk;
}

/**
 * Insert (or replace) the PNG pHYs chunk so exported files carry their
 * intended print resolution. Invalid/non-PNG input is returned unchanged.
 */
export function setPngDpi(png: Uint8Array, dpi: number): Uint8Array {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (
    png.length < 33 ||
    !signature.every((byte, index) => png[index] === byte)
  ) {
    return png;
  }
  const pixelsPerMeter = Math.max(1, Math.round(dpi / 0.0254));
  const phys = makePhysChunk(pixelsPerMeter);

  let offset = 8;
  let insertAt = -1;
  while (offset + 12 <= png.length) {
    const length = readUint32(png, offset);
    const type = String.fromCharCode(
      png[offset + 4],
      png[offset + 5],
      png[offset + 6],
      png[offset + 7],
    );
    if (type === "IHDR") {
      insertAt = offset + 12 + length;
    } else if (type === "pHYs") {
      const next = new Uint8Array(png.length);
      next.set(png.subarray(0, offset), 0);
      next.set(phys, offset);
      next.set(png.subarray(offset + 12 + length), offset + phys.length);
      return next;
    }
    if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  if (insertAt < 0) {
    return png;
  }
  const next = new Uint8Array(png.length + phys.length);
  next.set(png.subarray(0, insertAt), 0);
  next.set(phys, insertAt);
  next.set(png.subarray(insertAt), insertAt + phys.length);
  return next;
}

/* ------------------------------- exports -------------------------------- */

export async function exportSVG(
  graphDiv: HTMLElement,
  width?: number,
  height?: number,
): Promise<Uint8Array> {
  const dimensions = graphDimensions(graphDiv);
  const plotly = await loadPlotly();
  const dataUrl = await plotly.toImage(graphDiv, {
    format: "svg",
    width: width ?? dimensions.width,
    height: height ?? dimensions.height,
  });
  return dataUrlToBytes(dataUrl);
}

/**
 * Raster export. `dpiScale` 1–8 multiplies the on-screen pixel dimensions
 * and writes matching pHYs metadata at 150·scale DPI (2 → 300 DPI,
 * 8 → 1200 DPI).
 */
export async function exportPNG(
  graphDiv: HTMLElement,
  dpiScale = 4,
  width?: number,
  height?: number,
): Promise<Uint8Array> {
  const scale = Math.min(8, Math.max(1, Math.round(dpiScale)));
  const dimensions = graphDimensions(graphDiv);
  const baseWidth = width ?? dimensions.width;
  const baseHeight = height ?? dimensions.height;
  const plotly = await loadPlotly();
  const dataUrl = await plotly.toImage(graphDiv, {
    format: "png",
    width: Math.max(1, Math.round(baseWidth * scale)),
    height: Math.max(1, Math.round(baseHeight * scale)),
  });
  return setPngDpi(dataUrlToBytes(dataUrl), 150 * scale);
}

export async function exportPDF(
  graphDiv: HTMLElement,
  width?: number,
  height?: number,
): Promise<Uint8Array> {
  const svgBytes = await exportSVG(graphDiv, width, height);
  const svgString = new TextDecoder().decode(svgBytes);
  const pdfBase64 = await invoke<string>("svg_to_pdf", { svgString });
  return decodeBase64(pdfBase64);
}

/** Save bytes through the native Rust save dialog. Returns the path or null. */
export async function saveBytes(
  defaultName: string,
  bytes: Uint8Array,
  filters: ExportFilter[],
): Promise<string | null> {
  return invoke<string | null>("export_file", {
    defaultName,
    bytesBase64: encodeBase64(bytes),
    filters,
  });
}

export async function exportGraph(
  format: ExportFormat,
  graphDiv: HTMLElement,
  options: ExportOptions,
): Promise<string | null> {
  const { width, height, dpiScale, defaultName } = options;
  if (format === "svg") {
    const bytes = await exportSVG(graphDiv, width, height);
    return saveBytes(defaultName, bytes, [
      { name: "SVG image", extensions: ["svg"] },
    ]);
  }
  if (format === "png") {
    const bytes = await exportPNG(graphDiv, dpiScale, width, height);
    return saveBytes(defaultName, bytes, [
      { name: "PNG image", extensions: ["png"] },
    ]);
  }
  const bytes = await exportPDF(graphDiv, width, height);
  return saveBytes(defaultName, bytes, [
    { name: "PDF document", extensions: ["pdf"] },
  ]);
}