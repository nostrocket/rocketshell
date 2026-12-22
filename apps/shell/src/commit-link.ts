declare const __GIT_COMMIT__: string;

export const buildCommit: string = typeof __GIT_COMMIT__ === "string" ? __GIT_COMMIT__ : "";

export const COMMIT_LINK_PREFIX = "https://github.com/nostrocket/rocketshell/commit/";

export const shortCommit = (commit: string): string => commit.slice(0, 7);

export const commitUrl = (commit: string): string => `${COMMIT_LINK_PREFIX}${commit}`;

export const configureCommitLink = (
  link: HTMLAnchorElement | null,
  commit: string = buildCommit
): void => {
  if (!link) return;
  const normalized = commit.trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(normalized)) {
    link.hidden = true;
    link.removeAttribute("href");
    link.textContent = "";
    return;
  }
  const short = shortCommit(normalized);
  link.href = commitUrl(normalized);
  link.textContent = short;
  link.title = `Deployed from commit ${normalized}`;
  link.setAttribute("aria-label", `View commit ${short} on GitHub`);
  link.hidden = false;
};