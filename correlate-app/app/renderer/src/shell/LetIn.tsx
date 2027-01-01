/**
 * How to let this app's own SSH key into a host (REQ-000142-sJpO9KMY,
 * REQ-000148-sJpO9KMY): one command to run there, with Copy, and what it does.
 */
import { CopyButton } from "../components/index.js";
import { letInCommand } from "../streams/connect.js";

/** What the app's own key is for, under the command (REQ-000142-sJpO9KMY). */
export const OWN_KEY_USE =
  "It adds this app's public SSH key, which is not a secret, so that the host lets the app in without a password. The private key never leaves this computer. Already done? Go on.";

/** The props: who logs in where, and the app's public key, or why there is none. */
export interface LetInProps {
  user: string;
  host: string;
  publicKey: string;
  /** Whether `publicKey` is the key, not why there is none. */
  hasKey: boolean;
}

/** The command, or the key's line when it cannot be made into one. */
export function LetIn({ user, host, publicKey, hasKey }: LetInProps) {
  const command = hasKey ? letInCommand(publicKey) : null;
  return (
    <>
      <p className="dlg-intro">
        {command || !hasKey
          ? `Run this once on ${host}, as ${user}:`
          : `Add this line to ~/.ssh/authorized_keys on ${host}, as ${user}:`}
      </p>
      <div className="as-command">
        <code id="gw-command">{command ?? publicKey}</code>
        <CopyButton id="gw-btn-copy-own-key" text={command ?? publicKey} disabled={!hasKey} />
      </div>
      <p id="gw-own-key-use" className="dlg-intro muted">
        {OWN_KEY_USE}
      </p>
    </>
  );
}
