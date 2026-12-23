export type OpenStage =
  | "resolve-manifest"
  | "verify-manifest"
  | "fetch-artifact"
  | "verify-artifact-hash"
  | "open";

export type OpenStepState = "pending" | "active" | "done" | "error" | "skipped";

export interface OpenProgressEvent {
  readonly stage: OpenStage;
  readonly state: "active" | "done" | "error" | "skipped";
  readonly detail?: string;
}

export interface OpenStep {
  readonly id: OpenStage;
  readonly label: string;
  readonly state: OpenStepState;
  readonly detail?: string;
}

export const OPEN_STAGES: readonly { readonly id: OpenStage; readonly label: string }[] = [
  { id: "resolve-manifest", label: "Resolve manifest" },
  { id: "verify-manifest", label: "Verify manifest" },
  { id: "fetch-artifact", label: "Fetch artifact" },
  { id: "verify-artifact-hash", label: "Verify artifact hash" },
  { id: "open", label: "Open" }
];

export const createOpenSteps = (): readonly OpenStep[] =>
  OPEN_STAGES.map(({ id, label }) => ({ id, label, state: "pending" }));

export const applyOpenProgress = (
  steps: readonly OpenStep[],
  event: OpenProgressEvent
): readonly OpenStep[] => steps.map((step) => {
  if (step.id !== event.stage) return step;
  return {
    ...step,
    state: event.state,
    ...(event.detail !== undefined ? { detail: event.detail } : {})
  };
});

export const failedOpenStep = (steps: readonly OpenStep[]): OpenStep | undefined =>
  steps.find((step) => step.state === "error");

export const openStepsComplete = (steps: readonly OpenStep[]): boolean =>
  steps.every((step) => step.state === "done" || step.state === "skipped");
