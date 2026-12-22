export interface DiffLine {
  kind: "add" | "del" | "context" | "meta" | "truncated";
  text: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
  truncated: boolean;
}

export interface DiffFile {
  oldPath?: string;
  newPath?: string;
  headers: DiffLine[];
  hunks: DiffHunk[];
  additions: number;
  deletions: number;
  binary: boolean;
  truncated: boolean;
  displayName: string;
}

export interface DiffSummary {
  files: DiffFile[];
  fileCount: number;
  additions: number;
  deletions: number;
  binaryFiles: number;
  storedLineCount: number;
  truncated: boolean;
  warnings: string[];
}

export interface DiffOptions {
  maxFiles?: number;
  maxLinesPerFile?: number;
  maxTotalLines?: number;
  maxHunksPerFile?: number;
  maxInputChars?: number;
}

export const DEFAULT_DIFF_LIMITS: Required<DiffOptions> = {
  maxFiles: 50,
  maxLinesPerFile: 300,
  maxTotalLines: 1200,
  maxHunksPerFile: 40,
  maxInputChars: 400_000
};

function stripDiffPrefix(path: string): string {
  const trimmed = path.replace(/\t.*$/, "").trim();
  if (trimmed === "/dev/null") return "";
  if (trimmed.startsWith("a/") || trimmed.startsWith("b/")) return trimmed.slice(2);
  return trimmed.replace(/^"(.*)"$/, "$1");
}

function parsePathLine(line: string): string {
  const rest = line.slice(4).trim();
  return stripDiffPrefix(rest);
}

function displayName(file: DiffFile): string {
  if (file.newPath && file.oldPath && file.newPath !== file.oldPath) return `${file.oldPath} → ${file.newPath}`;
  if (file.newPath) return file.newPath;
  if (file.oldPath) return file.oldPath;
  return "(unknown file)";
}

function parseHunkHeader(line: string): { oldStart: number; oldLines: number; newStart: number; newLines: number } | undefined {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
  if (!match) return undefined;
  return {
    oldStart: Number(match[1]),
    oldLines: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newLines: match[4] === undefined ? 1 : Number(match[4])
  };
}

