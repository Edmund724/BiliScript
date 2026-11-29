const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})/;

export function findFrontmatterEndLine(lines: readonly string[]): number {
  if (lines.length < 3 || lines[0]?.trim() !== "---") {
    return -1;
  }
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) {
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === "---" || trimmed === "...") {
      return i;
    }
  }
  return -1;
}

export function scanMarkdownBodyLines(
  lines: readonly string[],
  visitor: (line: string, index: number, inBody: boolean) => void
): void {
  const frontmatterEnd = findFrontmatterEndLine(lines);
  let activeFenceChar = "";
  let activeFenceLength = 0;

  for (const [index, line] of lines.entries()) {
    if (frontmatterEnd !== -1 && index <= frontmatterEnd) {
      visitor(line, index, false);
      continue;
    }

    if (activeFenceChar) {
      const closeMatch = line.match(FENCE_OPEN_RE);
      const closeFence = closeMatch?.[1];
      if (
        closeMatch &&
        closeFence &&
        closeFence[0] === activeFenceChar &&
        closeFence.length >= activeFenceLength &&
        line.slice(closeMatch[0].length).trim() === ""
      ) {
        activeFenceChar = "";
        activeFenceLength = 0;
      }
      visitor(line, index, false);
      continue;
    }

    const openMatch = line.match(FENCE_OPEN_RE);
    const openFence = openMatch?.[1];
    const openFenceChar = openFence?.[0];
    if (openFence && openFenceChar) {
      activeFenceChar = openFenceChar;
      activeFenceLength = openFence.length;
      visitor(line, index, false);
      continue;
    }

    visitor(line, index, true);
  }
}
