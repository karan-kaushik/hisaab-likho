"""Single design-system module every screen imports.

Holds the colour tokens, radii, and font, and installs the shared <head>
(Google Fonts + base CSS) once. Call `theme.apply()` at the top of each page to
set the Quasar brand colours.
"""

from nicegui import ui

# --- Font -----------------------------------------------------------------
FONT_STACK = "'Mukta', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"

# --- Colours --------------------------------------------------------------
PAGE_BG = "#F5F6F8"
CARD_BG = "#FFFFFF"
TEXT_MAIN = "#16191D"
TEXT_SECONDARY = "#5B6470"
BORDER = "#DDE1E6"

TEAL = "#0E6B5A"          # money in, primary buttons
TEAL_TINT = "#E3F1ED"     # behind teal icons / badges
ORANGE = "#B4530A"        # money out, pending amounts
ORANGE_TINT = "#FBEBDD"   # behind orange icons / badges

STEEL = "#3C4B5A"         # season report profit card
STEEL_TINT = "#E8ECEF"    # muted track behind report bars

# Season-report bar colours, keyed by the calc breakdown keys. Revenue reads as
# money-in teal; the cost categories sit in the warm/muted family. Kept here so
# the Hisaab screen never hard-codes a colour (see CLAUDE.md).
REPORT_COLORS = {
    "revenue": TEAL,
    "material": ORANGE,
    "labor": "#C77D3A",
    "delivery": "#8A6F9E",
    "other": "#6B7683",
}
# Money-received-by-mode bar (all money-in, so teal shades).
MODE_COLORS = {
    "cash": TEAL,
    "upi": "#2E8C79",
    "bank": "#73B5A6",
}

# Kaccha Maal ingredient categories. Warm/earthy family so the raw-material
# screen stays on-brand without hard-coding colours in the page.
INGREDIENT_COLORS = {
    "dry_fruits": "#C77D3A",
    "chocolates": "#6B4A2B",
    "baked": ORANGE,
    "packaging": "#8A6F9E",
    "other": "#6B7683",
}

# --- Shape ----------------------------------------------------------------
RADIUS_CARD = "16px"      # summary cards
RADIUS_ROW = "14px"       # entry rows, primary buttons
BTN_HEIGHT = "52px"       # primary buttons
TOUCH_MIN = "44px"        # minimum touch target

_HEAD = f"""
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Mukta:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root {{
    --page-bg: {PAGE_BG};
    --card-bg: {CARD_BG};
    --text-main: {TEXT_MAIN};
    --text-secondary: {TEXT_SECONDARY};
    --border: {BORDER};
    --teal: {TEAL};
    --teal-tint: {TEAL_TINT};
    --orange: {ORANGE};
    --orange-tint: {ORANGE_TINT};
  }}
  html, body, .nicegui-content {{
    background: var(--page-bg);
  }}
  body {{
    font-family: {FONT_STACK};
    color: var(--text-main);
  }}
  .nicegui-content {{
    padding: 0;
  }}
</style>
"""


def apply() -> None:
    """Set Quasar brand colours for the current page."""
    ui.colors(
        primary=TEAL,
        secondary=TEAL,
        positive=TEAL,
        negative=ORANGE,
        accent=ORANGE,
    )


# Installed once at import so every page shares the fonts + base CSS.
ui.add_head_html(_HEAD, shared=True)
