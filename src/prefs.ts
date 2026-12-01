// The one stored user preference: the default input language for the Home text
// box. English or Hindi only — this just picks the `lang` attribute the phone
// keyboard reads. The app's own UI is always English. Saved in localStorage so
// it survives reloads.

export type InputLanguage = "en-IN" | "hi-IN";

const KEY = "hisaab.inputLanguage";

/** The saved input language. Defaults to Hindi (the app's voice-first case). */
export function getInputLanguage(): InputLanguage {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "en-IN" || saved === "hi-IN") return saved;
  } catch {
    // localStorage can be unavailable (private mode) — fall back to the default.
  }
  return "hi-IN";
}

/** Save the chosen input language. */
export function setInputLanguage(lang: InputLanguage): void {
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    // Ignore: the choice just won't persist this session.
  }
}

/** The English label for a language choice. */
export function languageLabel(lang: InputLanguage): string {
  return lang === "hi-IN" ? "Hindi" : "English";
}
