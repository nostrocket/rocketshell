import { describe, expect, it } from "vitest";
import { diffWordSegments, parsePatchDiff } from "../domain/diff";
import { diffDisplayRows, diffFileViews, diffStatusLabel } from "./diff-view";

const mixedDiff = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1 +1 @@",
  "-const y = 2;",
  "+const y = 3;",
  "diff --git a/img.png b/img.png",
  "Binary files a/img.png and b/img.png differ",
  "diff --git a/new.txt b/new.txt",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/new.txt",
  "@@ -0,0 +1 @@",
  "+hello",
  "diff --git a/old.txt b/old.txt",
  "deleted file mode 100644",
  "--- a/old.txt",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-gone",
  "diff --git a/from.txt b/to.txt",
  "similarity index 90%",
  "rename from from.txt",
  "rename to to.txt"
].join("\n");

describe("diffFileViews", () => {
  it("derives per-file status labels, stats, binary flags, and display rows", () => {
    const views = diffFileViews(parsePatchDiff(mixedDiff));
    expect(views.map((file) => [file.displayName, file.status, file.statusLabel])).toEqual([
      ["src/a.ts", "modified", "Modified"],
      ["img.png", "binary", "Binary"],
      ["new.txt", "added", "Added"],
      ["old.txt", "deleted", "Deleted"],
      ["from.txt → to.txt", "renamed", "Renamed"]
    ]);
    expect(views[0]!.additions).toBe(1);
    expect(views[0]!.deletions).toBe(1);
    expect(views[1]!.binary).toBe(true);
    const rows = views[0]!.hunks[0]!.rows;
    expect(rows.map((display) => display.row)).toEqual([
      { kind: "del", text: "const y = 2;", oldLine: 1 },
      { kind: "add", text: "const y = 3;", newLine: 1 }
    ]);
    expect(rows[0]!.segments?.some((segment) => segment.changed && segment.text.includes("2"))).toBe(true);
    expect(rows[1]!.segments?.some((segment) => segment.changed && segment.text.includes("3"))).toBe(true);
  });

  it("returns an empty list for empty summaries and labels all statuses", () => {
    expect(diffFileViews(parsePatchDiff(""))).toEqual([]);
    expect(diffStatusLabel("modified")).toBe("Modified");
    expect(diffStatusLabel("added")).toBe("Added");
    expect(diffStatusLabel("deleted")).toBe("Deleted");
    expect(diffStatusLabel("renamed")).toBe("Renamed");
    expect(diffStatusLabel("binary")).toBe("Binary");
  });
});

describe("diffDisplayRows", () => {
  it("keeps unpaired lines without word segments", () => {
    const summary = parsePatchDiff([
      "diff --git a/x.txt b/x.txt",
      "--- a/x.txt",
      "+++ b/x.txt",
      "@@ -1,2 +1,2 @@",
      "-one",
      "-two",
      "+ONE"
    ].join("\n"));
    const hunk = summary.files[0]!.hunks[0]!;
    const display = diffDisplayRows(hunk);
    expect(display).toHaveLength(3);
    expect(display[0]!.segments).toBeDefined();
    expect(display[1]!.segments).toBeUndefined();
    const wordDiff = diffWordSegments("alpha beta", "alpha gamma beta");
    expect(wordDiff?.after.some((segment) => segment.changed && segment.text.includes("gamma"))).toBe(true);
    expect(wordDiff?.before.every((segment) => !segment.changed)).toBe(true);
  });
});
