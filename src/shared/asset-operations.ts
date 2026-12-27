import { z } from "zod";
const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const pack = z.object({ projectId: id, packId: id }).strict();
export const assetSchemas = {
  "profiles.list": z.object({}).strict(),
  "authoring.preview": z.record(z.string(), z.unknown()),
  "authoring.apply": z.object({ reviewId: z.string().uuid(), fingerprint: z.string().length(64), confirmed: z.literal(true) }).strict(),
  "assets.refresh": pack,
  "assets.verify": pack,
  "assets.freshness": pack,
  "assets.get": z.object({ setId: id }).strict(),
  "assets.review": z.object({ setId: id }).strict(),
  "assets.promote": z.object({ setId: id, fingerprint: z.string().length(64), approvalConfirmed: z.literal(true) }).strict()
} as const;
