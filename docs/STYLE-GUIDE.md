# Signal style guide (the app was called Holdpoint until January 2027)

How Signal's screens look. Adopted January 2027, from the owner's Signal brand guide (colour, type, shape, the three-bar mark in `src/components/SignalLogo.tsx`). This file covers the website. The scoring guide and discipline guide PDFs follow the same look through one layout, `src/components/GuidePDF.tsx` (deep petrol band with the mark, orange rule and list marks, petrol headings, Helvetica because Archivo is not loaded for PDFs). The review report, cost report PDFs and the Excel and Word packs keep their own layout.

## Colour

Every colour is a variable in `src/app/globals.css`. Use the variable through inline `style={{}}`, or the Tailwind `gray` and `blue` scales, which `tailwind.config.ts` remaps to petrol tones. Do not type a new hex value into a component.

| Variable | Hex | Use |
|---|---|---|
| `--hp-deep` | `#06191D` | Header, sidebar, dark sections |
| `--hp-petrol` | `#0B3A42` | Headings, ordinary buttons, icons, score bars |
| `--hp-mid` | `#0F3038` | Hover and active states on deep petrol |
| `--hp-orange` | `#FF5A1F` | The one accent: the main action, a thin rule |
| `--hp-on-orange` | `#201003` | Text on orange |
| `--hp-text-primary` | `#0B1D21` | Main text |
| `--hp-text-secondary` | `#51646A` | Secondary text |
| `--hp-text-muted` | `#6F8186` | Captions |
| `--hp-link` | `#0B5563` | Links on white |
| `--hp-border` | `#D3DAD9` | Dividers and borders |
| `--hp-warm-100` | `#EDF0EE` | Pale panels (the name is historical) |
| `--hp-bg` | `#F6F8F7` | Page background |
| `--hp-pale` | `#D5E2E2` | Secondary text on deep petrol |

Rules:

- Orange is for one thing at a time: the main button on a screen, or one thin rule. Ordinary buttons are petrol with white text.
- Never white text on orange. Use `--hp-on-orange`.
- No orange body text on white.
- No other brand colours.
- Green, amber and red are for status only, always with a word beside them: `--hp-compliant`, `--hp-significant`, `--hp-critical`, each with a `-bg` tint. Minor gaps uses `--hp-minor` (petrol).

## Type

Archivo, loaded in `src/app/layout.tsx` (`--font-archivo`), fallback Arial.

- Large headings: light 300, width 112%, letter spacing -0.03em, line height about 1.
- Small headings: medium 500. Body: regular 400.
- Sentence case. No all capitals, no full stop on headings.
- Left aligned.

## Shape and layout

- Square corners on panels, cards and images (Tailwind `rounded-lg`, `rounded-xl` and `rounded-2xl` are remapped to square).
- Buttons and status pills are the only rounded shapes (`rounded-full`, or `borderRadius: 999`).
- Dark header across the top with the tabs visible.
- A thin orange rule may sit above one key figure or step.
- Tap targets at least 44 px high on phones.

## Words on screen

- Short sentences, plain words, Australian English.
- Punctuation a person would type: full stops, commas, colons, plain hyphens, three full stops. Never an em dash or en dash, in any text a user can read (screens, PDFs, emails, reports). Write ranges as "30-90" or "30 to 90", and an empty cell as "-".
- No exclamation marks or emoji.
- Do not follow a heading with a caption that repeats it.

## Still to bring into line

- Section headings in capitals (ITP group headings, "PROJECTS" in the sidebar).
- Title case in older page text, mostly on How it works.
- Em dashes in text that comes from the server: error messages, Claude tool descriptions, and the wording of ITP reviews that Claude writes.
