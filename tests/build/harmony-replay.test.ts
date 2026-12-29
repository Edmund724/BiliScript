import { expect, it } from "vitest";
import { prepareJsvmRegex } from "../../apps/harmony/replay/unicode-regex.mjs";

it("鸿蒙回放展开正则中的 Unicode 属性，保留汉字、数字、标点和孤立代理项的匹配行为", async () => {
  const source = [
    'const command = /^[\\p{L}\\p{N}_-]+$/u;',
    'const repeated = /^(\\p{Script=Han})\\1{2,}$/u;',
    'const trim = /^\\p{Cs}|\\p{Cs}$/gu;',
    'const digits = new RegExp("\\\\p{N}+", "u");',
    'const time = "1:23";',
    'const cue = new RegExp(`(?<=[\\\\s\\\\p{P}\\\\p{S}])${time}\\\\p{Letter}`, "u");',
    'return [command.test("中文_É-٣"), command.test("！"), repeated.test("𠀀𠀀𠀀"),',
    ' digits.test("３"), cue.test("💡1:23字"), cue.test("a1:23字"),',
    ' "\\udc01😀\\ud801".replace(trim, "")]'
  ].join("\n");
  const script = await prepareJsvmRegex(source);
  expect(script).not.toMatch(/\\[pP]\{/);
  expect(new Function(script)()).toEqual([true, false, true, true, true, false, "😀"]);
});

it("鸿蒙回放不重写普通文本或正则中转义的反斜杠", async () => {
  const source = String.raw`const label = "\\p{L}"; const escaped = /\\p\{L\}/u;`;
  expect(await prepareJsvmRegex(source)).toBe(source);
});
