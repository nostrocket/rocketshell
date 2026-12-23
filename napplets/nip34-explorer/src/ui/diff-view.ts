import {
  diffHunkRows,
  diffWordSegments,
  type DiffFileStatus,
  type DiffHunk,
  type DiffHunkRow,
  type DiffSummary,
  type DiffWordSegment
} from "../domain/diff";

export interface DiffDisplayRow {
  row: DiffHunkRow;
  segments?: DiffWordSegment[];
}

export interface DiffHunkView {
  header: string;
  truncated: boolean;
  rows: DiffDisplayRow[];
}

export interface DiffFileView {
  index: number;
  displayName: string;
  status: DiffFileStatus;
  statusLabel: string;
  additions: number;
  deletions: number;
  binary: boolean;
  truncated: boolean;
  hunks: DiffHunkView[];
}

export function diffStatusLabel(status: DiffFileStatus): string {
  if (status === "added") return "Added";
  if (status === "deleted") return "Deleted";
  if (status === "renamed") return "Renamed";
  if (status === "binary") return "Binary";
  return "Modified";
}

/** Group hunk rows for display, pairing deleted/added lines for bounded word emphasis. */
export function diffDisplayRows(hunk: DiffHunk): DiffDisplayRow[] {
  const rows = diffHunkRows(hunk);
  const display: DiffDisplayRow[] = rows.map((row) => ({ row }));
  let index = 0;
  while (index < rows.length) {
    if (rows[index]!.kind !== "del") {
      index += 1;
      continue;
    }
    let delEnd = index;
    while (delEnd < rows.length && rows[delEnd]!.kind === "del") delEnd += 1;
    let addEnd = delEnd;
    while (addEnd < rows.length && rows[addEnd]!.kind === "add") addEnd += 1;
    const pairs = Math.min(delEnd - index, addEnd - delEnd);
    for (let pair = 0; pair < pairs; pair += 1) {
      const delRow = rows[index + pair]!;
      const addRow = rows[delEnd + pair]!;
      const wordDiff = diffWordSegments(delRow.text, addRow.text);
      if (wordDiff) {
        display[index + pair] = { row: delRow, segments: wordDiff.before };
        display[delEnd + pair] = { row: addRow, segments: wordDiff.after };
      }
    }
    index = addEnd > delEnd ? addEnd : delEnd;
  }
  return display;
}

/** Per-file view model used by the reviewable diff viewer. */
export function diffFileViews(summary: DiffSummary): DiffFileView[] {
  return summary.files.map((file, index) => ({
    index,
    displayName: file.displayName || "(unknown file)",
    status: file.status,
    statusLabel: diffStatusLabel(file.status),
    additions: file.additions,
    deletions: file.deletions,
    binary: file.binary,
    truncated: file.truncated,
    hunks: file.hunks.map((hunk) => ({
      header: hunk.header,
      truncated: hunk.truncated,
      rows: diffDisplayRows(hunk)
    }))
  }));
}
