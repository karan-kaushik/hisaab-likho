import "./style.css";
import { mount } from "./dom";
import { renderNav, ROUTES, type Route, type ScreenContext } from "./nav";
import { render as renderHome } from "./screens/home";
import { render as renderOrders } from "./screens/orders";
import { render as renderPending } from "./screens/pending";
import { render as renderPayments } from "./screens/payments";
import { render as renderHisaab } from "./screens/hisaab";
import { render as renderReports } from "./screens/reports";
import { render as renderMaterials } from "./screens/materials";
import { render as renderRecipes } from "./screens/recipes";
import { render as renderSettings } from "./screens/settings";
import { render as renderHistory } from "./screens/history";
import { demoEnabled, seedDemoData } from "./demo";

// Register the service worker so the app shell opens offline.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch((error) => {
      console.error("Service worker registration failed", error);
    });
  });
}

const RENDERERS: Record<Route, (ctx: ScreenContext) => Promise<HTMLElement>> = {
  home: renderHome,
  orders: renderOrders,
  pending: renderPending,
  payments: renderPayments,
  hisaab: renderHisaab,
  reports: renderReports,
  materials: renderMaterials,
  recipes: renderRecipes,
  settings: renderSettings,
  history: renderHistory,
};

const app = document.querySelector<HTMLDivElement>("#app")!;
const screenHost = document.createElement("main");
screenHost.className = "page";
const navHost = document.createElement("div");
app.replaceChildren(screenHost, navHost);

function routeFromHash(): Route {
  const hash = location.hash.replace(/^#\/?/, "");
  return ROUTES.includes(hash as Route) ? (hash as Route) : "home";
}

const ctx: ScreenContext = {
  reload: () => void renderCurrent(),
  navigate: (route) => {
    location.hash = `#/${route}`;
  },
};

async function renderCurrent(): Promise<void> {
  const route = routeFromHash();
  mount(navHost, renderNav(route, ctx.navigate));
  const screenEl = await RENDERERS[route](ctx);
  mount(screenHost, screenEl);
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", () => void renderCurrent());

async function start(): Promise<void> {
  if (demoEnabled()) {
    await seedDemoData();
  }
  await renderCurrent();
}

void start();
