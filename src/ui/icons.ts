/** Button icons as SVG paths on a 12 px grid, so they sit centred where a font character would sit on its baseline. */
export type IconName = "expand" | "collapse" | "dismiss" | "pause" | "history" | "settings";

const PATHS: Record<IconName, string> = {
  expand: "M2.5 4.5 6 8l3.5-3.5",
  collapse: "M2.5 7.5 6 4l3.5 3.5",
  dismiss: "M3 3l6 6M9 3 3 9",
  pause: "M4.2 3v6M7.8 3v6",
  history: "M2.1 4.2A4.3 4.3 0 1 1 1.7 6.6M1.8 2.2v2.2H4M6 3.8V6l1.6 1",
  settings: "M1.5 3.5h5M9.5 3.5h1M1.5 8.5h1M5.5 8.5h5M9.5 3.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0ZM5.5 8.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z",
};

const SVG = "http://www.w3.org/2000/svg";

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "glyph");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}
