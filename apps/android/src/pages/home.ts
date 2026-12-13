export function homePage(open: (input: string) => void, openSettings: () => void) {
  const element = document.createElement("section");
  element.className = "mobile-page";
  element.innerHTML = `
    <nav><h1>BiliScript</h1><button type="button">设置</button></nav>
    <form>
      <label for="video">B 站视频链接或编号</label>
      <input id="video" required type="text" autocapitalize="none" autocomplete="off"
        placeholder="粘贴链接、BV 号或 av 号" enterkeyhint="go">
      <button class="primary" type="submit">打开伴读</button>
    </form>`;
  element.querySelector("button")!.onclick = openSettings;
  const input = element.querySelector("input")!;
  element.querySelector("form")!.onsubmit = event => {
    event.preventDefault();
    const value = input.value.trim();
    if (value) open(value);
    else input.focus();
  };
  return { element };
}