/** Parse unified diff text into a bounded, structured summary. Never throws on malformed input. */
export function parsePatchDiff(content: string, options: DiffOptions = {}): DiffSummary {
  const limits = { ...DEFAULT_DIFF_LIMITS, ...options };
  const warnings: string[] = [];
  const files: DiffFile[] = [];
  let additions = 0;
  let deletions = 0;
  let binaryFiles = 0;
  let storedLineCount = 0;
  let truncated = false;
  if (typeof content !== "string" || content.length === 0) {
    return { files, fileCount: 0, additions: 0, deletions: 0, binaryFiles: 0, storedLineCount: 0, truncated: false, warnings };
  }
  let text = content;
  if (text.length > limits.maxInputChars) {
    text = text.slice(0, limits.maxInputChars);
    truncated = true;
    warnings.push("Diff input truncated at the character limit.");
  }
  const lines = text.split(/\r?\n/);
  let currentFile: DiffFile | undefined;
  let currentHunk: DiffHunk | undefined;

  const finalizeFile = (): void => {
    if (!currentFile) return;
    currentFile.displayName = displayName(currentFile);
    files.push(currentFile);
    currentFile = undefined;
    currentHunk = undefined;
  };

  const startFile = (): DiffFile | undefined => {
    const fileCount = files.length + (currentFile ? 1 : 0);
    if (fileCount >= limits.maxFiles) {
      truncated = true;
      warnings.push(`Diff file count capped at ${limits.maxFiles}.`);
      return undefined;
    }
    finalizeFile();
    const file: DiffFile = {
      headers: [],
      hunks: [],
      additions: 0,
      deletions: 0,
      binary: false,
      truncated: false,
      displayName: ""
    };
    currentFile = file;
    currentHunk = undefined;
    return file;
  };

  const remainingFileLines = (file: DiffFile): number =>
    Math.min(limits.maxLinesPerFile - file.hunks.reduce((sum, hunk) => sum + hunk.lines.filter((line) => line.kind !== "truncated").length, 0), limits.maxTotalLines - storedLineCount);

  const storeLine = (kind: DiffLine["kind"], textLine: string): void => {
    const file = currentFile;
    if (!file) return;
    const hunk = currentHunk;
    if (!hunk) return;
    if (hunk.truncated || remainingFileLines(file) <= 0) {
      if (!hunk.truncated) {
        hunk.truncated = true;
        hunk.lines.push({ kind: "truncated", text: "… diff display truncated …" });
        file.truncated = true;
        truncated = true;
      }
      return;
    }
    hunk.lines.push({ kind, text: textLine });
    storedLineCount += 1;
  };

  main: for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!;
    const nextLine = lines[lineIndex + 1];
    if (line.startsWith("--- ") && nextLine !== undefined && nextLine.startsWith("+++ ") && (!currentFile || currentFile.hunks.length > 0)) {
      const started = startFile();
      if (!started) break main;
    }
    if (line.startsWith("diff --git ")) {
      const file = startFile();
      if (!file) break main;
      const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      if (match) {
        file.oldPath = stripDiffPrefix(`a/${match[1]}`);
        file.newPath = stripDiffPrefix(`b/${match[2]}`);
      }
      file.headers.push({ kind: "meta", text: line });
      continue;
    }
    if (line.startsWith("--- ") && !currentHunk) {
      let file = currentFile;
      if (!file || file.hunks.length > 0) {
        const started = startFile();
        if (!started) break main;
        file = started;
      }
      if (line.slice(4).trim() === "/dev/null") delete file.oldPath;
      else {
        const parsed = parsePathLine(line);
        if (parsed) file.oldPath = parsed;
      }
      file.headers.push({ kind: "meta", text: line });
      continue;
    }
    if (line.startsWith("+++ ") && !currentHunk) {
      const file = currentFile;
      if (!file) continue;
      if (line.slice(4).trim() === "/dev/null") delete file.newPath;
      else {
        const parsed = parsePathLine(line);
        if (parsed) file.newPath = parsed;
      }
      file.headers.push({ kind: "meta", text: line });
      continue;
    }
    if (!currentFile) {
      if (line.startsWith("Binary files ") && line.endsWith(" differ")) {
        const file = startFile();
        if (!file) break main;
        file.binary = true;
        binaryFiles += 1;
        file.headers.push({ kind: "meta", text: line });
      }
      continue;
    }
    if (!currentHunk) {
      if (line.startsWith("@@ ")) {
        const header = parseHunkHeader(line);
        if (!header) {
          warnings.push("Ignored malformed hunk header.");
          continue;
        }
        if (currentFile.hunks.length >= limits.maxHunksPerFile) {
          currentFile.truncated = true;
          truncated = true;
          continue;
        }
        currentHunk = {
          header: line,
          oldStart: header.oldStart,
          oldLines: header.oldLines,
          newStart: header.newStart,
          newLines: header.newLines,
          lines: [],
          truncated: false
        };
        currentFile.hunks.push(currentHunk);
        continue;
      }
      if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch") || line.startsWith("Binary file ")) {
        currentFile.binary = true;
        binaryFiles += 1;
        currentFile.headers.push({ kind: "meta", text: line });
        continue;
      }
      if (line.startsWith("rename from ") || line.startsWith("rename to ") || line.startsWith("new file mode ") || line.startsWith("deleted file mode ") || line.startsWith("old mode ") || line.startsWith("new mode ") || line.startsWith("index ") || line.startsWith("similarity index ") || line.startsWith("copy from ") || line.startsWith("copy to ") || line.startsWith("--- ") || line.startsWith("+++ ")) {
        currentFile.headers.push({ kind: "meta", text: line });
        continue;
      }
      continue;
    }
    // Inside a hunk.
    if (line.startsWith("@@ ")) {
      const header = parseHunkHeader(line);
      if (!header) {
        warnings.push("Ignored malformed hunk header.");
        currentHunk = undefined;
        continue;
      }
      if (currentFile.hunks.length >= limits.maxHunksPerFile) {
        currentFile.truncated = true;
        truncated = true;
        currentHunk = undefined;
        continue;
      }
      currentHunk = {
        header: line,
        oldStart: header.oldStart,
        oldLines: header.oldLines,
        newStart: header.newStart,
        newLines: header.newLines,
        lines: [],
        truncated: false
      };
      currentFile.hunks.push(currentHunk);
      continue;
    }
    if (line.startsWith("diff --git ")) {
      // Handled at top of loop; unreachable because checked before hunk state.
      continue;
    }
    if (line.startsWith("+")) {
      if (!line.startsWith("+++ ")) {
        currentFile.additions += 1;
        additions += 1;
        storeLine("add", line.slice(1));
        continue;
      }
    }
    if (line.startsWith("-")) {
      if (!line.startsWith("--- ")) {
        currentFile.deletions += 1;
        deletions += 1;
        storeLine("del", line.slice(1));
        continue;
      }
    }
    if (line.startsWith(" ")) {
      storeLine("context", line.slice(1));
      continue;
    }
    if (line.startsWith("\\")) {
      storeLine("meta", line);
      continue;
    }
    if (line === "") {
      // Empty line in a hunk is a context line without the leading space in malformed patches.
      storeLine("context", "");
      continue;
    }
    // A new file header or binary marker can end a hunk.
    if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch") || line.startsWith("--- ") || line.startsWith("+++ ")) {
      currentHunk = undefined;
      currentFile.headers.push({ kind: "meta", text: line });
      continue;
    }
    // Unrecognized line inside hunk: record as meta without crashing.
    storeLine("meta", line);
  }
  finalizeFile();
  if (files.length === 0 && content.trim().length > 0) {
    warnings.push("No unified diff sections were found in the patch content.");
  }
  return {
    files,
    fileCount: files.length,
    additions,
    deletions,
    binaryFiles,
    storedLineCount,
    truncated,
    warnings: [...new Set(warnings)]
  };
}

export function diffStatText(summary: DiffSummary): string {
  const fileLabel = `${summary.fileCount} file${summary.fileCount === 1 ? "" : "s"}`;
  const parts = [`${fileLabel} changed`, `+${summary.additions}`, `-${summary.deletions}`];
  if (summary.binaryFiles > 0) parts.push(`${summary.binaryFiles} binary`);
  if (summary.truncated) parts.push("truncated");
  return parts.join(" · ");
}
