export const MERIT_REQUEST_ARCHETYPE = "composer";
export const MERIT_REQUEST_ACTION = "merit-request";
export const MERIT_REQUEST_CONVENTION = "napplet:composer/merit-request";
const MERIT_REQUEST_BEHAVIOR = { focus: false, reuse: true } as const;

interface MeritRequestIntent {
  invoke(
    uri: string,
    options: {
      payload: { problem: string };
      behavior: typeof MERIT_REQUEST_BEHAVIOR;
    }
  ): Promise<{ ok: boolean; error?: string }>;
}

export const canRequestMerits = (status: string): boolean => status === "closed";

export function openAdjacentMeritRequest(intentApi: MeritRequestIntent, problem: string) {
  return intentApi.invoke(MERIT_REQUEST_CONVENTION, {
    payload: { problem },
    behavior: MERIT_REQUEST_BEHAVIOR
  });
}
