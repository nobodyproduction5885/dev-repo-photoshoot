import type { Services } from "./services.js";
import { capabilities, invokeOperation as invokeCore } from "./core-platform-operations.js";
import { isAssetOperation, invokeAssetOperation } from "./asset-operations.js";
export { capabilities };

/** One router for named domain operations; each domain keeps its existing owner. */
export function invokeOperation(services: Services, name: string, input: unknown): Promise<unknown> {
  switch (name) {
    case "checkpoints.web.start": return services.webCheckpoints.start(input);
    case "checkpoints.web.prepare": return services.webCheckpoints.prepare(input);
    case "checkpoints.web.capture": return services.webCheckpoints.captureFrame(input);
    case "checkpoints.web.stop": return Promise.resolve(services.webCheckpoints.stop(input));
  }
  if (isAssetOperation(name)) return invokeAssetOperation(services, name, input);
  return invokeCore(services, name, input);
}
