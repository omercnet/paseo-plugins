import { createRuntimeOwner, removeSessionFiles } from "./runtime-owner";
import { runStandaloneSupervisor } from "./supervisor";

void removeSessionFiles()
  .then(() => createRuntimeOwner())
  .then(runStandaloneSupervisor)
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
