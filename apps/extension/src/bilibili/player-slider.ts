export function createPlayerSlider(className: string, label: string): HTMLInputElement {
  const slider = document.createElement("input");
  slider.type = "range";
  slider.className = className;
  slider.min = "0";
  slider.max = "1";
  slider.step = "any";
  slider.setAttribute("aria-label", label);
  return slider;
}

export function updatePlayerSlider(slider: HTMLInputElement, position: number, valueText: string): void {
  if (slider.valueAsNumber !== position) {
    slider.valueAsNumber = position;
  }
  slider.style.setProperty("--slider-progress", `${position * 100}%`);
  slider.setAttribute("aria-valuetext", valueText);
}

export function playerSliderArrowStep(key: string): number {
  if (key === "ArrowRight" || key === "ArrowUp") return 1;
  if (key === "ArrowLeft" || key === "ArrowDown") return -1;
  return 0;
}
