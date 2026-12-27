import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { PNG } from "pngjs";
import { HttpError } from "./errors.js";

export const MAX_NATIVE_BYTES = 64 * 1024 * 1024;
const MAX_HEADER_BYTES = 256 * 1024;
const bounded = z.string().max(32768);
export const windowEvidenceSchema = z.object({
  hwnd: z.string().regex(/^[1-9][0-9]{0,19}$/), pid: z.number().int().positive(), threadId: z.number().int().positive(),
  created: z.string().regex(/^[0-9]{1,20}$/), executablePath: bounded, executable: z.string().max(255),
  executableFileId: bounded, windowClass: z.string().max(255), title: z.string().max(512), integrity: z.number().int(),
  bounds: z.tuple([
    z.number().int().min(-65536).max(65536),
    z.number().int().min(-65536).max(65536),
    z.number().int().min(-65536).max(65536),
    z.number().int().min(-65536).max(65536)
  ]),
  visible: z.boolean(), minimized: z.boolean(), cloaked: z.boolean(), protectionKnown: z.boolean(),
  displayAffinity: z.number().int(), refusal: z.string().regex(/^[A-Z_]{2,64}$/)
}).strict();
export type WindowEvidence = z.infer<typeof windowEvidenceSchema>;
export const discoverySchema = z.object({ protocol: z.literal(1), ok: z.literal(true),
  windows: z.array(windowEvidenceSchema.extend({ candidate: z.number().int().min(0).max(31) })).max(32)
}).strict();
const supportSchema = z.object({ protocol: z.literal(1), ok: z.literal(true), supported: z.boolean(),
  architecture: z.literal("x64"), maxDimension: z.literal(4096), maxBytes: z.literal(MAX_NATIVE_BYTES),
  frameDeadlineMs: z.literal(650), reviewLifetimeMs: z.literal(120000)
}).strict();
const frameSchema = z.object({ protocol: z.literal(1), ok: z.literal(true),
  width: z.number().int().min(1).max(4096), height: z.number().int().min(1).max(4096),
  stride: z.number().int().min(4).max(16384), byteLength: z.number().int().min(4).max(MAX_NATIVE_BYTES),
  pixelFormat: z.literal("BGRA8_UNORM"), alpha: z.literal("surface-preserved"),
  color: z.literal("SDR-UNORM-HDR-not-guaranteed"), identity: windowEvidenceSchema
}).strict().refine(f => f.stride === f.width * 4 && f.byteLength === f.stride * f.height);
export type NativeFrame = z.infer<typeof frameSchema> & { pixels: Buffer };

export const uiaNodeSchema = z.object({
  id: z.string().regex(/^n(?:0|[1-9][0-9]{0,2})$/),
  parentId: z.string().regex(/^n(?:0|[1-9][0-9]{0,2})$/).nullable(),
  depth: z.number().int().min(0).max(6),
  automationId: z.string().max(256),
  controlType: z.number().int().min(0).max(100000),
  controlTypeName: z.string().max(64),
  name: z.string().max(256),
  className: z.string().max(128),
  frameworkId: z.string().max(64),
  enabled: z.boolean(),
  offscreen: z.boolean(),
  keyboardFocusable: z.boolean(),
  password: z.boolean(),
  bounds: z.tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int()]),
  patterns: z.object({
    invoke: z.boolean(),
    value: z.boolean(),
    selectionItem: z.boolean(),
    toggle: z.boolean(),
    expandCollapse: z.boolean()
  }).strict()
}).strict();
export type UiaNode = z.infer<typeof uiaNodeSchema>;
export const uiaInspectionSchema = z.object({
  protocol: z.literal(1),
  ok: z.literal(true),
  truncated: z.boolean(),
  nodes: z.array(uiaNodeSchema).max(128)
}).strict().superRefine((value, context) => {
  value.nodes.forEach((node, index) => {
    if (node.id !== `n${index}`) {
      context.addIssue({ code: "custom", path: ["nodes", index, "id"], message: "UIA node IDs must be sequential." });
    }
    if (index === 0) {
      if (node.parentId !== null || node.depth !== 0) {
        context.addIssue({ code: "custom", path: ["nodes", index], message: "UIA root must have null parent and depth zero." });
      }
    } else {
      if (node.parentId === null) {
        context.addIssue({ code: "custom", path: ["nodes", index, "parentId"], message: "Non-root UIA nodes require a parent." });
      } else {
        const parent = Number(node.parentId.slice(1));
        if (!Number.isInteger(parent) || parent < 0 || parent >= index || value.nodes[parent]?.depth !== node.depth - 1) {
          context.addIssue({ code: "custom", path: ["nodes", index, "parentId"], message: "UIA parent must reference an earlier node at the previous depth." });
        }
      }
    }
    if (node.password && node.name !== "") {
      context.addIssue({ code: "custom", path: ["nodes", index, "name"], message: "Password element names must be redacted." });
    }
  });
});
export type UiaInspection = z.infer<typeof uiaInspectionSchema>;

