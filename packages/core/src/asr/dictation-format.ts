const PROTECTED = /(```[\s\S]*?```|`[^`\r\n]*`|(?:https?:\/\/|www\.|[a-z]:[\\/]|\.{1,2}\/|(?<!\w)\/|~\/|\\\\)[^\s，。！？；：（）“”《》、`]+|\b[\w.+-]+@[\w.-]+\.\w+\b)/gi;

function gap(left: string, right: string): string {
  if (/\p{Script=Han}$/u.test(left) && /^[A-Za-z0-9]/.test(right)) return " ";
  if (/(?:[A-Za-z0-9]|\d%)$/.test(left) && /^\p{Script=Han}/u.test(right)) return " ";
  return "";
}

function prose(text: string): string {
  return text
    .replace(/[ \t\u3000]+/g, " ")
    .replace(/ *([，。！？；：、（）“”《》]) */g, "$1")
    .replace(/\bbili script\b/gi, "BiliScript")
    .replace(/\b(?:a s r|o c r|t t s|l l m|g p t|a p i)\b/gi, letters => letters.replaceAll(" ", "").toUpperCase());
}

export function formatDictation(text: string, before: string, after: string): string {
  const chunks = text.split(PROTECTED).flatMap((part, index) =>
    index % 2 ? [part] : prose(part).split(/(\p{Script=Han}+)/u)
  );
  let previous = before;
  let result = "";
  for (const chunk of chunks) {
    if (!chunk) continue;
    result += gap(previous, chunk) + chunk;
    previous = chunk;
  }
  return result + gap(previous, after);
}
