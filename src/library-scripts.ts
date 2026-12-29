import { tokenScript } from "./token-scripts.js";

/**
 * Scripts for Affinity's Scripts panel, so the user can work with colour tokens
 * without Claude. Each is standalone source: the token library plus a call.
 * A script there has no other way to report an error than a dialog.
 */
export interface LibraryScript {
  title: string;
  description: string;
  code: string;
}

const standalone = (call: string) => `// affinity-devkit — https://github.com/deeplabua/affinity-devkit
"use strict";
const tokenScript = ${tokenScript.toString()};
const tell = (title, text) => {
  const { Dialog } = require("/dialog.js");
  const d = Dialog.create(title);
  d.addColumn().addGroup().addStaticText(null, text);
  try { d.runModal(); } catch {}
};
try {
${call}
} catch (error) {
  tell("Colour tokens", String((error && error.message) || error));
}
`;

export const LIBRARY_SCRIPTS: LibraryScript[] = [
  {
    title: "Colour Tokens",
    description:
      "The document's colour tokens as a table (a row per token, a column per theme) with a " +
      "theme switch. OK applies the colours and the theme to every bound layer.",
    code: standalone(`  tokenScript({ op: "edit" });`),
  },
  {
    title: "Next Theme",
    description: "Switches the document to its next colour theme (Dark → Light → …) and recolours it.",
    code: standalone(`  const s = tokenScript({ op: "read" });
  if (s.modes.length < 2 || s.tokens.length === 0) {
    tell("Colour tokens", "This document has no second theme. Add one with Colour Tokens or ask Claude.");
  } else {
    const next = s.modes[(s.modes.indexOf(s.mode) + 1) % s.modes.length];
    const r = tokenScript({ op: "mode", mode: next });
    if (r.recoloured === 0 && s.overrides.length > 0) {
      const pinned = s.overrides.map((o) => "• " + o.name + ": " + o.mode).join("\\n");
      tell("Colour tokens", "The document theme is now " + next + ", but no layer changed: these layers keep " +
        "their own theme, whatever the document's is.\\n\\n" + pinned + "\\n\\nTo let a layer follow the document, open Colour Tokens " +
        "and set it to Document under Layers with their own theme.");
    }
  }`),
  },
];
