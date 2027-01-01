/** Copying to the clipboard, for the Copy button and the menus that copy (REQ-000142, REQ-000144-sJpO9KMY). */

/** Copy `text`; false when there is no clipboard or the system refused it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
