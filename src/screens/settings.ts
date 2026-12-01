// Settings screen: the default input language (English or Hindi), saved in
// localStorage. It only sets the `lang` attribute on the Home text box so the
// phone keyboard starts in the right language — the app's UI stays English.

import { el } from "../dom";
import { screen, card, linkCard } from "../components";
import { getInputLanguage, setInputLanguage, type InputLanguage } from "../prefs";
import type { ScreenContext } from "../nav";

const CHOICES: { value: InputLanguage; label: string }[] = [
  { value: "en-IN", label: "English" },
  { value: "hi-IN", label: "Hindi" },
];

export async function render(ctx: ScreenContext): Promise<HTMLElement> {
  const current = getInputLanguage();

  const options = CHOICES.map((choice) => {
    const button = el("button", {
      class: `choice${choice.value === current ? " choice-active" : ""}`,
      type: "button",
      text: choice.label,
      attrs: choice.value === current ? { "aria-pressed": "true" } : { "aria-pressed": "false" },
    });
    button.addEventListener("click", () => {
      setInputLanguage(choice.value);
      ctx.reload();
    });
    return button;
  });

  const languageCard = card([
    el("h3", { class: "card-title", text: "Default input language" }),
    el("p", {
      class: "note",
      text: "Sets the keyboard language for the Home text box. The app stays in English.",
    }),
    el("div", { class: "choice-row" }, options),
  ]);

  const historyCard = linkCard(
    "Activity history",
    "Every change to orders, payments, purchases, recipes, hamper types, expenses and ingredients",
    () => ctx.navigate("history"),
  );

  return screen("Settings", [languageCard, historyCard]);
}
