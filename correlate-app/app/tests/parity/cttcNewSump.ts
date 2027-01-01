/**
 * cttc's side of the Add Log Sump dialog's parity check (REQ-000058-sJpO9KMY):
 * cttc's `#dlg-gateway-setup` markup (`index.html:667-729` at d8a444b) as
 * cttc's code leaves it on opening (the registry and tarball rows hidden,
 * the paste box disabled, no error, no wait), with correlate-app's labels:
 * Add Log Sump, the app's own key as the first key choice (where cttc kept the
 * current key), and its image choices' wording; and the app's Log Sump
 * choice first, shared by default (REQ-000121-sJpO9KMY), drawn as cttc draws
 * its key and image choices, with its Keep on this host check
 * (br-SUMP-000016-sJpO9KMY). Under the own key, what it is and how to use it,
 * in cttc's hint for a key (`.ssh-key-hint`): cttc explained it nowhere, and
 * the user did not know what to do with it (REQ-000142-sJpO9KMY).
 */

/** The app's own public key the parity pages show. */
export const OWN_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIParityKeyOfTheAppForTheNewSumpDialog correlate-app";

/** cttc's dialog, open, nothing filled in. */
export function cttcNewSumpDialog(): string {
  return `<dialog id="dlg-gateway-setup">
    <h2 id="gw-title">Add Log Sump</h2>
    <p id="gw-intro" class="dlg-intro muted">
      Run a Sump on a separate Docker-enabled host over ssh -- it collects that host's containers and is reached through its own SSH forward.
    </p>
    <form id="gw-form">
      <fieldset class="keys-box" id="gw-kind">
        <legend>Log Sump</legend>
        <label class="radio-row"><input type="radio" name="gw-kind" value="shared" checked /> The host's shared Sump (joined when one runs)</label>
        <label class="radio-row"><input type="radio" name="gw-kind" value="private" /> A private Sump beside it, behind an access key</label>
        <label class="radio-row"><input type="radio" name="gw-kind" value="join" /> Join a private Sump with its access key</label>
        <label class="radio-row"><input id="gw-kept" type="checkbox" /> Keep on this host until I remove it</label>
      </fieldset>
      <label class="ctl block">SSH username
        <input id="gw-ssh-user" type="text" required autocomplete="off" />
      </label>
      <label class="ctl block">Remote SSH host
        <input id="gw-ssh-host" type="text" required autocomplete="off" placeholder="docker-host.example.com" />
      </label>
      <label class="ctl block">SSH port
        <input id="gw-ssh-port" type="number" min="1" max="65535" value="22" required />
      </label>

      <fieldset class="keys-box">
        <legend>SSH private key</legend>
        <label class="radio-row"><input type="radio" name="gw-key-mode" value="own" checked /> Use correlate-app's own key</label>
        <div class="ctl" id="gw-own-key-row">
          <input id="gw-own-key" type="text" readonly value="${OWN_KEY}" />
          <button type="button">Copy</button>
        </div>
        <p class="tdoc ssh-key-hint">What it is: this app's public SSH key, which is not a secret; its private half stays on this computer. How to use it: before you connect, copy it and add it as a line of its own to ~/.ssh/authorized_keys on the remote host, in the home folder of the SSH username above. The host then lets the app in without a password.</p>
        <label class="radio-row"><input type="radio" name="gw-key-mode" value="path" /> Use a key file already on this machine</label>
        <div id="gw-key-path-row" class="ctl">
          <input id="gw-key-path" type="text" readonly placeholder="No file selected" />
          <button type="button" id="gw-btn-browse">Browse…</button>
        </div>
        <label class="radio-row"><input type="radio" name="gw-key-mode" value="paste" /> Paste the key's contents</label>
        <textarea id="gw-key-paste" rows="6" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" disabled></textarea>
      </fieldset>

      <fieldset class="keys-box">
        <legend>Server image</legend>
        <label class="radio-row"><input type="radio" name="gw-image-source" value="default" checked /> Use this version's image (recommended)</label>
        <label class="radio-row"><input type="radio" name="gw-image-source" value="registry" /> Registry image reference</label>
        <div class="ctl" id="gw-image-ref-row" hidden>
          <input id="gw-image-ref" type="text" placeholder="ghcr.io/cantica-tech/correlate-sump:0.1.1" />
        </div>
        <label class="radio-row"><input type="radio" name="gw-image-source" value="tarball" /> Local .tar or .tar.gz file</label>
        <div class="ctl" id="gw-image-tarball-row" hidden>
          <input id="gw-image-tarball-path" type="text" readonly disabled placeholder="No file selected" />
          <button type="button" id="gw-image-tarball-browse">Browse…</button>
        </div>
      </fieldset>

      <div id="gw-error" class="error" hidden></div>

      <div class="dlg-actions">
        <button type="button" id="gw-btn-cancel">Cancel</button>
        <button type="submit" id="gw-btn-connect" class="primary">Connect</button>
      </div>
    </form>

    <div id="gw-wait" class="wait" hidden>
      <div class="spinner"></div>
      <p id="gw-wait-msg">Installing the Sump on the host, please wait… A local image file is copied over SSH first.</p>
    </div>
  </dialog>`;
}
