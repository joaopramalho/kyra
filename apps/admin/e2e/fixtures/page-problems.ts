import type { Page } from "@playwright/test";

/** What a person would trip over on the page as it stands: unnamed controls, cut-off or faint text, tiny touch targets. */
export async function pageProblems(page: Page, touch: boolean): Promise<string[]> {
  // Colours are only right once fades have finished. Spinners never do, so they don't count.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity).map((animation) => animation.finished.catch(() => undefined))));
  return page.evaluate((checkTouch) => {
    const problems = new Set<string>();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const paint = canvas.getContext("2d", { willReadFrequently: true })!;
    const rgba = (color: string): [number, number, number, number] => {
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = "#000";
      paint.fillStyle = color;
      paint.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = paint.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top: [number, number, number, number], under: [number, number, number]) => [0, 1, 2].map((index) => top[index]! * top[3] + under[index]! * (1 - top[3])) as [number, number, number];
    const luminance = (color: number[]) => color.map((value) => value / 255).map((value) => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
    const describe = (element: Element) => `<${element.tagName.toLowerCase()}> "${(element.textContent || element.getAttribute("aria-label") || element.id).trim().replace(/\s+/g, " ").slice(0, 50)}"`;
    const visible = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 1 && box.height > 1 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !element.closest("[aria-hidden=true], .sr-only, [inert]");
    };

    for (const element of document.querySelectorAll<HTMLElement>("a[href], button, input:not([type=hidden]), select, textarea, [role=switch], [role=checkbox]")) {
      if (!visible(element)) continue;
      const labelled = element.getAttribute("aria-labelledby")?.split(" ").some((id) => document.getElementById(id)?.textContent?.trim());
      const label = "labels" in element ? [...(element as HTMLInputElement).labels ?? []].some((item) => item.textContent?.trim()) : false;
      const isField = element.matches("input, select, textarea");
      if (!element.getAttribute("aria-label")?.trim() && !labelled && !label && !(isField ? element.title : element.textContent?.trim() || element.querySelector("img[alt]:not([alt=''])"))) problems.add(`no name: ${element.outerHTML.slice(0, 140)}`);
      if (checkTouch && !element.matches("p a, li a, dd a, span a") && !element.closest("label")) {
        const box = element.getBoundingClientRect();
        // Some controls extend their touch area with a pseudo-element.
        const grown = getComputedStyle(element, "::before").position === "absolute" || getComputedStyle(element, "::after").position === "absolute";
        if (!grown && (box.height < 32 || box.width < 32)) problems.add(`small target ${Math.round(box.width)}x${Math.round(box.height)}: ${describe(element)}`);
      }
    }

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const element = walker.currentNode.parentElement;
      if (!element || !walker.currentNode.textContent?.trim() || element.closest("script, style, option, svg, :disabled, [aria-disabled=true], [data-disabled]") || !visible(element)) continue;
      const style = getComputedStyle(element);
      const cut = (style.overflowX === "hidden" || style.overflowX === "clip") && element.scrollWidth > element.clientWidth + 1 && style.textOverflow !== "ellipsis" && style.webkitLineClamp === "none";
      if (cut) problems.add(`cut off: ${describe(element)}`);
      if (Number.parseFloat(style.fontSize) < 12) problems.add(`text ${style.fontSize}: ${describe(element)}`);

      const layers: Array<[number, number, number, number]> = [];
      let flat = true;
      for (let node: Element | null = element; node; node = node.parentElement) {
        const nodeStyle = getComputedStyle(node);
        if (nodeStyle.backgroundImage !== "none") { flat = false; break; }
        const background = rgba(nodeStyle.backgroundColor);
        if (background[3] > 0) layers.push(background);
        if (background[3] === 1) break;
      }
      if (!flat) continue;
      const base = layers.reverse().reduce<[number, number, number]>((under, layer) => over(layer, under), [255, 255, 255]);
      const text = over(rgba(style.color), base);
      const [light, dark] = [luminance(text), luminance(base)].sort((a, b) => b - a) as [number, number];
      const ratio = (light + 0.05) / (dark + 0.05);
      const large = Number.parseFloat(style.fontSize) >= 24 || (Number.parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5) - 0.05) problems.add(`contrast ${ratio.toFixed(1)}: ${describe(element)}`);
    }

    const ids = [...document.querySelectorAll("[id]")].map((element) => element.id);
    for (const id of new Set(ids.filter((id, index) => ids.indexOf(id) !== index))) problems.add(`id used twice: ${id}`);
    const headings = document.querySelectorAll("h1").length;
    if (headings !== 1) problems.add(`${headings} main headings`);
    const landmarks = document.querySelectorAll("main").length;
    if (landmarks !== 1) problems.add(`${landmarks} main landmarks`);
    return [...problems];
  }, touch);
}
