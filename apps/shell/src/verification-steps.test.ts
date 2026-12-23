import { describe, expect, it } from "vitest";
import { applyOpenProgress, createOpenSteps, failedOpenStep, openStepsComplete } from "./verification-steps.js";

describe("open verification steps", () => {
  it("starts with every stage pending", () => {
    const steps = createOpenSteps();
    expect(steps.map((step) => step.id)).toEqual(["resolve-manifest", "verify-manifest", "fetch-artifact", "verify-artifact-hash", "open"]);
    expect(steps.every((step) => step.state === "pending")).toBe(true);
    expect(openStepsComplete(steps)).toBe(false);
  });

  it("updates only the matching stage and preserves its detail", () => {
    let steps = createOpenSteps();
    steps = applyOpenProgress(steps, { stage: "resolve-manifest", state: "active", detail: "Checking 4 discovery relays" });
    expect(steps[0]).toEqual({ id: "resolve-manifest", label: "Resolve manifest", state: "active", detail: "Checking 4 discovery relays" });
    expect(steps[1]?.state).toBe("pending");
    steps = applyOpenProgress(steps, { stage: "resolve-manifest", state: "done" });
    expect(steps[0]?.detail).toBe("Checking 4 discovery relays");
    expect(steps[0]?.state).toBe("done");
  });

  it("identifies the failing stage and completes only after done or skipped", () => {
    let steps = createOpenSteps();
    for (const stage of ["resolve-manifest", "verify-manifest"] as const) {
      steps = applyOpenProgress(steps, { stage, state: "done" });
    }
    steps = applyOpenProgress(steps, { stage: "fetch-artifact", state: "error", detail: "Network error from https://example.test" });
    expect(failedOpenStep(steps)).toMatchObject({ id: "fetch-artifact", state: "error" });
    expect(openStepsComplete(steps)).toBe(false);
    steps = applyOpenProgress(steps, { stage: "fetch-artifact", state: "skipped" });
    steps = applyOpenProgress(steps, { stage: "verify-artifact-hash", state: "skipped" });
    steps = applyOpenProgress(steps, { stage: "open", state: "done" });
    expect(openStepsComplete(steps)).toBe(true);
  });
});
