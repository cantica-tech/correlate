/**
 * cttc's side of the Add Log Sump dialog's parity check (REQ-000058-sJpO9KMY):
 * its first step (REQ-000148-sJpO9KMY) in the blocks of cttc's
 * `#dlg-gateway-setup` (`index.html:667-729` at d8a444b): the boxed radio
 * choices, the block fields and the actions. cttc had one long form; the app
 * asks it in the steps Add Data Source… has, as the user chose on 2027-01-01
 * (FEAT-000106-sJpO9KMY). The list of steps, the choices' second lines and
 * More Options are new, drawn from page/newsump.css as from addsource.css on
 * ours.
 */

/** cttc's dialog, open, nothing filled in. */
export function cttcNewSumpDialog(): string {
  const choice = (value: string, text: string, about: string, more = "") =>
    `<label class="as-choice"><input type="radio" name="gw-where" value="${value}" ${more}/><span>${text}</span><span class="tdoc">${about}</span></label>`;
  return `<dialog id="dlg-gateway-setup">
    <h2 id="gw-title">Add Log Sump</h2>
    <ol class="dlg-steps"><li aria-current="step"><strong>Where</strong></li><li>Connect</li><li>What to collect</li></ol>
    <form id="gw-form" class="as-step">
      <fieldset class="keys-box">
        <legend>Where is the Log Sump?</legend>
        ${choice("remote", "On another machine", "Installed there over SSH. If its shared Log Sump already runs, you join that one.", "checked ")}
        ${choice("local", "On this computer", "Installed here, in Docker.")}
        ${choice("join", "Join a private Sump with its access key", "Its owner gives you the key and the Sump's port.")}
      </fieldset>
      <label class="ctl block">Host
        <input id="gw-target" type="text" autocomplete="off" placeholder="user@host" />
      </label>
      <label class="ctl block">SSH port
        <input id="gw-ssh-port" type="number" min="1" max="65535" value="22" />
      </label>
      <details class="as-more"><summary>More Options</summary></details>
    </form>
    <div id="gw-error" class="error" hidden></div>
    <div id="gw-wait" class="wait" hidden></div>
    <div class="dlg-actions">
      <button type="button" id="gw-btn-cancel">Cancel</button>
      <button type="button" id="gw-btn-connect" class="primary" disabled>Next</button>
    </div>
  </dialog>`;
}