export const nativeActionKindSchema = z.literal("invoke");
export type NativeActionKind = z.infer<typeof nativeActionKindSchema>;
export const uiaActionTargetSchema = z.object({
  automationId: z.string().min(1).max(256),
  controlType: z.number().int().min(1).max(100000),
  controlTypeName: z.string().min(1).max(64),
  name: z.string().max(256),
  className: z.string().max(128),
  frameworkId: z.string().max(64),
  bounds: z.tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int()])
}).strict();
export type UiaActionTarget = z.infer<typeof uiaActionTargetSchema>;
export const uiaActionResultSchema = z.object({
  protocol: z.literal(1),
  ok: z.literal(true),
  action: nativeActionKindSchema,
  transport: z.literal("win32-button-command")
}).strict();
export type UiaActionResult = z.infer<typeof uiaActionResultSchema>;

export function nativeError(code: string, hresult?: number): HttpError {
  // Never persist helper paths, raw stderr, HWNDs or process identity in reports.
  const diagnostic = hresult === undefined ? "" : ` (HRESULT 0x${hresult.toString(16).padStart(8, "0")})`;
  return new HttpError(`Native window operation refused: ${code}${diagnostic}. Review the target window again.`, 409, code);
}

export async function nativeHelperPath(): Promise<string> {
  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
  const configured = process.env.PHOTOSHOOT_NATIVE_HELPER;
  const paths = configured ? [configured] : [
    path.resolve(moduleDirectory, "../native/windows/bin/x64/photoshoot-wgc.exe"),
    path.resolve(moduleDirectory, "../../native/windows/bin/x64/photoshoot-wgc.exe")
  ];
  for (const candidate of paths) {
    if (!path.isAbsolute(candidate) || /(^|[/\\])[^/\\]*\.asar([/\\]|$)/i.test(candidate)) continue;
    try {
      const real = await fs.realpath(candidate);
      if ((await fs.stat(real)).isFile() && !/(^|[/\\])[^/\\]*\.asar([/\\]|$)/i.test(real)) return real;
    } catch { /* Try only the known build paths, never PATH/global tools. */ }
  }
  throw nativeError("HELPER_UNAVAILABLE");
}

