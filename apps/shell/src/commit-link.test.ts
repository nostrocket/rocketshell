import { describe, expect, it } from "vitest";
import { commitUrl, configureCommitLink, shortCommit } from "./commit-link";

const fakeLink = () => ({
  hidden: true,
  href: "",
  textContent: "",
  title: "",
  attributes: new Map<string, string>(),
  removeAttribute(name: string) { this.attributes.delete(name); if (name === "href") this.href = ""; },
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
});

describe("menubar commit link", () => {
  it("links the short commit hash to the GitHub commit page", () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const link = fakeLink();
    configureCommitLink(link as unknown as HTMLAnchorElement, commit);
    expect(link.hidden).toBe(false);
    expect(link.textContent).toBe("0123456");
    expect(link.href).toBe("https://github.com/nostrocket/rocketshell/commit/" + commit);
    expect(link.attributes.get("aria-label")).toBe("View commit 0123456 on GitHub");
    expect(link.title).toContain(commit);
  });

  it("hides the link when no valid commit is available", () => {
    const link = fakeLink();
    configureCommitLink(link as unknown as HTMLAnchorElement, "not-a-commit");
    expect(link.hidden).toBe(true);
    expect(link.href).toBe("");
    expect(link.textContent).toBe("");
  });

  it("formats commit urls and short hashes", () => {
    expect(shortCommit("abcdef0123456789")).toBe("abcdef0");
    expect(commitUrl("abcdef0123456789")).toBe("https://github.com/nostrocket/rocketshell/commit/abcdef0123456789");
  });
});