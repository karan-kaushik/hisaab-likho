import "./style.css";
import { addOrder, allOrders, type Order } from "./db";
import { parseOrder } from "./parse";

// Register the service worker so the app shell opens offline.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((error) => {
      console.error("Service worker registration failed", error);
    });
  });
}

const app = document.querySelector<HTMLDivElement>("#app")!;

app.innerHTML = `
  <main class="page">
    <header class="header">
      <h1 class="title">Hisaab Likho</h1>
    </header>

    <section class="entry-card">
      <label class="field-label" for="entry">Type or speak</label>
      <textarea
        id="entry"
        class="entry"
        lang="hi-IN"
        rows="3"
        placeholder="Priya, 2 hampers, 1500"
      ></textarea>
      <p class="note">Tap the keyboard mic to speak in Hindi or English</p>
      <button id="save" class="save-btn" type="button">Save</button>
    </section>

    <section class="list-card">
      <h2 class="list-title">Saved orders</h2>
      <p id="status" class="status" role="status"></p>
      <ul id="orders" class="orders"></ul>
    </section>
  </main>
`;

const entry = document.querySelector<HTMLTextAreaElement>("#entry")!;
const saveBtn = document.querySelector<HTMLButtonElement>("#save")!;
const ordersList = document.querySelector<HTMLUListElement>("#orders")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;

function formatAmount(amount: number | null): string {
  return amount === null ? "—" : `₹${amount}`;
}

function formatQuantity(quantity: number | null): string {
  return quantity === null ? "—" : String(quantity);
}

// Build each list row with textContent so saved text is never treated as HTML.
function renderOrders(orders: Order[]): void {
  ordersList.replaceChildren();

  if (orders.length === 0) {
    status.textContent = "No orders saved yet.";
    return;
  }
  status.textContent = "";

  for (const order of orders) {
    const item = document.createElement("li");
    item.className = "order";

    const customer = document.createElement("span");
    customer.className = "order-customer";
    customer.textContent = order.customer || "Unknown";

    const detail = document.createElement("span");
    detail.className = "order-detail";
    detail.textContent = `Qty: ${formatQuantity(order.quantity)}  ·  Amount: ${formatAmount(order.amount)}`;

    const original = document.createElement("span");
    original.className = "order-text";
    original.textContent = order.text;

    item.append(customer, detail, original);
    ordersList.append(item);
  }
}

async function refresh(): Promise<void> {
  renderOrders(await allOrders());
}

async function save(): Promise<void> {
  const text = entry.value.trim();
  if (!text) {
    status.textContent = "Please type or speak something first.";
    return;
  }

  const parsed = parseOrder(text);
  await addOrder({ ...parsed, text, createdAt: Date.now() });

  entry.value = "";
  entry.focus();
  await refresh();
}

saveBtn.addEventListener("click", () => {
  void save();
});

// Show the saved list on load so a reload proves the data survived.
void refresh();
