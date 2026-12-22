import { describe, expect, it } from "vitest";
import { DEFAULT_DIFF_LIMITS, diffStatText, parsePatchDiff } from "./diff";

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
});
