import { describe, expect, it } from "vitest";
import {
  DEFAULT_DIFF_LIMITS,
  MAX_WORD_DIFF_CHARS,
  MAX_WORD_DIFF_TOKENS,
  compareDiffSummaries,
  diffHunkRows,
  diffStatText,
  diffWordSegments,
  parsePatchDiff
} from "./diff";

const multiFileDiff = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,2 +1,2 @@",
  " const x = 1;",
  "-const y = 2;",
  "+const y = 3;",
  "diff --git a/img.png b/img.png",
  "Binary files a/img.png and b/img.png differ",
  "diff --git a/new.txt b/new.txt",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/new.txt",
  "@@ -0,0 +1,2 @@",
  "+hello",
  "+world"
].join("\n");

describe("parsePatchDiff", () => {
  it("parses multiple files, stats, and binary markers", () => {
    const summary = parsePatchDiff(multiFileDiff);
    expect(summary.fileCount).toBe(3);
    expect(summary.files.map((file) => file.displayName)).toEqual(["src/a.ts", "img.png", "new.txt"]);
    expect(summary.files[0]?.hunks[0]?.lines.map((line) => line.kind)).toEqual(["context", "del", "add"]);
    expect(summary.additions).toBe(3);
    expect(summary.deletions).toBe(1);
    expect(summary.binaryFiles).toBe(1);
    expect(summary.files[1]?.binary).toBe(true);
    expect(summary.files[2]?.oldPath).toBeUndefined();
    expect(summary.files[2]?.newPath).toBe("new.txt");
    expect(summary.truncated).toBe(false);
    expect(diffStatText(summary)).toBe("3 files changed · +3 · -1 · 1 binary");
  });

  it("splits plain multi-file unified diffs without diff --git headers", () => {
    const plain = [
      "--- a/one.txt",
      "+++ b/one.txt",
      "@@ -1 +1 @@",
      "-one",
      "+ONE",
      "--- a/two.txt",
      "+++ b/two.txt",
      "@@ -1 +1 @@",
      "-two",
      "+TWO"
    ].join("\n");
    const summary = parsePatchDiff(plain);
    expect(summary.fileCount).toBe(2);
    expect(summary.files.map((file) => file.displayName)).toEqual(["one.txt", "two.txt"]);
    expect(summary.files[1]?.hunks[0]?.lines).toEqual([
      { kind: "del", text: "two" },
      { kind: "add", text: "TWO" }
    ]);
  });

  it("caps files, lines, hunks, and input size with warnings", () => {
    const manyFiles = Array.from({ length: 4 }, (_, index) => [
      `diff --git a/f${index}.txt b/f${index}.txt`,
      `--- a/f${index}.txt`,
      `+++ b/f${index}.txt`,
      "@@ -1 +1 @@",
      "-a",
      "+b"
    ].join("\n")).join("\n");
    const fileCapped = parsePatchDiff(manyFiles, { maxFiles: 2 });
    expect(fileCapped.fileCount).toBe(2);
    expect(fileCapped.truncated).toBe(true);
    expect(fileCapped.warnings.some((warning) => warning.includes("file count capped"))).toBe(true);

    const longFile = [
      "diff --git a/big.txt b/big.txt",
      "--- a/big.txt",
      "+++ b/big.txt",
      "@@ -1,10 +1,10 @@",
      ...Array.from({ length: 10 }, (_, index) => `+line ${index}`)
    ].join("\n");
    const lineCapped = parsePatchDiff(longFile, { maxLinesPerFile: 3 });
    expect(lineCapped.storedLineCount).toBe(3);
    expect(lineCapped.truncated).toBe(true);
    const storedLines = lineCapped.files[0]?.hunks[0]?.lines ?? [];
    expect(storedLines[storedLines.length - 1]?.kind).toBe("truncated");

    const inputCapped = parsePatchDiff(longFile, { maxInputChars: 40 });
    expect(inputCapped.truncated).toBe(true);
    expect(inputCapped.warnings.some((warning) => warning.includes("character limit"))).toBe(true);
  });

  it("handles empty and malformed input without throwing", () => {
    expect(parsePatchDiff("")).toMatchObject({ fileCount: 0, additions: 0, deletions: 0, truncated: false });
    const malformed = parsePatchDiff("not a diff at all");
    expect(malformed.fileCount).toBe(0);
    expect(malformed.warnings.some((warning) => warning.includes("No unified diff"))).toBe(true);
    const badHunk = parsePatchDiff(["diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ nonsense @@"].join("\n"));
    expect(badHunk.files[0]?.hunks).toEqual([]);
    expect(badHunk.warnings.some((warning) => warning.includes("malformed hunk header"))).toBe(true);
    expect(DEFAULT_DIFF_LIMITS.maxFiles).toBe(50);
  });

  it("classifies added, deleted, renamed, binary, and modified file statuses", () => {
    const summary = parsePatchDiff(multiFileDiff);
    expect(summary.files.map((file) => file.status)).toEqual(["modified", "binary", "added"]);
    const extra = parsePatchDiff([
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
    ].join("\n"));
    expect(extra.files.map((file) => file.status)).toEqual(["deleted", "renamed"]);
  });
});

