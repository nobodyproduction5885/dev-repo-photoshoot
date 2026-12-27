import { z } from "zod";

const RELATIVE_ROUTE_BASE = new URL("http://127.0.0.1:43123/base/");

export function isRelativeTargetPath(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.includes("\\") || trimmed.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return false;
  }
  try {
    return new URL(trimmed || ".", RELATIVE_ROUTE_BASE).origin === RELATIVE_ROUTE_BASE.origin;
  } catch {
    return false;
  }
}

const targetPathSchema = z.string().refine(isRelativeTargetPath, {
  message: "Target navigation paths must be relative to the project's trusted target URL."
});

const normalizedRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().positive().max(1),
  height: z.number().positive().max(1)
}).refine((rect) => rect.x + rect.width <= 1.000001 && rect.y + rect.height <= 1.000001, {
  message: "Normalized frame must remain inside the viewport."
});

const viewportSchema = z.object({
  width: z.number().int().min(320).max(7680),
  height: z.number().int().min(240).max(4320),
  deviceScaleFactor: z.number().min(0.5).max(4).optional()
});

const paddingSchema = z.object({
  top: z.number().min(0).max(2000),
  right: z.number().min(0).max(2000),
  bottom: z.number().min(0).max(2000),
  left: z.number().min(0).max(2000)
});

const frameSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("viewport") }),
  z.object({
    kind: z.literal("normalized"),
    rect: normalizedRectSchema,
    aspectRatio: z.string().optional()
  }),
  z.object({
    kind: z.literal("anchor"),
    selector: z.string().min(1),
    padding: paddingSchema,
    aspectRatio: z.string().optional(),
    fallback: normalizedRectSchema.optional()
  })
]);

export const stepSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("goto"), path: targetPathSchema }),
  z.object({ action: z.literal("click"), selector: z.string().min(1) }),
  z.object({
    action: z.literal("clickPoint"),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    label: z.string().trim().min(1).max(120).optional()
  }),
  z.object({ action: z.literal("fill"), selector: z.string().min(1), value: z.string() }),
  z.object({ action: z.literal("press"), selector: z.string().optional(), key: z.string().min(1) }),
  z.object({ action: z.literal("select"), selector: z.string().min(1), value: z.string() }),
  z.object({ action: z.literal("hover"), selector: z.string().min(1) }),
  z.object({
    action: z.literal("scroll"),
    selector: z.string().optional(),
    x: z.number().optional(),
    y: z.number()
  }),
  z.object({
    action: z.literal("waitFor"),
    selector: z.string().min(1),
    state: z.enum(["attached", "detached", "visible", "hidden"]).optional(),
    timeoutMs: z.number().int().min(1).max(120000).optional()
  }),
  z.object({ action: z.literal("wait"), milliseconds: z.number().int().min(0).max(120000) })
]);

export const projectManifestSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(1),
  description: z.string().optional(),
  repositoryRoot: z.string().default("."),
  target: z.discriminatedUnion("kind", [z.object({
    kind: z.literal("web"),
    startCommand: z.string().optional(),
    workingDirectory: z.string().optional(),
    url: z.string().min(1),
    readyPath: targetPathSchema.optional(),
    healthTimeoutMs: z.number().int().min(1000).max(300000).optional(),
    shutdownGraceMs: z.number().int().min(0).max(30000).optional(),
    reuseExisting: z.boolean().optional(),
    environment: z.record(z.string(), z.string()).optional(),
    allowRemote: z.boolean().optional()
  }), z.object({
    kind: z.literal("windows"),
    selector: z.object({
      executable: z.string().min(1).max(255).regex(/^[^\\/:*?"<>|\u0000-\u001f]+\.exe$/i),
      windowClass: z.string().min(1).max(255).regex(/^[^\u0000-\u001f]+$/),
      title: z.string().min(1).max(512).regex(/^[^\u0000-\u001f]+$/).optional()
    }).strict()
  }).strict()]),
  defaults: z.object({
    viewport: viewportSchema.optional(),
    colorScheme: z.enum(["light", "dark"]).optional(),
    locale: z.string().optional(),
    timezoneId: z.string().optional()
  }).optional()
});

export const sceneManifestSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(1),
  description: z.string().optional(),
  path: targetPathSchema,
  steps: z.array(stepSchema),
  colorScheme: z.enum(["light", "dark"]).optional(),
  reducedMotion: z.boolean().optional(),
  locale: z.string().optional(),
  timezoneId: z.string().optional(),
  hideSelectors: z.array(z.string()).optional(),
  adapter: z.object({
    scene: z.string().optional(),
    readyTimeoutMs: z.number().int().min(1).max(120000).optional()
  }).optional()
});

export const shotManifestSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(1),
  description: z.string().optional(),
  sceneId: z.string().min(1),
  viewport: viewportSchema,
  frame: frameSchema,
  composition: z.object({
    width: z.number().int().min(320).max(7680),
    height: z.number().int().min(240).max(4320),
    background: z.string().min(1),
    padding: z.number().int().min(0).max(1000),
    radius: z.number().int().min(0).max(200),
    shadow: z.boolean(),
    browserFrame: z.boolean().optional(),
    title: z.string().optional(),
    subtitle: z.string().optional()
  }),
  validation: z.object({
    requiredText: z.array(z.string()).optional(),
    forbiddenText: z.array(z.string()).optional(),
    requiredSelectors: z.array(z.string()).optional(),
    forbiddenSelectors: z.array(z.string()).optional(),
    noHorizontalOverflow: z.boolean().optional(),
    failOnConsoleError: z.boolean().optional(),
    stableForMs: z.number().int().min(0).max(30000).optional()
  }),
  output: z.object({
    filename: z.string().regex(/^[^/\\]+\.png$/i),
    approvedDirectory: z.string().min(1)
  }),
  tags: z.array(z.string()).optional()
});

export const packManifestSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(1),
  description: z.string().optional(),
  shotIds: z.array(z.string()).min(1)
});
