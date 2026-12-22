/** Simple shows three places. Advanced shows every screen. Same drive, same files, same downloads. */
export type Mode = "simple" | "advanced";

const KEY = "ia-mode";

function saved(): Mode {
  try {
    return localStorage.getItem(KEY) === "advanced" ? "advanced" : "simple";
  } catch {
    return "simple";
  }
}

export const view = $state<{ mode: Mode }>({ mode: saved() });

export function setMode(mode: Mode): void {
  view.mode = mode;
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    // Private windows may refuse. The choice still holds until the page closes.
  }
}
