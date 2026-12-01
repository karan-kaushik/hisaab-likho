// The bottom navigation bar and the routing contract the screens share.

import { el } from "./dom";

// The Hisaab tab opens the hub; Reports, Raw materials and Recipes are its
// sections, reached from the hub and each with a back button.
export type Route =
  | "home"
  | "orders"
  | "pending"
  | "payments"
  | "hisaab"
  | "reports"
  | "materials"
  | "recipes"
  | "settings"
  | "history";

export const ROUTES: Route[] = [
  "home",
  "orders",
  "pending",
  "payments",
  "hisaab",
  "reports",
  "materials",
  "recipes",
  "settings",
  "history",
];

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
  { route: "hisaab", label: "Hisaab", icon: "▤" },
  { route: "settings", label: "Settings", icon: "⚙" },
];

/** The bottom-nav tab a route belongs to (sections light up their hub's tab). */
export function tabOf(route: Route): Route {
  if (route === "reports" || route === "materials" || route === "recipes") return "hisaab";
  if (route === "history") return "settings";
  return route;
}

// What every screen render function receives.
export interface ScreenContext {
  // Re-render the current screen (after a save / mark-delivered mutation).
  reload: () => void;
  // Switch to another screen.
  navigate: (route: Route) => void;
}

/** Build the bottom navigation bar, highlighting the active route. */
export function renderNav(active: Route, navigate: (route: Route) => void): HTMLElement {
  const current = tabOf(active);
  const buttons = TABS.map((tab) => {
    const isCurrent = tab.route === current;
    const button = el("button", {
      class: `nav-btn${isCurrent ? " nav-btn-active" : ""}`,
      type: "button",
      attrs: { "aria-label": tab.label, ...(isCurrent ? { "aria-current": "page" } : {}) },
    }, [
      el("span", { class: "nav-icon", text: tab.icon, attrs: { "aria-hidden": "true" } }),
      el("span", { class: "nav-label", text: tab.label }),
    ]);
    button.addEventListener("click", () => navigate(tab.route));
    return button;
  });

  return el("nav", { class: "bottom-nav", attrs: { "aria-label": "Main" } }, buttons);
}
