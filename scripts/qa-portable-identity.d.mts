import type { StudioIdentityInspection, StudioProcessObservation } from "./qa-package-lifecycle.mjs";

export interface PortableStudioIdentityInspection {
  passed: boolean;
  classification: string;
  wrapperIdentity: StudioIdentityInspection;
  studio: StudioProcessObservation | null;
  studioIdentity: StudioIdentityInspection | null;
  ancestry: StudioProcessObservation[];
  listeners: { LocalAddress: string | null; OwningProcess: number | null }[];
}

/** Unknown input is validated at the process-observation boundary. */
export function inspectPortableStudioIdentity(options?: {
  wrapper?: unknown;
  executable?: unknown;
  rows?: unknown;
  listeners?: unknown;
  previousWrapper?: unknown;
  previousStudio?: unknown;
}): PortableStudioIdentityInspection;
