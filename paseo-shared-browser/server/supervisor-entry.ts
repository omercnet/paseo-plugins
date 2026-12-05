import { createRuntimeOwner, removeSavedBodies } from "./runtime-owner";
import { runStandaloneSupervisor } from "./supervisor";

void removeSavedBodies()
  .then(() => createRuntimeOwner())
  .then(runStandaloneSupervisor)
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
