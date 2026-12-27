import type { Services } from "./services.js";
import { assetSchemas } from "../shared/asset-operations.js";
export function isAssetOperation(name: string): name is keyof typeof assetSchemas { return Object.hasOwn(assetSchemas, name); }
export async function invokeAssetOperation(services: Services, name: keyof typeof assetSchemas, input: unknown): Promise<unknown> {
  const a = assetSchemas[name].parse(input ?? {}) as Record<string, unknown>;
  switch (name) {
    case "profiles.list": return services.assets.profiles();
    case "authoring.preview": return services.assets.preview(a);
    case "authoring.apply": return services.assets.apply(a);
    case "assets.refresh": return services.assets.refresh(String(a.projectId), String(a.packId), "refresh");
    case "assets.verify": return services.assets.refresh(String(a.projectId), String(a.packId), "verify");
    case "assets.freshness": return services.assets.freshness(String(a.projectId), String(a.packId));
    case "assets.get": return services.assets.get(String(a.setId));
    case "assets.review": return services.assets.review(String(a.setId));
    case "assets.promote": return services.assets.promote(a);
  }
}
