// The bottom navigation bar and the routing contract the screens share.

import { el } from "./dom";

export type Route = "home" | "orders" | "pending" | "payments" | "settings";

export const ROUTES: Route[] = ["home", "orders", "pending", "payments", "settings"];

interface Tab {
  route: Route;
  label: string;
  icon: string; // a simple glyph; labels carry the meaning
}

const TABS: Tab[] = [
  { route: "home", label: "Home", icon: "⌂" },
  { route: "orders", label: "Orders", icon: "☰" },
  { route: "pending", label: "Pending", icon: "◷" },
  { route: "payments", label: "Payments", icon: "₹" },
  { route: "settings", label: "Settings", icon: "⚙" },
];

// What every screen render function receives.
export interface ScreenContext {
  // Re-render the current screen (after a save / mark-delivered mutation).
  reload: () => void;
  // Switch to another screen.
  navigate: (route: Route) => void;
}

/** Build the bottom navigation bar, highlighting the active route. */
export function renderNav(active: Route, navigate: (route: Route) => void): HTMLElement {
  const buttons = TABS.map((tab) => {
    const button = el("button", {
      class: `nav-btn${tab.route === active ? " nav-btn-active" : ""}`,
      type: "button",
      attrs: { "aria-label": tab.label, ...(tab.route === active ? { "aria-current": "page" } : {}) },
    }, [
      el("span", { class: "nav-icon", text: tab.icon, attrs: { "aria-hidden": "true" } }),
      el("span", { class: "nav-label", text: tab.label }),
    ]);
    button.addEventListener("click", () => navigate(tab.route));
    return button;
  });

  return el("nav", { class: "bottom-nav", attrs: { "aria-label": "Main" } }, buttons);
}
