export const PROBLEM_CHILD_ARCHETYPE = "composer";
export const PROBLEM_CHILD_ACTION = "problem-child";
export const PROBLEM_CHILD_CONVENTION = "napplet:composer/problem-child";
export const PROBLEM_VIEWER_ARCHETYPE = "note";
export const PROBLEM_VIEWER_CONVENTION = "napplet:note/open";
const PROBLEM_VIEWER_BEHAVIOR = { focus: false, reuse: true } as const;
const PROBLEM_CHILD_ADJACENT_BEHAVIOR = { focus: false, reuse: true } as const;

interface ProblemChildIntent {
  invoke(
    uri: string,
    options: {
      payload: { problemId: string };
      behavior: typeof PROBLEM_CHILD_ADJACENT_BEHAVIOR;
    }
  ): Promise<{ ok: boolean; error?: string }>;
}

export function openAdjacentProblemChildComposer(intentApi: ProblemChildIntent, problemId: string) {
  return intentApi.invoke(PROBLEM_CHILD_CONVENTION, {
    payload: { problemId },
    behavior: PROBLEM_CHILD_ADJACENT_BEHAVIOR
  });
}

interface ProblemViewerIntent {
  invoke(
    uri: string,
    options: {
      payload: { target: { type: "event"; id: string } };
      behavior: typeof PROBLEM_VIEWER_BEHAVIOR;
    }
  ): Promise<{ ok: boolean; error?: string }>;
}

export function openProblemViewer(intentApi: ProblemViewerIntent, revisionId: string) {
  return intentApi.invoke(PROBLEM_VIEWER_CONVENTION, {
    payload: { target: { type: "event", id: revisionId } },
    behavior: PROBLEM_VIEWER_BEHAVIOR
  });
}

interface IntentCandidateLike {
  actions: readonly string[];
  conventions: readonly string[];
}

export function hasProblemViewer(availability: IntentAvailabilityLike | undefined): boolean {
  return availability?.available === true && availability.candidates.some((candidate) =>
    candidate.actions.includes("open") && candidate.conventions.includes(PROBLEM_VIEWER_CONVENTION));
}

interface IntentAvailabilityLike {
  available: boolean;
  candidates: readonly IntentCandidateLike[];
}

export function hasProblemChildComposer(availability: IntentAvailabilityLike | undefined): boolean {
  return availability?.available === true && availability.candidates.some((candidate) =>
    candidate.actions.includes(PROBLEM_CHILD_ACTION) && candidate.conventions.includes(PROBLEM_CHILD_CONVENTION));
}
