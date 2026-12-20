/**
 * The dialogs the parity check draws alone (br-STYLE-000001-sJpO9KMY): each
 * case's dialog id, and what shows it is drawn whole (data a bridge answers
 * included).
 */
export const DIALOG_CASES = {
  "confirm-delete": { id: "dlg-confirm-delete", ready: ".pn-child-choice" },
  "delete-steps": { id: "dlg-delete-steps", ready: "li[data-ok]" },
  "export-missing": { id: "dlg-export-missing", ready: "li" },
  "store-conflict": { id: "dlg-store-conflict", ready: ".dlg-intro" },
  "keep-both": { id: "dlg-keep-both", ready: ".dlg-intro" },
  "move-to": { id: "dlg-move-to", ready: "option" },
  "delete-entry": { id: "dlg-delete-entry", ready: "li" },
  uninstall: { id: "dlg-uninstall-sump", ready: "li" },
  "use-sump": { id: "dlg-use-sump", ready: "li" },
  "track-delay": { id: "dlg-track-delay", ready: "input" },
  reconnect: { id: "dlg-reconnect-sump", ready: "input" },
  update: { id: "dlg-update-sump", ready: "input" },
  promote: { id: "dlg-promote", ready: "option" },
  "save-template": { id: "dlg-save-template", ready: "#save-template-name" },
  templates: { id: "dlg-templates", ready: "#tpl-name" },
  vault: { id: "dlg-vault", ready: "#vault-confirmation" },
} as const;

/** A dialog case's name. */
export type DialogCase = keyof typeof DIALOG_CASES;