describe("diff view helpers", () => {
  it("assigns old and new line numbers to hunk rows", () => {
    const summary = parsePatchDiff([
      "diff --git a/f.txt b/f.txt",
      "--- a/f.txt",
      "+++ b/f.txt",
      "@@ -5,2 +10,2 @@",
      " ctx",
      "-old",
      "+new"
    ].join("\n"));
    const rows = diffHunkRows(summary.files[0]!.hunks[0]!);
    expect(rows).toEqual([
      { kind: "context", text: "ctx", oldLine: 5, newLine: 10 },
      { kind: "del", text: "old", oldLine: 6 },
      { kind: "add", text: "new", newLine: 11 }
    ]);
  });

  it("computes bounded word diffs and falls back for identical or oversized lines", () => {
    expect(diffWordSegments("same", "same")).toBeUndefined();
    const wordDiff = diffWordSegments("const y = 2;", "const y = 3;");
    expect(wordDiff?.before.some((segment) => segment.changed && segment.text.includes("2"))).toBe(true);
    expect(wordDiff?.after.some((segment) => segment.changed && segment.text.includes("3"))).toBe(true);
    for (const segments of [wordDiff!.before, wordDiff!.after]) {
      for (let i = 1; i < segments.length; i += 1) {
        expect(segments[i]!.changed).not.toBe(segments[i - 1]!.changed);
      }
    }
    expect(diffWordSegments("a".repeat(MAX_WORD_DIFF_CHARS + 1), "b")).toBeUndefined();
    const manyTokens = Array.from({ length: MAX_WORD_DIFF_TOKENS }, () => "a").join(" ");
    expect(diffWordSegments(manyTokens, `${manyTokens} z`)).toBeUndefined();
  });

  it("compares parsed summaries by added, removed, and changed files", () => {
    const previous = parsePatchDiff([
      "diff --git a/keep.txt b/keep.txt",
      "--- a/keep.txt",
      "+++ b/keep.txt",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "diff --git a/gone.txt b/gone.txt",
      "--- a/gone.txt",
      "+++ b/gone.txt",
      "@@ -1 +1 @@",
      "-gone",
      "+still"
    ].join("\n"));
    const next = parsePatchDiff([
      "diff --git a/keep.txt b/keep.txt",
      "--- a/keep.txt",
      "+++ b/keep.txt",
      "@@ -1,2 +1,2 @@",
      "-old",
      "-extra",
      "+new",
      "+added",
      "diff --git a/added.txt b/added.txt",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/added.txt",
      "@@ -0,0 +1 @@",
      "+fresh"
    ].join("\n"));
    const comparison = compareDiffSummaries(previous, next);
    expect(comparison.addedFiles).toEqual(["added.txt"]);
    expect(comparison.removedFiles).toEqual(["gone.txt"]);
    expect(comparison.changedFiles).toEqual([{ file: "keep.txt", additionsDelta: 1, deletionsDelta: 1 }]);
    expect(comparison.additionsDelta).toBe(1);
    expect(comparison.deletionsDelta).toBe(0);
  });
});
