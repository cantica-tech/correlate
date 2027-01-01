/**
 * Connecting to a new data source before it is added (FR-000447-sJpO9KMY,
 * FR-000448-sJpO9KMY): what to run on the host to let the Sump in, and which
 * part of a connection failed, from the Sump's own words.
 */

/** A public key as OpenSSH writes one: its type, its base64, a plain comment. */
const PUBLIC_KEY = /^[a-z0-9@.-]+ [A-Za-z0-9+/]+=* ?[\w@.:+ -]*$/;

/**
 * The command that lets the Sump's key in, to paste in a shell on the host;
 * null when the key is not one, as what the Sump sends is never pasted into a
 * shell unchecked. On a line of its own, whatever the file ends with.
 */
export function letInCommand(publicKey: string): string | null {
  const key = publicKey.trim();
  if (!PUBLIC_KEY.test(key)) return null;
  return `mkdir -p -m 700 ~/.ssh && printf '\\n%s\\n' '${key}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
}

/** A `user@host` target's parts; null when it is not one. */
export function parseTarget(target: string): { user: string; host: string } | null {
  const m = /^([^\s@]+)@([^\s@]+)$/.exec(target.trim());
  return m?.[1] && m[2] ? { user: m[1], host: m[2] } : null;
}

/** One part of a connection, as tested. */
export interface Check {
  ok: boolean;
  text: string;
}

/**
 * What a failed connection to `target` got to, in order: its address, the
 * Sump's key, then Docker, the last one being what failed. `message` is the
 * Sump's (`Docker on <target>: ssh connect failed: …`).
 */
export function failedChecks(target: string, message: string): Check[] {
  const { user, host } = parseTarget(target) ?? { user: "the user", host: target };
  const answers = { ok: true, text: `${host} answers` };
  if (/authentication failed|refused the sump's key|permission denied \(/i.test(message))
    return [
      answers,
      {
        ok: false,
        text: `${user} did not let the Sump's key in. Run the command above as ${user}.`,
      },
    ];
  if (/host key of .* changed/i.test(message))
    return [
      answers,
      { ok: false, text: `${host} is not the machine the Sump knew at this address.` },
    ];
  if (/ssh connect failed|no answer from/i.test(message))
    return [
      {
        ok: false,
        text: `${host} could not be reached. Check its address, its port and its network.`,
      },
    ];
  if (/^Docker on /.test(message))
    return [
      answers,
      { ok: true, text: `Signed in as ${user}` },
      { ok: false, text: `Docker did not answer. ${user} must be able to run docker there.` },
    ];
  return [];
}

/** What a tested connection to an SSH host where a Sump is to go reached (FR-000451-sJpO9KMY). */
export function sumpHostChecks(
  target: string,
  failed?: { step: string; message: string },
): Check[] {
  const { user, host } = parseTarget(target) ?? { user: "the user", host: target };
  const answers = { ok: true, text: `${host} answers` };
  const signedIn = { ok: true, text: `Signed in as ${user}` };
  if (!failed) return [answers, signedIn, { ok: true, text: "Docker answers" }];
  if (/^no free port/.test(failed.message)) return [answers, signedIn];
  if (/^check Docker|free ports$/.test(failed.step))
    return [
      answers,
      signedIn,
      { ok: false, text: `Docker did not answer. ${user} must be able to run docker there.` },
    ];
  if (failed.step !== "connect over SSH") return [];
  if (/authentication/i.test(failed.message))
    return [
      answers,
      { ok: false, text: `${user} did not let this key in. Run the command above as ${user}.` },
    ];
  return [
    {
      ok: false,
      text: `${host} could not be reached. Check its address, its port and its network.`,
    },
  ];
}
