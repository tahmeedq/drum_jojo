// Pasted section notes from bandmates: split at [HEADING] lines and offered
// to the sections they name. Their words are never rewritten, so a body is
// returned as pasted apart from blank lines at either end.

const HEADING = /^\s*\[(.*)\]\s*$/;
const blank = (line) => !line.trim();

function trimBlankLines(lines) {
  let a = 0, b = lines.length;
  while (a < b && blank(lines[a])) a++;
  while (b > a && blank(lines[b - 1])) b--;
  return lines.slice(a, b).join("\n");
}

export function parseNotes(text) {
  const out = [];
  let cur = { heading: "", lines: [] };
  const flush = () => {
    const body = trimBlankLines(cur.lines);
    if (cur.heading || body) out.push({ heading: cur.heading, body });
  };
  for (const line of text.split("\n")) {
    const m = line.match(HEADING);
    if (!m) { cur.lines.push(line); continue; }
    flush();
    cur = { heading: m[1].trim(), lines: [] };
  }
  flush();
  return out;
}

// True when `word` appears in `name` other than as the tail of a "pre-"
// compound, so "Chorus" notes skip the pre-chorus.
function hasWord(name, word, allowPre) {
  for (let i = name.indexOf(word); i >= 0; i = name.indexOf(word, i + 1)) {
    if (allowPre || !/pre[- ]?$/.test(name.slice(0, i))) return true;
  }
  return false;
}

export function matchSections(heading, sectionNames) {
  const h = heading.toLowerCase();
  const words = h.split("/").map((w) => w.trim()).filter(Boolean);
  const allowPre = h.includes("pre");
  return sectionNames.filter((name) => words.some((w) => hasWord(name.toLowerCase(), w, allowPre)));
}
