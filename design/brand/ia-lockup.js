/**
 * Shared Intelligence Armory lockup.
 * The app imports this file. The site build copies it to site/static/ia-lockup.js.
 * "ARMORY" is forced to the rendered width of "intelligence" after fonts load,
 * so the two lines match even when the font falls back.
 */
const STYLE = `
:host {
  display: inline-flex;
  align-items: center;
  color: #f4efe6;
  font-family: "Segoe UI", "Avenir Next", "Helvetica Neue", sans-serif;
  line-height: 1;
}
:host([layout="stack"]) {
  flex-direction: column;
  gap: 12px;
  width: 100%;
}
:host([layout="row"]) {
  flex-direction: row;
  gap: 10px;
  min-width: 0;
}
img {
  display: block;
  object-fit: cover;
  object-position: center;
  border-radius: 12px;
  background: #0d0c0a;
  flex: none;
}
:host([layout="stack"]) img { width: 112px; height: 112px; }
:host([layout="row"]) img { width: 68px; height: 68px; }
svg { display: block; overflow: visible; }
:host([layout="row"]) svg { height: 64px; width: auto; }
text { font-family: inherit; }
.intel { font-weight: 400; fill: #f4efe6; }
.armory { font-weight: 700; fill: #ca9348; }
@media (max-width: 700px) {
  :host([layout="row"]) img { width: 40px; height: 40px; }
  :host([layout="row"]) svg { height: 36px; }
}
`;

class IaLockup extends HTMLElement {
  constructor() {
    super();
    this._root = this.attachShadow({ mode: "open" });
  }

  connectedCallback() {
    const layout = this.getAttribute("layout") === "row" ? "row" : "stack";
    const logo = this.getAttribute("logo") || "/logo.png?v=428bbdb2";
    const intelSize = layout === "stack" ? 15 : 13;
    const armorySize = layout === "stack" ? 20 : 16;
    const intelY = intelSize;
    const armoryY = intelSize + armorySize + 2;
    const height = armoryY + 4;

    this._root.innerHTML = "";
    const style = document.createElement("style");
    style.textContent = STYLE;
    const img = document.createElement("img");
    img.src = logo;
    img.alt = "";
    img.width = layout === "stack" ? 112 : 68;
    img.height = img.width;

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "intelligence ARMORY");
    const intel = document.createElementNS("http://www.w3.org/2000/svg", "text");
    intel.setAttribute("class", "intel");
    intel.setAttribute("x", "0");
    intel.setAttribute("y", String(intelY));
    intel.setAttribute("font-size", String(intelSize));
    intel.setAttribute("font-weight", "400");
    intel.textContent = "intelligence";
    const armory = document.createElementNS("http://www.w3.org/2000/svg", "text");
    armory.setAttribute("class", "armory");
    armory.setAttribute("x", "0");
    armory.setAttribute("y", String(armoryY));
    armory.setAttribute("font-size", String(armorySize));
    armory.setAttribute("font-weight", "700");
    armory.textContent = "ARMORY";
    svg.append(intel, armory);
    this._root.append(style, img, svg);

    const fit = () => {
      const width = intel.getComputedTextLength();
      if (!width) return;
      armory.setAttribute("textLength", String(width));
      armory.setAttribute("lengthAdjust", "spacingAndGlyphs");
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
      if (layout === "stack") {
        svg.setAttribute("width", "112");
        svg.setAttribute("height", String((height / width) * 112));
      } else {
        svg.removeAttribute("width");
        svg.removeAttribute("height");
      }
    };
    fit();
    requestAnimationFrame(fit);
    if (document.fonts?.ready) document.fonts.ready.then(fit);
  }
}

if (!customElements.get("ia-lockup")) customElements.define("ia-lockup", IaLockup);

function mountSiteLockup() {
  const title = document.querySelector("a.site-title");
  if (!title || title.querySelector("ia-lockup")) return;
  const logo = title.querySelector("img.site-logo");
  const lockup = document.createElement("ia-lockup");
  lockup.setAttribute("layout", "row");
  lockup.setAttribute("logo", logo?.getAttribute("src") || "/logo.png?v=428bbdb2");
  title.prepend(lockup);
  title.setAttribute("data-lockup", "");
  for (const node of title.querySelectorAll(".site-logo, .site-brand-copy")) node.setAttribute("hidden", "");
}

if (document.querySelector("a.site-title")) {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountSiteLockup);
  else mountSiteLockup();
}