interface Pending {
  op: string;
  header: Buffer[];
  headerLength: number;
  response?: Record<string, unknown>;
  pixels?: Buffer;
  received: number;
  resolve(value: { response: Record<string, unknown>; pixels?: Buffer }): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export class WindowsHelper {
  private pending?: Pending;
  private dead = false;
  private exited: Promise<void>;

  private constructor(private readonly child: ChildProcessWithoutNullStreams) {
    this.exited = new Promise(resolve => child.once("close", () => { this.fail("HELPER_EXITED"); resolve(); }));
    child.once("error", () => this.fail("HELPER_UNAVAILABLE"));
    child.stdin.on("error", () => this.fail("HELPER_EXITED"));
    child.stdout.on("data", (chunk: Buffer) => this.receive(chunk));
    // Stderr is deliberately not persisted; even diagnostics may contain window data.
    let stderrBytes = 0;
    child.stderr.on("data", (chunk: Buffer) => { stderrBytes += chunk.length; if (stderrBytes > MAX_HEADER_BYTES) this.fail("PROTOCOL_LIMIT"); });
  }

  static async start(): Promise<WindowsHelper> {
    if (process.platform !== "win32" || process.arch !== "x64") throw nativeError("UNSUPPORTED_PLATFORM");
    const binary = await nativeHelperPath();
    return new WindowsHelper(spawn(binary, ["--parent-pid", String(process.pid)], {
      cwd: path.dirname(binary), windowsHide: true, stdio: "pipe", shell: false
    }));
  }

  private fail(code: string): void {
    this.dead = true;
    const pending = this.pending; this.pending = undefined;
    if (pending) { clearTimeout(pending.timer); pending.reject(nativeError(code)); }
    if (this.child.exitCode === null) this.child.kill();
  }

  private receive(chunk: Buffer): void {
    const p = this.pending;
    if (!p) { this.fail("UNEXPECTED_HELPER_OUTPUT"); return; }
    try {
      if (!p.response) {
        const newline = chunk.indexOf(10);
        const part = newline < 0 ? chunk : chunk.subarray(0, newline);
        p.headerLength += part.length;
        if (p.headerLength > MAX_HEADER_BYTES) throw nativeError("PROTOCOL_LIMIT");
        p.header.push(part);
        if (newline < 0) return;
        const response = JSON.parse(Buffer.concat(p.header).toString("utf8")) as Record<string, unknown>;
        if (response.protocol !== 1 || typeof response.ok !== "boolean") throw nativeError("PROTOCOL_VERSION");
        if (!response.ok) {
          if (typeof response.code !== "string" || !/^[A-Z_]{2,64}$/.test(response.code) || newline !== chunk.length - 1) throw nativeError("PROTOCOL_INVALID");
          const hresult = response.hresult;
          if (hresult !== undefined && (!Number.isInteger(hresult) || Number(hresult) < 0 || Number(hresult) > 0xffffffff)) throw nativeError("PROTOCOL_INVALID");
          this.pending = undefined; clearTimeout(p.timer); p.reject(nativeError(response.code, hresult as number | undefined)); return;
        }
        if (p.op === "capture") {
          const frame = frameSchema.parse(response);
          p.pixels = Buffer.alloc(frame.byteLength);
        } else if (p.op === "discover") discoverySchema.parse(response);
        else if (p.op === "inspect") uiaInspectionSchema.parse(response);
        else if (p.op === "action") uiaActionResultSchema.parse(response);
        else if (p.op === "support") supportSchema.parse(response);
        else throw nativeError("PROTOCOL_INVALID");
        p.response = response; p.header = [];
        chunk = chunk.subarray(newline + 1);
      }
      const expected = p.pixels?.length ?? 0;
      if (p.received + chunk.length > expected) throw nativeError("PROTOCOL_LIMIT");
      if (chunk.length) { chunk.copy(p.pixels!, p.received); p.received += chunk.length; }
      if (p.received === expected) {
        clearTimeout(p.timer); this.pending = undefined;
        p.resolve({ response: p.response!, pixels: p.pixels });
      }
    } catch { this.fail("PROTOCOL_INVALID"); }
  }

  async request(op: "support" | "discover" | "capture" | "inspect" | "action", fields: Record<string, unknown> = {}) {
    if (this.dead) throw nativeError("REVIEW_EXPIRED");
    if (this.pending) throw nativeError("CAPTURE_BUSY");
    const input = Buffer.from(`${JSON.stringify({ ...fields, protocol: 1, op })}\n`);
    if (input.length > 16384) throw nativeError("REQUEST_LIMIT");
    return new Promise<{ response: Record<string, unknown>; pixels?: Buffer }>((resolve, reject) => {
      const timer = setTimeout(() => this.fail("HELPER_DEADLINE"), 12000);
      this.pending = { op, header: [], headerLength: 0, received: 0, timer, resolve, reject };
      this.child.stdin.write(input);
    });
  }

  async support() { return supportSchema.parse((await this.request("support")).response); }

  async close(): Promise<void> {
    this.fail("SESSION_CLOSED");
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([this.exited, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(nativeError("HELPER_CLEANUP_FAILED")), 3000);
      })]);
    } finally { clearTimeout(timer); }
  }
}

export function decodeNativeFrame(response: Record<string, unknown>, pixels?: Buffer): NativeFrame {
  const frame = frameSchema.parse(response);
  if (!pixels || pixels.length !== frame.byteLength) throw nativeError("PIXEL_LENGTH_MISMATCH");
  return { ...frame, pixels };
}

export function nativePng(frame: NativeFrame): Buffer {
  frameSchema.parse(Object.fromEntries(Object.entries(frame).filter(([key]) => key !== "pixels")));
  if (frame.pixels.length !== frame.byteLength) throw nativeError("PIXEL_LENGTH_MISMATCH");
  const rgba = Buffer.alloc(frame.byteLength);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = frame.pixels[i + 2]; rgba[i + 1] = frame.pixels[i + 1];
    rgba[i + 2] = frame.pixels[i]; rgba[i + 3] = frame.pixels[i + 3];
  }
  return PNG.sync.write({ width: frame.width, height: frame.height, data: rgba } as PNG, { colorType: 6 });
}
