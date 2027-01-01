/**
 * correlate-app's live scenarios: each installs a Sump with the dev build,
 * follows loggingalot's lines along one path (the Sump's own host, SSH, a
 * relay such as Filebeat or Logstash, log-sump, a sub-Sump, a Sump inside a
 * Multipass VM), checks them line by line against what Docker kept, and
 * uninstalls. See README.md for the paths and what each proves.
 *
 * A scenario is `{ id, title, sump, needs, setup, run, cleanup }`:
 * - `sump`: where its Sump is installed, "host" (`SCN_HOST`) or "vm"
 *   (scn-vm, through a tunnel);
 * - `needs`: suite fixtures it uses ("vm", "logsump");
 * - `install: false`: the runner installs no Sump; the scenario tries itself;
 * - `noDocker: true`: the app runs as on a computer without Docker, which
 *   cannot get it: it has only SSH to the host and a gzipped `docker save`
 *   file of the Sump's image (`t.imageFile`), which the runner installs from;
 * - `refuseDocker: true`: Docker is installed here, but the first start's
 *   question is answered "Never Use Docker Here" (REQ-000122-sJpO9KMY); the
 *   runner installs from the .tar.gz and fails the scenario if the app ran
 *   `docker` at all (a spy on its PATH);
 * - `firstStartSump: true` (with `refuseDocker`): the first start's project
 *   name and Add Log Sump… are kept: the runner names the project, the
 *   scenario fills the dialog in (FR-000384-sJpO9KMY); the others cancel
 *   the name;
 * - `oldImage: true`: its Sump is installed from build/'s old image, which
 *   says an older version than the app's (FR-000391-sJpO9KMY);
 * - `appEnv`: more environment variables for the app;
 * - `setup(env)` / `cleanup(env)`: its own fixtures, on the host or in the VM (`fx`);
 * - `run(t)`: its steps, with `t` (run.mjs's `Steps`): `t.ctx` the app,
 *   `t.env` the fixtures' addresses, `t.watch`, `t.expect`, `t.check`...
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import * as A from "./lib/app.mjs";
import { compare } from "./lib/check.mjs";
import {
	captureLines,
	fx,
	HOST,
	onHost,
	TUNNEL_PORT,
	USER,
} from "./lib/remote.mjs";

/** The followed source of the Sump's own host. */
const SELF = "self";
/**
 * What ends the tree's name for the Sump's own host's stream, "<the Sump's
 * name> Sources" (REQ-000142-sJpO9KMY, from 0.1.22); no other stream's has it.
 */
const SELF_LABEL = " Sources";

/** Run `command` in the suite's VM, through the test host; its stdout, trimmed. */
const inVm = (command) =>
	onHost(
		`multipass exec scn-vm -- bash -c "$(echo ${Buffer.from(command).toString("base64")} | base64 -d)"`,
	);
/** The version of the app under test, from its `app/package.json`. */
const APP_VERSION = JSON.parse(
	readFileSync(
		path.join(path.dirname(new URL(import.meta.url).pathname), "..", "..", "app", "package.json"),
		"utf8",
	),
).version;
/** The app's version with its dots escaped, for a regular expression. */
const APP_VERSION_RE = APP_VERSION.replace(/\./g, "\\.");
/**
 * U02's images: the Sump installed (an older release), the app's own release's
 * file, and a file of another image. The app accepts only its own version's
 * image, so the file is the one of the release of the app under test.
 */
const U02_OLD = "ghcr.io/cantica-tech/correlate-sump:0.1.10";
const U02_NEW = `ghcr.io/cantica-tech/correlate-sump:${APP_VERSION}`;
const U02_FILE = path.join(
	path.dirname(new URL(import.meta.url).pathname),
	"build",
	`correlate-sump-${APP_VERSION}-linux-amd64.tar`,
);
const U02_WRONG = path.join(path.dirname(U02_FILE), "scn-correlate-sump-old.tar.gz");

/** The VM's Sump, as the app installs it: through the tunnel to the VM's sshd. */
const VM_SUMP = { host: "127.0.0.1", user: "ubuntu", port: TUNNEL_PORT };

/** The host, as a Sump in the VM reaches it over SSH: its address on Multipass's bridge. */
const hostTarget = (t) => `${USER}@${t.env.bridgeIp}`;

/**
 * Follow `names` on the host from the VM's Sump, over an SSH stream to the
 * host (authorized there for the run); the stream's id.
 */
async function followOnHost(t, names) {
	await A.openStreams(t.ctx);
	const id = await A.addSshStream(t.ctx, { target: hostTarget(t), authorize: onHostKey });
	await A.setFollowed(t.ctx, { stream: id, follow: names });
	return id;
}

/** Authorize a Sump's key on the host. */
const onHostKey = (keyline) => fx("authorize", keyline);
/** Authorize a Sump's key in the VM. */
const onVmKey = (keyline) => fx("vm-authorize", keyline);

/**
 * SSH into the VM may only start inside the VM: a stream reading the VM's
 * containers belongs to a Sump in the VM, which reaches its own host at the
 * VM's address. The app still installs that Sump through the tunnel.
 */
const vmSelf = (t) => `ubuntu@${t.env.vmIp}`;

/**
 * Check that the app has no Docker here and cannot get one: its Add Sump plan
 * says no Docker and offers a remote Sump only (no local one, no Skip:
 * br-CONN-000006), no folder of its PATH holds a `docker`, and its main
 * process cannot run `docker`.
 */
async function checkNoDockerHere(t) {
	const seen = await A.dockerAsTheAppSees(t.ctx);
	t.say(
		`Docker as the app sees it: plan ${JSON.stringify({ docker: seen.plan.docker, offers: seen.plan.offers })}; docker version: ${seen.run}`,
	);
	t.check(seen.plan.docker === false, "the app's plan says Docker is here");
	t.check(
		JSON.stringify(seen.plan.offers) === '["remote"]',
		`the app offers ${JSON.stringify(seen.plan.offers)}, not a remote Sump only`,
	);
	t.check(
		seen.withDocker.length === 0,
		`the app's PATH has docker in ${seen.withDocker.join(", ")}`,
	);
	t.check(
		/^cannot run/.test(seen.run),
		`the app could run docker here (${seen.run})`,
	);
}

/**
 * Check that the app refuses Docker here although it is installed
 * (br-CONN-000010-sJpO9KMY): its plan says no Docker and offers a remote Sump
 * only, and Preferences > Settings shows "Never use Docker on this computer" on.
 */
async function checkDockerRefused(t) {
	const plan = await t.ctx.main.evaluate(() => window.correlate.sump.plan());
	t.say(
		`plan with Docker refused: ${JSON.stringify({ docker: plan.docker, offers: plan.offers })}`,
	);
	t.check(plan.docker === false, "the app's plan says Docker is here");
	t.check(
		JSON.stringify(plan.offers) === '["remote"]',
		`the app offers ${JSON.stringify(plan.offers)}`,
	);
	const choice = await t.ctx.main.evaluate(() =>
		window.correlate.preferences.docker(),
	);
	t.check(
		choice.refused === true && choice.ask === false,
		`the kept choice is ${JSON.stringify(choice)}`,
	);
}

/** Remove the no-Docker image file's image from the VM, if it is there. */
const rmGzImage = (env) => {
	if (env.imageGzTag)
		inVm(`docker image rm ${env.imageGzTag} >/dev/null 2>&1; true`);
};

/** The VM's Sump's `sump` container id, or "". */
const vmSumpContainer = () =>
	inVm(
		"docker ps -q --filter label=com.docker.compose.project=correlate-sump --filter label=com.docker.compose.service=sump | head -1",
	);

/** The VM's Sump container's lines Docker kept from `since` to `until`: `{ at, text }`. */
function vmSumpLines(container, since, until) {
	const out = inVm(
		`docker logs --timestamps --since ${since.toISOString()} --until ${until.toISOString()} ${container} 2>&1`,
	);
	return out
		.split("\n")
		.map((l) => /^(\S+Z) ?(.*)$/.exec(l))
		.filter((m) => m && m[2].trim())
		.map((m) => ({ at: m[1], text: m[2] }));
}

/** Every line Docker kept is in the app's book of the Sump's log, once. */
function checkSumpLines(t, when, wanted, book) {
	const have = new Map();
	for (const l of book)
		have.set(`${l.at} ${l.text}`, (have.get(`${l.at} ${l.text}`) ?? 0) + 1);
	const missing = wanted.filter((l) => !have.has(`${l.at} ${l.text}`));
	const twice = wanted.filter((l) => (have.get(`${l.at} ${l.text}`) ?? 0) > 1);
	t.say(
		`${when}: Docker kept ${wanted.length} line(s); ${missing.length} missing, ${twice.length} twice`,
	);
	t.check(wanted.length > 0, `${when}: no Sump line to judge`);
	t.check(
		missing.length === 0,
		`${when}: ${missing.length} line(s) missing, e.g. ${JSON.stringify(missing[0])}`,
	);
	t.check(twice.length === 0, `${when}: ${twice.length} line(s) twice`);
}

/** The image of the VM's Sump container, or "". */
const vmSumpImage = () =>
	inVm(
		'docker ps --filter label=com.docker.compose.project=correlate-sump --format "{{.Image}}" | head -1',
	);

// --- The events scenarios' helpers (E group) -------------------------------------

/** One minute, in ms: the E group's windows. */
const MIN_MS = 60_000;
/** A traceback's first line: any exception a Python container logs. */
const ANY_EXCEPTION = "Traceback \\(most recent call last\\)";

/** E: the steady instances in the VM, and the image file's image gone first. */
const steadySetup = (names) => (env) => {
	rmGzImage(env);
	for (const n of names) fx("vm-run", n, "steady");
};
/** E: the steady instances removed, and the image file's image. */
const steadyCleanup = (names) => (env) => {
	fx("vm-rm", ...names);
	rmGzImage(env);
};

/**
 * Follow `names` from the Sump's own stream, then wait `warmS` s so the
 * Sump holds that much of their lines before any firing (a window reaching
 * back before it starts would be short).
 */
async function followSteady(t, names, warmS = 70) {
	await A.follow(t.ctx, SELF, names);
	if (warmS > 0) {
		t.say(`letting the Sump keep ${warmS} s of lines first`);
		await A.pause(warmS * 1000);
	}
}

/** Make the steady instance `name` log one exception of `kind`; when it was asked. */
function raise(t, name, kind) {
	fx("vm-raise", name, kind);
	t.say(`${name} raises ${kind}`);
	return Date.now();
}

/** Wait until the event has fired `count` times; the event then. */
const firedTimes = (t, id, count, timeoutMs = 30_000) =>
	A.waitUntil(
		`event ${id} fired ${count} time(s)`,
		async () => {
			const e = await A.sumpEvent(t.ctx, id);
			return e && e.trigger_count >= count ? e : null;
		},
		timeoutMs,
	);

/** Check the event has not fired more than `count` times after `seconds` s. */
async function staysAt(t, id, count, seconds, why) {
	await A.pause(seconds * 1000);
	const e = await A.sumpEvent(t.ctx, id);
	t.say(`after ${seconds} s: fired ${e.trigger_count} time(s), ${e.status}`);
	t.check(e.trigger_count === count, `${why}: it fired ${e.trigger_count} time(s), not ${count}`);
	return e;
}

/** Wait until the event's newest artifact is complete (or failed); that artifact. */
const artifactDone = (t, id, timeoutMs) =>
	A.waitUntil(
		`event ${id}'s artifact complete`,
		async () => {
			const [a] = await A.eventArtifacts(t.ctx, id);
			if (a?.status === "failed") throw new Error(`its artifact failed: ${a.reason}`);
			return a?.status === "complete" ? a : null;
		},
		timeoutMs,
		3_000,
	);

/** Check `got` is `want` within `slackMs` (both ms). */
function near(t, what, got, want, slackMs) {
	const off = got - want;
	t.say(`${what}: ${new Date(got).toISOString()} (${off >= 0 ? "+" : ""}${(off / 1000).toFixed(1)} s)`);
	t.check(Math.abs(off) <= slackMs, `${what} is ${(off / 1000).toFixed(1)} s off ${new Date(want).toISOString()}`);
}

/**
 * Download the event's newest complete artifact through Edit Events…, read
 * it, and check it: its window is the artifact's, each of `names` has every
 * line Docker kept in it (its edges' 3 s aside) and none outside it, and
 * each of `want` (regexes) is in some record of `names[0]`. The recording.
 */
async function checkRecording(t, eventName, artifact, names, want = []) {
	const file = path.join(t.ctx.data, `${artifact.id}.recording`);
	await A.downloadArtifact(t.ctx, eventName, file);
	const rec = A.readRecording(file);
	t.check(rec.from === artifact.from && rec.to === artifact.to, `the file's window ${rec.from}..${rec.to} is not the artifact's`);
	const since = new Date(rec.from);
	const until = new Date(rec.to);
	for (const name of names) {
		const got = rec.logs[name] ?? [];
		const wrote = t.dockerLines("vm", name, { since, until });
		const c = compare(wrote, got, { since, until, edgeS: 3, lagS: 3 });
		const outside = got.filter((r) => Date.parse(r.ts) < rec.from || Date.parse(r.ts) > rec.to);
		t.say(`${name} in the recording: ${got.length} record(s); Docker kept ${c.wanted} line(s) inside, ${c.missing.length} missing, ${c.duplicates} twice, ${outside.length} outside`);
		t.check(c.wanted > 0, `${name}: no line to judge in the recording`);
		t.check(c.missing.length === 0, `${name}: ${c.missing.length} line(s) missing from the recording, e.g. ${JSON.stringify(c.missing[0])}`);
		t.check(c.duplicates === 0, `${name}: ${c.duplicates} record(s) twice in the recording`);
		t.check(outside.length === 0, `${name}: ${outside.length} record(s) outside its window`);
	}
	const texts = (rec.logs[names[0]] ?? []).map((r) => r.text);
	for (const re of want)
		t.check(texts.some((x) => re.test(x)), `no record of ${names[0]} in the recording matches ${re}`);
	return rec;
}

/** How many records of the recording's `name` match `re`. */
const countIn = (rec, name, re) => (rec.logs[name] ?? []).filter((r) => re.test(r.text)).length;

export const scenarios = [
	// --- A. A Sump in the VM, its own Docker (A01, A10: the host's, over SSH) ------
	// Every Sump is installed in the VM, through the tunnel: the user's own
	// Sump may run on the host, and the runner checks it is left as it was.
	{
		id: "A01",
		title:
			"Follow the host's own loggingalot (run 12 again), checked line by line",
		sump: "vm",
		// The host's own container, read from the VM's Sump over SSH.
		cleanup: () => fx("unauthorize"),
		async run(t) {
			const id = await followOnHost(t, ["loggingalot"]);
			// Its plain `docker logs` read is stale since the host's reboot: the
			// reference is a follow of its log over the watch.
			const capture = captureLines("loggingalot");
			const w = await t.watch(150); // one record every 1 to 55 s
			await t.expect({
				w,
				stream: id,
				name: "loggingalot",
				min: 2,
				lines: capture.stop(),
			});
			const seen = await A.lookAround(t.ctx);
			t.check(seen.pill === "up", `the Sump dot is ${seen.pill}`);
			t.note(
				`the host heading reads "${seen.heading}" (the app reaches the VM's Sump as 127.0.0.1 through the tunnel)`,
			);
		},
	},
	{
		id: "A02",
		title: "Follow a loggingalot of the suite's own (a record every 1 to 3 s)",
		sump: "vm",
		setup: () => fx("vm-run", "scn-la-1", "quick"),
		cleanup: () => fx("vm-rm", "scn-la-1"),
		async run(t) {
			await A.follow(t.ctx, SELF, ["scn-la-1"]);
			const w = await t.watch(30);
			await t.expect({ where: "vm", w, stream: SELF, name: "scn-la-1", min: 5 });
		},
	},
	{
		id: "A03",
		title: "Follow three loggingalot instances at once",
		sump: "vm",
		setup: () =>
			["scn-la-1", "scn-la-2", "scn-la-3"].forEach((n) =>
				fx("vm-run", n, "quick"),
			),
		cleanup: () => fx("vm-rm", "scn-la-1", "scn-la-2", "scn-la-3"),
		async run(t) {
			await A.follow(t.ctx, SELF, ["scn-la-1", "scn-la-2", "scn-la-3"]);
			const w = await t.watch(30);
			for (const n of ["scn-la-1", "scn-la-2", "scn-la-3"])
				await t.expect({ where: "vm", w, stream: SELF, name: n, min: 5 });
		},
	},
	{
		id: "A04",
		title: "A burst: some 20 records a second for 30 s, none lost",
		sump: "vm",
		setup: () => fx("vm-run", "scn-la-burst", "burst"),
		cleanup: () => fx("vm-rm", "scn-la-burst"),
		async run(t) {
			await A.follow(t.ctx, SELF, ["scn-la-burst"]);
			const w = await t.watch(30);
			await t.expect({ where: "vm", w, stream: SELF, name: "scn-la-burst", min: 300 });
		},
	},
	{
		id: "A05",
		title:
			"Only exceptions: every traceback line arrives, each traceback one record",
		sump: "vm",
		setup: () => fx("vm-run", "scn-la-exc", "exceptions"),
		cleanup: () => fx("vm-rm", "scn-la-exc"),
		async run(t) {
			await A.follow(t.ctx, SELF, ["scn-la-exc"]);
			const w = await t.watch(30);
			// Each exception and its traceback are one record (br-RECORD-000005-sJpO9KMY).
			await t.expect({ where: "vm",
				w,
				stream: SELF,
				name: "scn-la-exc",
				min: 50,
				joined: true,
			});
		},
	},
	{
		id: "A06",
		title:
			"The followed container restarts mid-watch: its lines go on, none twice",
		sump: "vm",
		setup: () => fx("vm-run", "scn-la-1", "quick"),
		cleanup: () => fx("vm-rm", "scn-la-1"),
		async run(t) {
			await A.follow(t.ctx, SELF, ["scn-la-1"]);
			const w = await t.watch(20, async () => {
				fx("vm-restart", "scn-la-1");
				t.say("scn-la-1 restarted");
				await A.pause(25_000);
			});
			await t.expect({ where: "vm", w, stream: SELF, name: "scn-la-1", min: 10 });
		},
	},
	{
		id: "A07",
		title: "The followed container is removed and made again under its name",
		sump: "vm",
		setup: () => fx("vm-run", "scn-la-1", "quick"),
		cleanup: () => fx("vm-rm", "scn-la-1"),
		async run(t) {
			await A.follow(t.ctx, SELF, ["scn-la-1"]);
			const first = await t.watch(20);
			const before = t.dockerLines("vm", "scn-la-1", first);
			fx("vm-run", "scn-la-1", "quick"); // `run` removes the old one first
			t.say("scn-la-1 removed and run again");
			const second = await t.watch(30);
			const after = t.dockerLines("vm", "scn-la-1", second);
			const w = { since: first.since, until: second.until };
			await t.expect({ where: "vm",
				w,
				stream: SELF,
				name: "scn-la-1",
				lines: [...before, ...after],
				min: 10,
			});
		},
	},
	{
		id: "A08",
		title: "Unfollow one of two: its lines stop, the other's go on",
		sump: "vm",
		setup: () => ["scn-la-1", "scn-la-2"].forEach((n) => fx("vm-run", n, "quick")),
		cleanup: () => fx("vm-rm", "scn-la-1", "scn-la-2"),
		async run(t) {
			await A.follow(t.ctx, SELF, ["scn-la-1", "scn-la-2"]);
			const first = await t.watch(20);
			await t.expect({ where: "vm", w: first, stream: SELF, name: "scn-la-2", min: 3 });
			await A.openStreams(t.ctx);
			await A.setFollowed(t.ctx, { stream: SELF, unfollow: ["scn-la-2"] });
			await A.pause(5_000);
			const second = await t.watch(30);
			await t.expect({ where: "vm", w: second, stream: SELF, name: "scn-la-1", min: 5 });
			await t.expectNone({ w: second, stream: SELF, name: "scn-la-2" });
		},
	},
	{
		id: "A09",
		title: "Close the data stream, then follow again: nothing while closed",
		sump: "vm",
		setup: () => fx("vm-run", "scn-la-1", "quick"),
		cleanup: () => fx("vm-rm", "scn-la-1"),
		async run(t) {
			await A.follow(t.ctx, SELF, ["scn-la-1"]);
			const open = await t.watch(20);
			await t.expect({ where: "vm", w: open, stream: SELF, name: "scn-la-1", min: 3 });
			await A.closeStream(t.ctx, SELF_LABEL);
			await A.pause(3_000);
			const closed = await t.watch(25);
			await t.expectNone({ w: closed, stream: SELF, name: "scn-la-1" });
			await A.follow(t.ctx, SELF, ["scn-la-1"]);
			const again = await t.watch(25);
			await t.expect({ where: "vm", w: again, stream: SELF, name: "scn-la-1", min: 3 });
		},
	},
	{
		id: "A10",
		title:
			"The host's own Filebeat prints its loggingalot as JSON; follow Filebeat",
		sump: "vm",
		cleanup: () => fx("unauthorize"),
		// The host runs one Filebeat, its own `filebeat` (followed, never
		// changed): it prints every container named like loggingalot as pretty
		// JSON. A Filebeat of the suite's own there would make two.
		requires: () =>
			fx("host-filebeat") === "running"
				? null
				: "the host's `filebeat` is not running",
		async run(t) {
			const id = await followOnHost(t, ["filebeat"]);
			// As in A01, the reference is a follow of loggingalot's log.
			const capture = captureLines("loggingalot");
			const w = await t.watch(150); // one record every 1 to 55 s
			await t.expect({
				w,
				stream: id,
				name: "filebeat",
				origin: "loggingalot",
				mode: "contains",
				lagS: 12,
				min: 2,
				lines: capture.stop(),
			});
		},
	},
	{
		id: "A11",
		title:
			"Filebeat relays loggingalot's lines unchanged; follow Filebeat",
		sump: "vm",
		// In the VM it would be D02 again: Filebeat relaying a loggingalot,
		// followed by the VM's Sump.
		requires: () => "D02 runs it in the VM",
		setup: () => {
			fx("run", "scn-la-1", "quick");
			fx("filebeat", "scn-fb-msg", "message.yml", "scn-la-1");
		},
		cleanup: () => fx("rm", "scn-fb-msg", "scn-la-1"),
		async run(t) {
			await A.follow(t.ctx, SELF, ["scn-fb-msg"]);
			const w = await t.watch(40);
			await t.expect({
				w,
				stream: SELF,
				name: "scn-fb-msg",
				origin: "scn-la-1",
				lagS: 12,
				min: 5,
			});
		},
	},
	{
		id: "A12",
		title:
			"An SSH stream from the Sump to its own host; then remove the stream",
		sump: "vm",
		setup: () => fx("vm-run", "scn-la-1", "quick"),
		cleanup: () => {
			fx("vm-rm", "scn-la-1");
			fx("vm-unauthorize");
		},
		async run(t) {
			await A.openStreams(t.ctx);
			const id = await A.addSshStream(t.ctx, {
				target: vmSelf(t),
				authorize: onVmKey,
			});
			await A.setFollowed(t.ctx, { stream: id, follow: ["scn-la-1"] });
			const w = await t.watch(30);
			await t.expect({ where: "vm", w, stream: id, name: "scn-la-1", min: 5 });
			await A.removeStream(t.ctx, vmSelf(t), id);
			await A.pause(5_000);
			const after = await t.watch(20);
			await t.expectNone({ w: after, stream: id, name: "scn-la-1" });
		},
	},
	{
		id: "A13",
		title:
			"An SSH stream whose host stops accepting the Sump's key: backoff, no flood",
		sump: "vm",
		setup: () => fx("vm-run", "scn-la-1", "quick"),
		cleanup: () => {
			fx("vm-rm", "scn-la-1");
			fx("vm-unauthorize");
		},
		async run(t) {
			await A.openStreams(t.ctx);
			const id = await A.addSshStream(t.ctx, {
				target: vmSelf(t),
				authorize: onVmKey,
			});
			await A.setFollowed(t.ctx, { stream: id, follow: ["scn-la-1"] });
			const w = await t.watch(20);
			await t.expect({ where: "vm", w, stream: id, name: "scn-la-1", min: 3 });
			// The key goes; the restart ends the follower's open session, so every
			// reader has to connect again.
			// From 2 s after the removal: a login under way while the file was
			// rewritten may still be accepted (sshd read it before).
			fx("vm-unauthorize");
			await A.pause(2_000);
			const since = fx("vm-now");
			fx("vm-restart", "scn-la-1");
			await t.watch(180);
			const lines = fx("vm-sshd-from", since).split("\n").filter(Boolean);
			const stuck = lines.filter((l) =>
				/Timeout before authentication|Maxstartups|penalty/i.test(l),
			);
			const tries = lines.filter((l) =>
				/Connection closed by|Failed publickey|Disconnected from|Received disconnect/.test(
					l,
				),
			);
			t.note(
				`sshd, 3 minutes after the key went: ${lines.length} lines about the Sump, ${tries.length} refused connections`,
			);
			t.check(
				stuck.length === 0,
				`sshd held or dropped the Sump's connections: ${stuck.slice(0, 3).join(" | ")}`,
			);
			t.check(
				tries.length <= 20,
				`${tries.length} connections in 3 minutes, more than the backoff allows`,
			);
			t.check(
				!lines.some((l) => /Accepted publickey/.test(l)),
				"the Sump still logged in without its key",
			);
		},
	},
	{
		id: "A14",
		title:
			"Install a Sump with an image the host cannot get: it fails, nothing left",
		sump: "vm",
		install: false,
		async run(t) {
			let error = "";
			try {
				await A.newLogSump(t.ctx, {
					...VM_SUMP,
					image: "ghcr.io/cantica-tech/correlate-sump:0.0.0-none",
				});
			} catch (e) {
				error = e.message;
			}
			t.note(`New Log Sump said: ${error || "(it installed)"}`);
			t.check(
				/get the Sump's image/.test(error),
				"the install did not fail at getting the image",
			);
			await A.dismissDialogs(t.ctx);
			// The runner then checks that no ~/.correlate-sump is left (br-SUMP-000007-sJpO9KMY).
		},
	},
	{
		id: "A15",
		title:
			"Install where another user's Sump runs: refused, that Sump and the host left as they were",
		sump: "vm",
		install: false,
		// Another OS user's Sump is Compose project correlate-sump to Docker,
		// whatever their folder; a stand-in carries its label (BUG-000118-sJpO9KMY).
		setup: () => fx("vm-stand-in-sump", "scn-other-sump"),
		cleanup: () => fx("vm-rm", "scn-other-sump"),
		async run(t) {
			let error = "";
			try {
				await A.newLogSump(t.ctx, VM_SUMP);
			} catch (e) {
				error = e.message;
			}
			t.note(`New Log Sump said: ${error || "(it installed)"}`);
			t.check(
				/already has a Log Sump/.test(error),
				"the install was not refused",
			);
			t.check(
				/Nothing was changed on the host/.test(error),
				"the refusal does not say the host is unchanged",
			);
			await A.dismissDialogs(t.ctx);
			const left = fx("vm-status");
			t.check(
				/scn-other-sump/.test(left),
				"the other Sump's container is gone",
			);
			// The runner then checks that no ~/.correlate-sump was made (br-SUMP-000007-sJpO9KMY).
		},
	},

	// --- B. loggingalot in the VM ----------------------------------------------
	// B01 to B03 and B07 read the VM over SSH, which may only start inside the
	// VM: their Sump is in the VM. B04 to B06 relay elsewhere, read by the VM's Sump.
	{
		id: "B01",
		title:
			"A Sump in the VM: an SSH stream to the VM itself; follow its loggingalot; remove the stream",
		sump: "vm",
		needs: ["vm"],
		setup: () => fx("vm-run", "scn-vm-la", "quick"),
		cleanup: () => fx("vm-rm", "scn-vm-la"),
		async run(t) {
			await A.openStreams(t.ctx);
			const id = await A.addSshStream(t.ctx, {
				target: vmSelf(t),
				authorize: onVmKey,
			});
			await A.setFollowed(t.ctx, { stream: id, follow: ["scn-vm-la"] });
			const w = await t.watch(30);
			await t.expect({ w, stream: id, name: "scn-vm-la", where: "vm", min: 5 });
			await A.removeStream(t.ctx, vmSelf(t), id);
			await A.pause(5_000);
			const after = await t.watch(20);
			await t.expectNone({ w: after, stream: id, name: "scn-vm-la" });
		},
	},
	{
		id: "B02",
		title:
			"Filebeat inside the VM relays loggingalot; a Sump in the VM follows it over SSH",
		sump: "vm",
		needs: ["vm"],
		setup: () => {
			fx("vm-run", "scn-vm-la", "quick");
			fx("vm-filebeat", "scn-vm-fb", "message.yml", "scn-vm-la");
		},
		cleanup: () => fx("vm-rm", "scn-vm-fb", "scn-vm-la"),
		async run(t) {
			await A.openStreams(t.ctx);
			const id = await A.addSshStream(t.ctx, {
				target: vmSelf(t),
				authorize: onVmKey,
			});
			await A.setFollowed(t.ctx, { stream: id, follow: ["scn-vm-fb"] });
			const w = await t.watch(40);
			await t.expect({
				w,
				stream: id,
				name: "scn-vm-fb",
				origin: "scn-vm-la",
				where: "vm",
				lagS: 12,
				min: 5,
			});
		},
	},
	{
		id: "B03",
		title:
			"A Sump in the VM, two SSH streams at once: the VM's loggingalot and the host's",
		sump: "vm",
		needs: ["vm"],
		setup: () => {
			fx("run", "scn-la-1", "quick");
			fx("vm-run", "scn-vm-la", "quick");
		},
		cleanup: () => {
			fx("rm", "scn-la-1");
			fx("vm-rm", "scn-vm-la");
			fx("unauthorize");
		},
		async run(t) {
			await A.openStreams(t.ctx);
			const vm = await A.addSshStream(t.ctx, {
				target: vmSelf(t),
				authorize: onVmKey,
			});
			await A.setFollowed(t.ctx, { stream: vm, follow: ["scn-vm-la"] });
			await A.openStreams(t.ctx); // following closes the dialog
			const host = await A.addSshStream(t.ctx, {
				target: `${USER}@${t.env.bridgeIp}`,
				authorize: onHostKey,
			});
			await A.setFollowed(t.ctx, { stream: host, follow: ["scn-la-1"] });
			const w = await t.watch(30);
			await t.expect({ w, stream: vm, name: "scn-vm-la", where: "vm", min: 5 });
			await t.expect({ w, stream: host, name: "scn-la-1", min: 5 });
		},
	},
	{
		id: "B04",
		title:
			"The VM's loggingalot logs to a Filebeat in the VM by syslog; follow Filebeat",
		sump: "vm",
		needs: ["vm"],
		// A Filebeat of the suite's own runs in the VM (on the host only the
		// host's own may run), taking syslog on the VM's Docker bridge.
		setup: () => {
			fx("vm-filebeat-syslog", "scn-vm-fb-syslog");
			fx(
				"vm-run",
				"scn-vm-la-syslog",
				"quick",
				"--log-driver",
				"syslog",
				"--log-opt",
				"syslog-address=tcp://172.17.0.1:5514",
				"--log-opt",
				"syslog-format=rfc5424",
			);
		},
		cleanup: () => {
			fx("vm-rm", "scn-vm-la-syslog");
			fx("vm-rm", "scn-vm-fb-syslog");
		},
		async run(t) {
			await A.follow(t.ctx, SELF, ["scn-vm-fb-syslog"]);
			const w = await t.watch(40);
			await t.expect({
				w,
				stream: SELF,
				name: "scn-vm-fb-syslog",
				origin: "scn-vm-la-syslog",
				where: "vm",
				mode: "contains",
				lagS: 12,
				min: 5,
			});
		},
	},
	{
		id: "B05",
		title:
			"Filebeat in the VM writes to a folder shared with the host; follow its tail there",
		sump: "vm",
		needs: ["vm"],
		setup: () => {
			fx("vm-mount");
			fx("tail", "scn-tail");
			fx("vm-run", "scn-vm-la", "quick");
			fx(
				"vm-filebeat",
				"scn-vm-fb-file",
				"file.yml",
				"scn-vm-la",
				"-v",
				"/shared:/shared",
			);
		},
		cleanup: () => {
			fx("vm-rm", "scn-vm-fb-file", "scn-vm-la");
			fx("rm", "scn-tail");
			fx("unauthorize");
		},
		async run(t) {
			// The tail runs on the host: the VM's Sump reads it over SSH.
			const id = await followOnHost(t, ["scn-tail"]);
			const w = await t.watch(45);
			await t.expect({
				w,
				stream: id,
				name: "scn-tail",
				origin: "scn-vm-la",
				where: "vm",
				lagS: 15,
				min: 5,
			});
		},
	},
	{
		id: "B06",
		title: "Filebeat in the VM ships to Logstash on the host; follow Logstash",
		sump: "vm",
		needs: ["vm"],
		setup: () => {
			fx("logstash", "scn-logstash");
			fx("vm-run", "scn-vm-la", "quick");
			fx("vm-filebeat", "scn-vm-fb-ls", "logstash.yml", "scn-vm-la");
		},
		cleanup: () => {
			fx("vm-rm", "scn-vm-fb-ls", "scn-vm-la");
			fx("rm", "scn-logstash");
			fx("unauthorize");
		},
		async run(t) {
			await A.pause(30_000); // Logstash takes its time to listen
			// Logstash runs on the host: the VM's Sump reads it over SSH.
			const id = await followOnHost(t, ["scn-logstash"]);
			const w = await t.watch(45);
			await t.expect({
				w,
				stream: id,
				name: "scn-logstash",
				origin: "scn-vm-la",
				where: "vm",
				lagS: 15,
				min: 5,
			});
		},
	},
	{
		id: "B07",
		title:
			"A Sump in the VM makes a sub-Sump on the host from its SSH stream; follow loggingalot through it",
		sump: "vm",
		needs: ["vm"],
		// A sub-Sump in the VM would need SSH into the VM from the host: the
		// other way round, the VM's Sump promotes its stream to the host.
		setup: () => fx("run", "scn-la-1", "quick"),
		// Uninstalling the VM's Sump removes its sub-Sump; stopped before then,
		// the sub-Sump stays on the host: removed here, the suite's own only.
		cleanup: () => {
			fx("rm", "scn-la-1");
			fx("rm-scn-subsumps");
			fx("unauthorize");
		},
		async run(t) {
			const target = `${USER}@${t.env.bridgeIp}`;
			await A.openStreams(t.ctx);
			const id = await A.addSshStream(t.ctx, { target, authorize: onHostKey });
			await A.setFollowed(t.ctx, { stream: id, follow: ["scn-la-1"] });
			await A.promote(t.ctx, target);
			await A.pause(10_000);
			await A.follow(t.ctx, id, ["scn-la-1"]);
			const w = await t.watch(40);
			await t.expect({ w, stream: id, name: "scn-la-1", lagS: 10, min: 5 });
		},
	},

	// --- C. The VM's Sump, reading a log-sump --------------------------------------
	{
		id: "C01",
		title: "log-sump on the host watches the host over SSH; the VM's Sump follows through it",
		sump: "vm",
		needs: ["logsump"],
		// log-sump runs `sudo docker` on every host it watches (its br-CONN-004).
		requires: () =>
			fx("sudo-docker") === "yes"
				? null
				: "log-sump runs `sudo docker` there, and sudo on the host asks for a password",
		setup: (env) => {
			fx("authorize", fx("logsump-pub"));
			fx("run", "scn-la-1", "quick");
			fx("logsump", "scn-logsump", "18081", "scn-host", HOST, USER);
			fx("logsump-key", "scn-logsump", env.apiKey, "scn-host");
		},
		cleanup: () => {
			fx("rm", "scn-logsump", "scn-la-1");
			fx("unauthorize");
		},
		async run(t) {
			await A.openStreams(t.ctx);
			const id = await A.addLogSumpStream(t.ctx, {
				// The VM's Sump reaches the host at its address on Multipass's bridge.
				url: `http://${t.env.bridgeIp}:18081`,
				apiKey: t.env.apiKey,
				hostId: "scn-host",
			});
			await A.setFollowed(t.ctx, { stream: id, follow: ["scn-la-1"] });
			const w = await t.watch(45);
			await t.expect({ w, stream: id, name: "scn-la-1", lagS: 15, min: 5 });
		},
	},
	{
		id: "C02",
		title:
			"log-sump inside the VM watches the VM; the VM's Sump reads it; remove the stream",
		sump: "vm",
		needs: ["vm", "logsump"],
		// Its SSH to the VM starts inside the VM (log-sump there); the VM's
		// Sump reads log-sump over HTTP.
		setup: (env) => {
			fx("vm-run", "scn-vm-la", "quick");
			fx("vm-logsump", "scn-vm-logsump", "18082", "scn-vm");
			fx("vm-logsump-key", "scn-vm-logsump", env.apiKey, "scn-vm");
		},
		cleanup: () => fx("vm-rm", "scn-vm-logsump", "scn-vm-la"),
		async run(t) {
			await A.openStreams(t.ctx);
			const id = await A.addLogSumpStream(t.ctx, {
				url: `http://${t.env.vmIp}:18082`,
				apiKey: t.env.apiKey,
				hostId: "scn-vm",
			});
			await A.setFollowed(t.ctx, { stream: id, follow: ["scn-vm-la"] });
			const w = await t.watch(45);
			await t.expect({
				w,
				stream: id,
				name: "scn-vm-la",
				where: "vm",
				lagS: 15,
				min: 5,
			});
			// A log-sump stream is removed like any other (BUG-000114-sJpO9KMY).
			await A.removeStream(t.ctx, "scn-vm (log-", id);
			await A.pause(5_000);
			const after = await t.watch(20);
			await t.expectNone({ w: after, stream: id, name: "scn-vm-la" });
		},
	},
	{
		id: "C03",
		title:
			"log-sump inside the VM watches the VM; the VM's Sump reads it at the VM's address",
		sump: "vm",
		needs: ["vm", "logsump"],
		setup: (env) => {
			fx("vm-run", "scn-vm-la", "quick");
			fx("vm-logsump", "scn-vm-logsump", "18082", "scn-vm-self");
			fx("vm-logsump-key", "scn-vm-logsump", env.apiKey, "scn-vm-self");
		},
		cleanup: () => fx("vm-rm", "scn-vm-logsump", "scn-vm-la"),
		async run(t) {
			await A.openStreams(t.ctx);
			const id = await A.addLogSumpStream(t.ctx, {
				url: `http://${t.env.vmIp}:18082`,
				apiKey: t.env.apiKey,
				hostId: "scn-vm-self",
			});
			await A.setFollowed(t.ctx, { stream: id, follow: ["scn-vm-la"] });
			const w = await t.watch(45);
			await t.expect({
				w,
				stream: id,
				name: "scn-vm-la",
				where: "vm",
				lagS: 15,
				min: 5,
			});
		},
	},

	// --- D. A Sump inside the VM (the app reaches it through a tunnel) ------------
	{
		id: "D01",
		title: "Install a Sump in the VM; follow its own host's loggingalot",
		sump: "vm",
		needs: ["vm"],
		setup: () => fx("vm-run", "scn-vm-la", "quick"),
		cleanup: () => fx("vm-rm", "scn-vm-la"),
		async run(t) {
			await A.follow(t.ctx, SELF, ["scn-vm-la"]);
			const w = await t.watch(30);
			await t.expect({
				w,
				stream: SELF,
				name: "scn-vm-la",
				where: "vm",
				min: 5,
			});
			const seen = await A.lookAround(t.ctx);
			t.check(seen.pill === "up", `the Sump dot is ${seen.pill}`);
			t.note(
				`the host heading reads "${seen.heading}" (the app reaches this Sump as 127.0.0.1 through the tunnel)`,
			);
		},
	},
	{
		id: "D02",
		title: "A Sump in the VM follows Filebeat in the VM relaying loggingalot",
		sump: "vm",
		needs: ["vm"],
		setup: () => {
			fx("vm-run", "scn-vm-la", "quick");
			fx("vm-filebeat", "scn-vm-fb", "message.yml", "scn-vm-la");
		},
		cleanup: () => fx("vm-rm", "scn-vm-fb", "scn-vm-la"),
		async run(t) {
			await A.follow(t.ctx, SELF, ["scn-vm-fb"]);
			const w = await t.watch(40);
			await t.expect({
				w,
				stream: SELF,
				name: "scn-vm-fb",
				origin: "scn-vm-la",
				where: "vm",
				lagS: 12,
				min: 5,
			});
		},
	},
	{
		id: "D03",
		title:
			"A Sump in the VM follows the host's loggingalot over SSH (the other way round)",
		sump: "vm",
		needs: ["vm"],
		setup: () => fx("run", "scn-la-1", "quick"),
		cleanup: () => {
			fx("rm", "scn-la-1");
			fx("unauthorize");
		},
		async run(t) {
			await A.openStreams(t.ctx);
			const id = await A.addSshStream(t.ctx, {
				target: `${USER}@${t.env.bridgeIp}`,
				authorize: onHostKey,
			});
			await A.setFollowed(t.ctx, { stream: id, follow: ["scn-la-1"] });
			const w = await t.watch(30);
			await t.expect({ w, stream: id, name: "scn-la-1", min: 5 });
		},
	},
	{
		id: "D04",
		title:
			"A Sump in the VM reads the VM's own log-sump (which watches the VM)",
		sump: "vm",
		needs: ["vm", "logsump"],
		setup: (env) => {
			fx("vm-run", "scn-vm-la", "quick");
			fx("vm-logsump", "scn-vm-logsump", "18082", "scn-vm");
			fx("vm-logsump-key", "scn-vm-logsump", env.apiKey, "scn-vm");
		},
		cleanup: () => fx("vm-rm", "scn-vm-logsump", "scn-vm-la"),
		async run(t) {
			await A.openStreams(t.ctx);
			const id = await A.addLogSumpStream(t.ctx, {
				url: `http://${t.env.vmIp}:18082`,
				apiKey: t.env.apiKey,
				hostId: "scn-vm",
			});
			await A.setFollowed(t.ctx, { stream: id, follow: ["scn-vm-la"] });
			const w = await t.watch(45);
			await t.expect({
				w,
				stream: id,
				name: "scn-vm-la",
				where: "vm",
				lagS: 15,
				min: 5,
			});
		},
	},
	{
		id: "D05",
		title:
			"Install a Sump in the VM without Docker Compose: told plainly, nothing left",
		sump: "vm",
		install: false,
		setup: () => fx("vm-compose", "off"),
		cleanup: () => fx("vm-compose", "on"),
		async run(t) {
			let error = "";
			try {
				await A.newLogSump(t.ctx, {
					host: "127.0.0.1",
					user: "ubuntu",
					port: TUNNEL_PORT,
				});
			} catch (e) {
				error = e.message;
			}
			t.note(`New Log Sump said: ${error || "(it installed)"}`);
			t.check(
				/Docker Compose v2 is not installed/.test(error),
				"the install did not say Compose is missing",
			);
			t.check(
				!/unknown shorthand flag/.test(error),
				"the install gave Docker's raw error",
			);
			await A.dismissDialogs(t.ctx);
			// The runner then checks that nothing is left in the VM (br-SUMP-000012-sJpO9KMY).
		},
	},

	// --- N. No Docker on this computer: only SSH and a .tar.gz image --------------
	{
		id: "N01",
		title:
			"No Docker here: install from the .tar.gz over SSH, follow a loggingalot line by line, uninstall",
		sump: "vm",
		noDocker: true,
		// The host must load the image from the file, not find it already there.
		setup: (env) => {
			rmGzImage(env);
			fx("vm-run", "scn-la-1", "quick");
		},
		cleanup: (env) => {
			fx("vm-rm", "scn-la-1");
			rmGzImage(env);
		},
		async run(t) {
			await checkNoDockerHere(t);
			const image = vmSumpImage();
			t.say(`the VM's Sump runs ${image}`);
			t.check(
				image === t.env.imageGzTag,
				`the Sump runs ${image || "nothing"}, not ${t.env.imageGzTag} from the file`,
			);
			await A.follow(t.ctx, SELF, ["scn-la-1"]);
			const w = await t.watch(30);
			await t.expect({ where: "vm", w, stream: SELF, name: "scn-la-1", min: 5 });
			const seen = await A.lookAround(t.ctx);
			t.check(seen.pill === "up", `the Sump dot is ${seen.pill}`);
			// The runner then uninstalls it, still without Docker here, and checks
			// that nothing is left in the VM.
		},
	},
	{
		id: "N02",
		title:
			"No Docker here, the default image the host cannot pull: told to use an image file, nothing left",
		sump: "vm",
		noDocker: true,
		install: false,
		// The version's image, as the host cannot get it; this computer cannot
		// copy it over either (br-SUMP-000007-sJpO9KMY).
		appEnv: {
			CORRELATE_SUMP_IMAGE: "ghcr.io/cantica-tech/correlate-sump:0.0.0-none",
		},
		async run(t) {
			await checkNoDockerHere(t);
			let error = "";
			try {
				await A.newLogSump(t.ctx, VM_SUMP);
			} catch (e) {
				error = e.message;
			}
			t.note(`New Log Sump said: ${error || "(it installed)"}`);
			t.check(
				/this computer has no Docker to copy it over SSH/.test(error),
				"the install did not say this computer cannot copy the image",
			);
			t.check(
				/\.tar or \.tar\.gz image file/.test(error),
				"the install did not advise an image file",
			);
			t.check(
				!/Pull or build/.test(error),
				"the install advised pulling or building the image here",
			);
			await A.dismissDialogs(t.ctx);
			// The runner then checks that no ~/.correlate-sump is left.
		},
	},
	{
		id: "N03",
		title:
			"No Docker here: a Sump from the .tar.gz, an SSH stream to its host; follow, then remove the stream",
		sump: "vm",
		noDocker: true,
		setup: (env) => {
			rmGzImage(env);
			fx("vm-run", "scn-la-1", "quick");
		},
		cleanup: (env) => {
			fx("vm-rm", "scn-la-1");
			fx("vm-unauthorize");
			rmGzImage(env);
		},
		async run(t) {
			await checkNoDockerHere(t);
			await A.openStreams(t.ctx);
			const id = await A.addSshStream(t.ctx, {
				target: vmSelf(t),
				authorize: onVmKey,
			});
			await A.setFollowed(t.ctx, { stream: id, follow: ["scn-la-1"] });
			const w = await t.watch(30);
			await t.expect({ where: "vm", w, stream: id, name: "scn-la-1", min: 5 });
			await A.removeStream(t.ctx, vmSelf(t), id);
			await A.pause(5_000);
			const after = await t.watch(20);
			await t.expectNone({ w: after, stream: id, name: "scn-la-1" });
		},
	},
	{
		id: "N04",
		title:
			"Docker here but refused at the first start: install from the .tar.gz, follow line by line, uninstall; no docker run",
		sump: "vm",
		refuseDocker: true,
		setup: (env) => {
			rmGzImage(env);
			fx("vm-run", "scn-la-1", "quick");
		},
		cleanup: (env) => {
			fx("vm-rm", "scn-la-1");
			rmGzImage(env);
		},
		async run(t) {
			await checkDockerRefused(t);
			const image = vmSumpImage();
			t.check(
				image === t.env.imageGzTag,
				`the Sump runs ${image || "nothing"}, not ${t.env.imageGzTag} from the file`,
			);
			await A.follow(t.ctx, SELF, ["scn-la-1"]);
			const w = await t.watch(30);
			await t.expect({ where: "vm", w, stream: SELF, name: "scn-la-1", min: 5 });
			// The runner uninstalls, then fails the scenario if the app ran docker.
		},
	},
	{
		id: "N06",
		title:
			"Docker refused at the first start, no Sump: a project named, then Add Log Sump… opens; filled in, it installs from the .tar.gz into that project; followed line by line",
		sump: "vm",
		refuseDocker: true,
		firstStartSump: true,
		setup: (env) => {
			rmGzImage(env);
			fx("vm-run", "scn-la-1", "quick");
		},
		cleanup: (env) => {
			fx("vm-rm", "scn-la-1");
			rmGzImage(env);
		},
		async run(t) {
			t.check(t.ctx.firstStartSump, "the first start did not open Add Log Sump…");
			if (!t.ctx.firstStartSump) return;
			await t.ctx.shot("1-first-start-sump");
			const row = await A.newLogSump(t.ctx, {
				...VM_SUMP,
				imageFile: t.imageFile,
				opened: true,
			});
			await t.ctx.shot("2-project");
			const image = vmSumpImage();
			t.check(
				image === t.env.imageGzTag,
				`the Sump runs ${image || "nothing"}, not ${t.env.imageGzTag} from the file`,
			);
			t.onSump(row);
			await A.follow(t.ctx, SELF, ["scn-la-1"]);
			const w = await t.watch(30);
			await t.expect({ where: "vm", w, stream: SELF, name: "scn-la-1", min: 5 });
			// The runner uninstalls, then fails the scenario if the app ran docker.
		},
	},
	{
		id: "N05",
		title:
			"Docker here but refused, the default image the host cannot pull: not copied from here, told to use an image file",
		sump: "vm",
		refuseDocker: true,
		install: false,
		appEnv: {
			CORRELATE_SUMP_IMAGE: "ghcr.io/cantica-tech/correlate-sump:0.0.0-none",
		},
		async run(t) {
			await checkDockerRefused(t);
			let error = "";
			try {
				await A.newLogSump(t.ctx, VM_SUMP);
			} catch (e) {
				error = e.message;
			}
			t.note(`New Log Sump said: ${error || "(it installed)"}`);
			t.check(
				/cannot be copied from this computer/.test(error),
				"the install did not say the image cannot be copied from here",
			);
			t.check(
				/\.tar or \.tar\.gz image file/.test(error),
				"the install did not advise an image file",
			);
			t.check(
				!/Pull or build/.test(error),
				"the install advised pulling or building the image here",
			);
			await A.dismissDialogs(t.ctx);
		},
	},

	// --- L. The Sump's own log, followed over SSH (REQ-000123) ---------------------
	{
		id: "U01",
		title:
			"Upgrade… a Sump of an older version: recreated over SSH with the app's image, its records and following kept",
		sump: "vm",
		oldImage: true,
		// The app's own image is the suite's: the host cannot pull it, so the
		// upgrade copies it over SSH, as an install does.
		appEnv: { CORRELATE_SUMP_IMAGE: "scn-correlate-sump:nodocker" },
		setup: () => fx("vm-run", "scn-la-1", "quick"),
		cleanup: () => {
			fx("vm-rm", "scn-la-1");
			// The old image, which the uninstall's `down --rmi all` does not know.
			inVm(
				"docker image rm scn-correlate-sump:old scn-correlate-sump:nodocker >/dev/null 2>&1; true",
			);
		},
		async run(t) {
			const ctx = t.ctx;
			await A.follow(ctx, SELF, ["scn-la-1"]);
			const w = await t.watch(20);
			await t.expect({ where: "vm", w, stream: SELF, name: "scn-la-1", min: 3 });
			const state = await A.waitRowState(ctx, t.sumpRow, /needs upgrading/, true, 120_000);
			t.say(`before: ${state}`);
			const volume = inVm("docker volume ls -q | grep -i correlate-sump; true");
			const said = await A.upgrade(ctx, t.sumpRow);
			t.say(`the app said: ${said}`);
			t.check(
				/^Upgraded .+ to 0\.1\.\d+; its records were kept\.$/.test(said),
				`the upgrade said "${said}"`,
			);
			const image = inVm(
				"grep 'image:' ~/.correlate-sump/docker-compose.yml; docker ps --filter label=com.docker.compose.project=correlate-sump --format '{{.Image}}'",
			);
			t.say(`in the VM: ${image.replace(/\n/g, " | ")}`);
			t.check(
				/scn-correlate-sump:nodocker"?\s*\n\s*scn-correlate-sump:nodocker/.test(image),
				`the Sump does not run the app's image: ${image}`,
			);
			t.check(
				inVm("docker volume ls -q | grep -i correlate-sump; true") === volume,
				"its data volume changed",
			);
			const readers = inVm(
				"docker ps -a --format '{{.Names}}' | grep '^correlate-sump-host-' | wc -l",
			).trim();
			t.check(readers === "1", `${readers} host reader containers, not 1`);
			const after = await A.waitRowState(ctx, t.sumpRow, /needs upgrading/, false, 120_000);
			t.say(`after: ${after}`);
			// What it kept before is still there, and it follows on.
			const kept = await A.records(ctx, `${SELF}/scn-la-1`, w.since, w.until);
			t.check(kept.length >= 3, `${kept.length} record(s) of before the upgrade left`);
			const w2 = await t.watch(20);
			await t.expect({ where: "vm", w: w2, stream: SELF, name: "scn-la-1", min: 3 });
		},
	},
	{
		id: "U02",
		title:
			"Upgrade… from a local image file: a wrong one changes nothing, the release's .tar is loaded (not pulled) and run",
		sump: "vm",
		// The user's own Sump runs on the host: this scenario stays in the VM.
		hostUntouched: true,
		install: false,
		setup: () => {
			// The app's image must come from the file, so the VM must not have it yet.
			inVm(`docker image rm ${U02_NEW} >/dev/null 2>&1; true`);
		},
		cleanup: () => {
			inVm(
				`docker image rm ${U02_OLD} ${U02_NEW} scn-correlate-sump:old >/dev/null 2>&1; true`,
			);
		},
		requires: () =>
			existsSync(U02_FILE)
				? existsSync(U02_WRONG)
					? null
					: `no ${U02_WRONG} (run a U01 once to make it)`
				: `no ${U02_FILE} (gh release download v${APP_VERSION} -p 'correlate-sump-${APP_VERSION}-linux-amd64.tar' -D build)`,
		async run(t) {
			const ctx = t.ctx;
			// A Sump of the previous release in the VM, through the tunnel.
			const row = await A.newLogSump(ctx, {
				host: "127.0.0.1",
				user: "ubuntu",
				port: TUNNEL_PORT,
				image: U02_OLD,
			});
			t.onSump(row);
			t.sumpRow = row;
			const state = await A.waitRowState(ctx, row, /needs upgrading/, true, 120_000);
			t.say(`before: ${state}`);
			const compose = () =>
				inVm(
					"grep 'image:' ~/.correlate-sump/docker-compose.yml; docker ps --filter label=com.docker.compose.project=correlate-sump --format '{{.Image}}'",
				).replace(/\n/g, " | ");
			const volume = inVm("docker volume ls -q | grep -i correlate-sump; true");
			const before = compose();
			t.say(`in the VM: ${before}`);

			// 1. A file holding another image: refused, nothing changed.
			const wrong = await A.upgradeFrom(ctx, row, U02_WRONG);
			t.say(`the app said: ${wrong}`);
			t.check(
				new RegExp(
					`^Could not upgrade .+: load the image file on the host: the file holds scn-correlate-sump:old, not this app's image ghcr\\.io/cantica-tech/correlate-sump:${APP_VERSION_RE}; choose the file of version ${APP_VERSION_RE}\\.$`,
				).test(wrong ?? ""),
				`the wrong file's upgrade said "${wrong}"`,
			);
			t.check(compose() === before, `the Sump changed after a wrong file: ${compose()}`);
			await A.waitRowState(ctx, row, /needs upgrading/, true, 60_000);

			// 2. The release's file: loaded in the VM, then run.
			const since = inVm("date +%s");
			const said = await A.upgradeFrom(ctx, row, U02_FILE);
			t.say(`the app said: ${said}`);
			t.check(
				new RegExp(`^Upgraded .+ to ${APP_VERSION_RE}; its records were kept\\.$`).test(said ?? ""),
				`the upgrade said "${said}"`,
			);
			const after = compose();
			t.say(`in the VM: ${after}`);
			t.check(
				new RegExp(
					`correlate-sump:${APP_VERSION_RE}"? \\| ghcr\\.io/cantica-tech/correlate-sump:${APP_VERSION_RE}`,
				).test(after),
				`the Sump does not run ${APP_VERSION}: ${after}`,
			);
			const events = inVm(
				`docker events --since ${since} --until $(date +%s) --filter type=image --format '{{.Action}} {{.Actor.ID}}'`,
			);
			t.say(`image events: ${events.replace(/\n/g, " | ")}`);
			t.check(/^load /m.test(events), "no image was loaded in the VM");
			t.check(!/^pull /m.test(events), "the VM pulled an image");
			t.check(
				inVm("docker volume ls -q | grep -i correlate-sump; true") === volume,
				"its data volume changed",
			);
			const done = await A.waitRowState(ctx, row, /needs upgrading/, false, 120_000);
			t.say(`after: ${done}`);
		},
	},
	{
		id: "L01",
		title:
			"The host Sump's own log followed over SSH: every line once, on after a restart, Show Sump Log",
		sump: "vm",
		run: followSumpLog,
	},
	{
		id: "L02",
		title:
			"No Docker here: a Sump from the .tar.gz, its own log followed over SSH, on after a restart",
		sump: "vm",
		noDocker: true,
		setup: (env) => rmGzImage(env),
		cleanup: (env) => rmGzImage(env),
		run: followSumpLog,
	},

	// --- P. The log panels: records collapsed, ANSI drawn (REQ-000124) ---------------
	{
		id: "P01",
		title:
			"A traceback collapsed to its first line, opened and closed by its mark; ANSI colours drawn, no code shown",
		sump: "vm",
		// The Sump from the .tar.gz the suite builds from server/: this tree's Sump.
		noDocker: true,
		setup: (env) => {
			rmGzImage(env);
			fx("vm-run", "scn-la-exc", "exceptions");
			fx("vm-run", "scn-la-ansi", "ansi");
		},
		cleanup: (env) => {
			fx("vm-rm", "scn-la-exc");
			fx("vm-rm", "scn-la-ansi");
			rmGzImage(env);
		},
		run: logPanels,
	},
	{
		id: "P02",
		title:
			"Open All Records shows every traceback in full, new ones too; a mark closes one; Close All closes them",
		sump: "vm",
		// The Sump from the .tar.gz the suite builds from server/: this tree's Sump.
		noDocker: true,
		setup: (env) => {
			rmGzImage(env);
			fx("vm-run", "scn-la-exc", "exceptions");
		},
		cleanup: (env) => {
			fx("vm-rm", "scn-la-exc");
			rmGzImage(env);
		},
		run: openAll,
	},
	{
		id: "W01",
		title:
			"The Setup Wizard sets a project up in the VM: a Sump from the image file, its own stream following a container; saved as a script with no secret",
		sump: "vm",
		noDocker: true,
		// The wizard installs the Sump itself.
		install: false,
		setup: (env) => {
			rmGzImage(env);
			fx("vm-run", "scn-la-exc", "exceptions");
		},
		cleanup: (env) => {
			fx("vm-rm", "scn-la-exc");
			rmGzImage(env);
		},
		run: setupWizard,
	},
	// --- K. A Sump kept on its host until its deployer removes it (REQ-000132) ------
	{
		id: "K01",
		title:
			"A kept Sump: Remove takes it out first (it keeps running), Add to brings it back, then Remove uninstalls it",
		sump: "vm",
		// This tree's Sump, from the .tar.gz the suite builds from server/.
		noDocker: true,
		install: false,
		setup: (env) => rmGzImage(env),
		cleanup: (env) => {
			// A kept Sump left by a failure: the runner's Delete would only take it out.
			inVm(
				"cd ~/.correlate-sump 2>/dev/null && docker compose -p correlate-sump down -v --rmi all >/dev/null 2>&1; rm -rf ~/.correlate-sump; true",
			);
			rmGzImage(env);
		},
		async run(t) {
			const { ctx } = t;
			const project = "scn-K01";
			let row = await A.newLogSump(ctx, { ...VM_SUMP, imageFile: t.imageFile, kept: true });
			const summary = await A.sumpSummary(ctx);
			t.say(`the Sump says: ${JSON.stringify(summary)}`);
			t.check(summary.kept === true, "it is not kept");
			t.check(summary.deployer === summary.you, `its deployer is ${summary.deployer}, not ${summary.you}`);
			const items = await A.menuItems(ctx, row.locator("> .pn-row").first());
			const item = (label) => items.find((i) => i.label === label);
			t.say(`its menu: ${items.map((i) => `${i.label}${i.disabled ? " (off)" : ""}`).join(", ")}`);
			t.check(item("Remove Log Sump…")?.disabled === false, "Remove Log Sump… is not offered");
			await A.rowMenu(ctx, row.locator("> .pn-row").first(), "Sump Settings…");
			const keep = ctx.main.locator("#us-keep");
			await keep.waitFor({ state: "visible" });
			t.check((await keep.textContent()) === "Don't Keep on Host", "no Don't Keep on Host");
			await A.dismissDialogs(ctx);
			// The way chosen on opening: it only leaves the project, and keeps running on its host.
			const container = vmSumpContainer();
			await A.rowMenu(ctx, row.locator("> .pn-row").first(), "Remove Log Sump…");
			const confirm = ctx.main.locator("#dlg-confirm-delete");
			await confirm.waitFor({ state: "visible" });
			const said = (await confirm.textContent()) ?? "";
			t.check(/kept on its host by you: it keeps running there/.test(said), `the confirmation says: ${said}`);
			t.check(!/is uninstalled from its host/.test(said), "the confirmation says it is uninstalled");
			await confirm.locator("button").last().click();
			await row.waitFor({ state: "detached", timeout: 60_000 });
			await A.pause(5_000);
			t.say(`after taking it out: the VM's Sump container ${vmSumpContainer() || "(none)"}`);
			t.check(vmSumpContainer() === container && container !== "", "its container is gone or changed");
			const after = await A.sumpSummary(ctx);
			t.check(after.kept === true, "it no longer answers as kept");
			// Add to the project again, from the status bar, then uninstall it.
			await A.pillMenu(ctx, `Add to ${project}`);
			row = ctx.panel.locator('[role="treeitem"][aria-label*="127.0.0.1"]').first();
			await row.waitFor({ timeout: 30_000 });
			t.say("added back to the project from the status bar");
			await A.rowMenu(ctx, row.locator("> .pn-row").first(), "Remove Log Sump…");
			await confirm.waitFor({ state: "visible" });
			await confirm.locator('input[name="remove-way"]').last().check();
			const removing = (await confirm.textContent()) ?? "";
			t.check(/Remove \S*127\.0\.0\.1\s*\?/.test(removing), `the confirmation says: ${removing}`);
			t.check(/is uninstalled from its host/.test(removing), "the confirmation does not say it is uninstalled");
			await confirm.locator("button").last().click();
			await row.waitFor({ state: "detached", timeout: 10 * 60_000 });
			t.say(`after uninstalling it: the VM's Sump container ${vmSumpContainer() || "(none)"}`);
			t.check(vmSumpContainer() === "", "its container still runs");
			t.check(inVm("test -d ~/.correlate-sump && echo there || echo gone") === "gone", "its folder is still there");
		},
	},

	// --- E. Events: a firing records around it, before it or after it (REQ-000131) ---
	// Every E scenario's Sump is this tree's (the .tar.gz the suite builds from
	// server/), in the VM; its containers are the suite's steady instances,
	// which log one line a second and an exception only when asked.
	{
		id: "E01",
		title:
			"Any exception records 1 min around it: the lines before, the traceback and the lines after, as Docker kept them",
		sump: "vm",
		noDocker: true,
		setup: steadySetup(["scn-steady-1"]),
		cleanup: steadyCleanup(["scn-steady-1"]),
		async run(t) {
			const n = "scn-steady-1";
			await followSteady(t, [n]);
			const ev = await A.newEvent(t.ctx, t.sumpRow, {
				name: "any exception",
				containers: [n],
				conditions: [{ log: ANY_EXCEPTION }],
				action: { kind: "around", minutes: 1 },
			});
			const asked = raise(t, n, "zero");
			const fired = await firedTimes(t, ev.id, 1);
			t.say(`fired: ${fired.trigger_detail}`);
			const at = fired.triggered_at;
			near(t, "the firing", at, asked, 5_000);
			const [pending] = await A.eventArtifacts(t.ctx, ev.id);
			t.check(pending?.kind === "around" && pending.status === "pending", `its artifact is ${JSON.stringify(pending)}`);
			t.check(pending.from === at - MIN_MS && pending.to === at + MIN_MS, `its window is ${pending.from}..${pending.to}, not 1 min each side of ${at}`);
			const done = await artifactDone(t, ev.id, 3 * MIN_MS);
			const rec = await checkRecording(t, ev.name, done, [n], [
				/ZeroDivisionError: division by zero/,
				/Traceback \(most recent call last\)/,
			]);
			const before = (rec.logs[n] ?? []).filter((r) => Date.parse(r.ts) < at - 2_000).length;
			const after = (rec.logs[n] ?? []).filter((r) => Date.parse(r.ts) > at + 2_000).length;
			t.say(`records before the firing: ${before}, after it: ${after}`);
			t.check(before >= 50 && after >= 50, `want about 60 records each side, got ${before} before and ${after} after`);
			t.check(countIn(rec, n, /Traceback/) === 1, "the recording holds other than one traceback");
		},
	},
	{
		id: "E02",
		title:
			"One exception (ZeroDivisionError) records 1 min around it; a KeyError does not fire it",
		sump: "vm",
		noDocker: true,
		setup: steadySetup(["scn-steady-1"]),
		cleanup: steadyCleanup(["scn-steady-1"]),
		async run(t) {
			const n = "scn-steady-1";
			await followSteady(t, [n]);
			const ev = await A.newEvent(t.ctx, t.sumpRow, {
				name: "division by zero",
				containers: [n],
				conditions: [{ log: "ZeroDivisionError" }],
				action: { kind: "around", minutes: 1 },
			});
			raise(t, n, "key");
			await staysAt(t, ev.id, 0, 15, "a KeyError");
			t.check((await A.eventArtifacts(t.ctx, ev.id)).length === 0, "a KeyError made an artifact");
			const asked = raise(t, n, "zero");
			const fired = await firedTimes(t, ev.id, 1);
			near(t, "the firing", fired.triggered_at, asked, 5_000);
			// The detail is the record's first line; the exception's name is further down its traceback.
			t.check(/\(zero\)/.test(fired.trigger_detail ?? ""), `its detail is ${fired.trigger_detail}`);
			const done = await artifactDone(t, ev.id, 3 * MIN_MS);
			t.check(done.from === fired.triggered_at - MIN_MS && done.to === fired.triggered_at + MIN_MS, "its window is not 1 min each side");
			const rec = await checkRecording(t, ev.name, done, [n], [/ZeroDivisionError/, /KeyError/]);
			t.check(countIn(rec, n, /Traceback/) === 2, "the recording holds other than the two tracebacks (the KeyError's too, inside its window)");
		},
	},
	{
		id: "E03",
		title:
			"A second exception while the around recording runs extends it: one artifact, 1 min after the second, both tracebacks in it",
		sump: "vm",
		noDocker: true,
		setup: steadySetup(["scn-steady-1"]),
		cleanup: steadyCleanup(["scn-steady-1"]),
		async run(t) {
			const n = "scn-steady-1";
			await followSteady(t, [n]);
			const ev = await A.newEvent(t.ctx, t.sumpRow, {
				name: "extended",
				containers: [n],
				conditions: [{ log: ANY_EXCEPTION }],
				action: { kind: "around", minutes: 1 },
			});
			raise(t, n, "zero");
			const first = await firedTimes(t, ev.id, 1);
			await A.pause(30_000);
			raise(t, n, "value");
			const second = await firedTimes(t, ev.id, 2);
			const arts = await A.eventArtifacts(t.ctx, ev.id);
			t.say(`artifacts: ${JSON.stringify(arts.map((a) => ({ kind: a.kind, status: a.status, from: a.from, to: a.to, extended: a.extended })))}`);
			t.check(arts.length === 1, `${arts.length} artifacts, not one`);
			t.check(arts[0].from === first.triggered_at - MIN_MS, "its start moved");
			t.check(arts[0].to === second.triggered_at + MIN_MS, `its end is ${arts[0].to}, not 1 min after the second firing (${second.triggered_at})`);
			t.check(arts[0].extended === 1, `extended ${arts[0].extended} time(s)`);
			const done = await artifactDone(t, ev.id, 3 * MIN_MS);
			const rec = await checkRecording(t, ev.name, done, [n], [/ZeroDivisionError/, /ValueError/]);
			t.check(countIn(rec, n, /Traceback/) === 2, "the recording holds other than both tracebacks");
		},
	},
	{
		id: "E04",
		title:
			"A snapshot of the minute before an exception, complete at once, kept 2 days",
		sump: "vm",
		noDocker: true,
		setup: steadySetup(["scn-steady-1"]),
		cleanup: steadyCleanup(["scn-steady-1"]),
		async run(t) {
			const n = "scn-steady-1";
			await followSteady(t, [n]);
			const ev = await A.newEvent(t.ctx, t.sumpRow, {
				name: "snapshot",
				containers: [n],
				conditions: [{ log: "TimeoutError" }],
				action: { kind: "snapshot", minutes: 1 },
				keepDays: 2,
			});
			raise(t, n, "timeout");
			const fired = await firedTimes(t, ev.id, 1);
			const done = await artifactDone(t, ev.id, 20_000);
			t.check(done.kind === "snapshot", `its kind is ${done.kind}`);
			t.check(done.from === fired.triggered_at - MIN_MS && done.to === fired.triggered_at, "its window is not the minute before the firing");
			t.check(done.safe === true, "it is not kept (safe)");
			near(t, "it expires", done.expires_at, done.created_at + 2 * 24 * 3600 * 1000, 120_000);
			const rec = await checkRecording(t, ev.name, done, [n], [/TimeoutError/]);
			const before = (rec.logs[n] ?? []).length;
			t.check(before >= 50, `${before} records in the minute before`);
		},
	},
	{
		id: "E05",
		title: "An exception records the minute after it (a recording), pending until then",
		sump: "vm",
		noDocker: true,
		setup: steadySetup(["scn-steady-1"]),
		cleanup: steadyCleanup(["scn-steady-1"]),
		async run(t) {
			const n = "scn-steady-1";
			await followSteady(t, [n], 0);
			const ev = await A.newEvent(t.ctx, t.sumpRow, {
				name: "after",
				containers: [n],
				conditions: [{ log: "OSError" }],
				action: { kind: "recording", minutes: 1 },
			});
			raise(t, n, "io");
			const fired = await firedTimes(t, ev.id, 1);
			const [pending] = await A.eventArtifacts(t.ctx, ev.id);
			t.check(pending?.kind === "recording" && pending.status === "pending", `its artifact is ${JSON.stringify(pending)}`);
			t.check(pending.from === fired.triggered_at && pending.to === fired.triggered_at + MIN_MS, "its window is not the minute after the firing");
			const done = await artifactDone(t, ev.id, 3 * MIN_MS);
			const rec = await checkRecording(t, ev.name, done, [n]);
			t.check((rec.logs[n] ?? []).length >= 50, "fewer than 50 records in the minute after");
		},
	},
	{
		id: "E06",
		title: "Record at a given time for 1 min (once): it fires at that minute, its recording is that minute",
		sump: "vm",
		noDocker: true,
		setup: steadySetup(["scn-steady-1"]),
		cleanup: steadyCleanup(["scn-steady-1"]),
		async run(t) {
			const n = "scn-steady-1";
			await followSteady(t, [n], 0);
			// The minute after next: whole minutes are what the form takes.
			const due = new Date(Math.ceil(Date.now() / MIN_MS) * MIN_MS + MIN_MS);
			const ev = await A.newEvent(t.ctx, t.sumpRow, {
				name: "at a time",
				containers: [n],
				trigger: "once",
				onceAt: due,
				action: { kind: "recording", minutes: 1 },
			});
			t.check(ev.next_due === due.getTime(), `its next due is ${ev.next_due}, not ${due.getTime()}`);
			await staysAt(t, ev.id, 0, Math.max(0, (due.getTime() - Date.now()) / 1000 - 5), "before its time");
			const fired = await firedTimes(t, ev.id, 1, 30_000);
			near(t, "the firing", fired.triggered_at ?? Date.now(), due.getTime(), 5_000);
			t.check(fired.next_due == null && fired.status === "triggered", `after it: next ${fired.next_due}, ${fired.status}`);
			const done = await artifactDone(t, ev.id, 3 * MIN_MS);
			near(t, "its start", done.from, due.getTime(), 5_000);
			t.check(done.to - done.from === MIN_MS, "it is not 1 min long");
			await checkRecording(t, ev.name, done, [n]);
			await staysAt(t, ev.id, 1, 60, "a once event, after its time");
		},
	},
	{
		id: "E07",
		title:
			"Every minute (cron) a snapshot of the minute before: twice, each complete; disabled, it fires no more",
		sump: "vm",
		noDocker: true,
		setup: steadySetup(["scn-steady-1"]),
		cleanup: steadyCleanup(["scn-steady-1"]),
		async run(t) {
			const n = "scn-steady-1";
			await followSteady(t, [n]);
			const ev = await A.newEvent(t.ctx, t.sumpRow, {
				name: "every minute",
				containers: [n],
				trigger: "cron",
				cron: "* * * * *",
				action: { kind: "snapshot", minutes: 1 },
			});
			const first = await firedTimes(t, ev.id, 1, 75_000);
			const firstDue = first.next_due;
			const second = await firedTimes(t, ev.id, 2, 75_000);
			t.check(second.next_due === firstDue + MIN_MS, `its next due went ${firstDue} -> ${second.next_due}`);
			const arts = await A.eventArtifacts(t.ctx, ev.id);
			t.say(`artifacts: ${arts.map((a) => `${a.kind} ${a.status} ${new Date(a.from).toISOString()}`).join("; ")}`);
			t.check(arts.length === 2 && arts.every((a) => a.kind === "snapshot" && a.status === "complete"), "not two complete snapshots");
			t.check(arts.every((a) => a.to - a.from === MIN_MS), "a snapshot is not 1 min long");
			await checkRecording(t, ev.name, arts[0], [n]);
			await A.eventListAction(t.ctx, ev.name, "Disable");
			const off = await A.sumpEvent(t.ctx, ev.id);
			t.check(off.enabled === false, "it is still enabled");
			await staysAt(t, ev.id, off.trigger_count, 75, "disabled");
		},
	},
	{
		id: "E08",
		title:
			"CPU over 40 % fires once while it lasts, again after it fell back (a metric condition)",
		sump: "vm",
		noDocker: true,
		setup: steadySetup(["scn-steady-1"]),
		cleanup: (env) => {
			fx("vm-hog", "scn-steady-1", "off");
			steadyCleanup(["scn-steady-1"])(env);
		},
		async run(t) {
			const n = "scn-steady-1";
			await followSteady(t, [n]);
			const ev = await A.newEvent(t.ctx, t.sumpRow, {
				name: "busy",
				containers: [n],
				conditions: [{ metric: "cpu", op: ">", threshold: 40 }],
				action: { kind: "snapshot", minutes: 1 },
			});
			await staysAt(t, ev.id, 0, 20, "idle");
			fx("vm-hog", n, "on");
			const fired = await firedTimes(t, ev.id, 1, 60_000);
			t.say(`fired: ${fired.trigger_detail}`);
			await staysAt(t, ev.id, 1, 30, "while still busy (edge-triggered)");
			fx("vm-hog", n, "off");
			await A.waitUntil("re-armed once idle", async () => (await A.sumpEvent(t.ctx, ev.id)).status === "armed", 60_000);
			fx("vm-hog", n, "on");
			await firedTimes(t, ev.id, 2, 60_000);
			fx("vm-hog", n, "off");
			const [done] = await A.eventArtifacts(t.ctx, ev.id);
			const rec = await checkRecording(t, ev.name, done, [n]);
			const cpu = Object.values(rec.cpuMax ?? {}).filter((v) => v != null);
			t.say(`the recording's highest CPU: ${cpu.join(", ")}`);
			t.check(cpu.some((v) => v > 40), "the recording's stats show no CPU over 40 %");
		},
	},
	{
		id: "E09",
		title:
			"Match all: a ZeroDivisionError fires only while the CPU is over 40 %",
		sump: "vm",
		noDocker: true,
		setup: steadySetup(["scn-steady-1"]),
		cleanup: (env) => {
			fx("vm-hog", "scn-steady-1", "off");
			steadyCleanup(["scn-steady-1"])(env);
		},
		async run(t) {
			const n = "scn-steady-1";
			await followSteady(t, [n], 40);
			const ev = await A.newEvent(t.ctx, t.sumpRow, {
				name: "busy and failing",
				containers: [n],
				conditions: [{ log: "ZeroDivisionError" }, { metric: "cpu", op: ">", threshold: 40 }],
				match: "all",
				action: { kind: "around", minutes: 1 },
			});
			raise(t, n, "zero");
			await staysAt(t, ev.id, 0, 15, "an exception while idle");
			fx("vm-hog", n, "on");
			await staysAt(t, ev.id, 0, 25, "busy without an exception");
			const asked = raise(t, n, "zero");
			const fired = await firedTimes(t, ev.id, 1);
			near(t, "the firing", fired.triggered_at, asked, 5_000);
			t.say(`fired: ${fired.trigger_detail}`);
			fx("vm-hog", n, "off");
			const done = await artifactDone(t, ev.id, 3 * MIN_MS);
			const rec = await checkRecording(t, ev.name, done, [n], [/ZeroDivisionError/]);
			t.check(countIn(rec, n, /ZeroDivisionError/) === 2, "the recording holds other than both ZeroDivisionErrors (the idle one too)");
		},
	},
	{
		id: "E10",
		title:
			"An event watches its own containers only: another's exception does not fire it, its snapshot holds its container alone",
		sump: "vm",
		noDocker: true,
		setup: steadySetup(["scn-steady-1", "scn-steady-2"]),
		cleanup: steadyCleanup(["scn-steady-1", "scn-steady-2"]),
		async run(t) {
			await followSteady(t, ["scn-steady-1", "scn-steady-2"]);
			const ev = await A.newEvent(t.ctx, t.sumpRow, {
				name: "only the first",
				containers: ["scn-steady-1"],
				conditions: [{ log: ANY_EXCEPTION }],
				action: { kind: "snapshot", minutes: 1 },
			});
			raise(t, "scn-steady-2", "runtime");
			await staysAt(t, ev.id, 0, 15, "the other container's exception");
			t.check((await A.eventArtifacts(t.ctx, ev.id)).length === 0, "the other container's exception made an artifact");
			raise(t, "scn-steady-1", "runtime");
			const fired = await firedTimes(t, ev.id, 1);
			t.say(`fired: ${fired.trigger_detail}`);
			const done = await artifactDone(t, ev.id, 20_000);
			const rec = await checkRecording(t, ev.name, done, ["scn-steady-1"], [/RuntimeError/]);
			t.say(`the snapshot's logs: ${Object.keys(rec.logs).join(", ")}`);
			t.check(!("scn-steady-2" in rec.logs), "the snapshot holds the other container's lines");
		},
	},
	{
		id: "E11",
		title:
			"A Sump restart while an around recording runs: it still completes whole, and the event still fires",
		sump: "vm",
		noDocker: true,
		setup: steadySetup(["scn-steady-1"]),
		cleanup: steadyCleanup(["scn-steady-1"]),
		async run(t) {
			const n = "scn-steady-1";
			await followSteady(t, [n]);
			const ev = await A.newEvent(t.ctx, t.sumpRow, {
				name: "through a restart",
				containers: [n],
				conditions: [{ log: ANY_EXCEPTION }],
				action: { kind: "around", minutes: 1 },
			});
			raise(t, n, "zero");
			await firedTimes(t, ev.id, 1);
			await A.pause(10_000);
			const c = vmSumpContainer();
			t.say(`restarting the Sump (${c})`);
			inVm(`docker restart ${c} >/dev/null`);
			await A.waitUntil("the Sump answers again", async () => {
				try {
					return await A.sumpEvent(t.ctx, ev.id);
				} catch {
					return null;
				}
			}, 120_000, 3_000);
			const done = await artifactDone(t, ev.id, 4 * MIN_MS);
			await checkRecording(t, ev.name, done, [n], [/ZeroDivisionError/]);
			raise(t, n, "value");
			await firedTimes(t, ev.id, 2);
		},
	},
];

/**
 * The Setup Wizard (REQ-000128, FR-000398 to FR-000400): a new project, a
 * Sump installed in the VM from the image file with the suite's key, its
 * exceptions container ticked in the list it then gives; the answers saved
 * as a setup script holding no secret; Set Up runs what is left, and the Sump
 * collects the container's lines into the new project.
 */
async function setupWizard(t) {
	const { main, app, data } = t.ctx;
	const name = "scn-W01-setup";
	const script = path.join(data, `${name}.setup.yaml`);
	await app.evaluate(({ dialog }, f) => {
		dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
	}, script);
	const wizard = main.locator("#dlg-setup-wizard");
	const button = (label) => wizard.getByRole("button", { name: label, exact: true });
	await main.locator('#menubar [data-menu="file"] > .menu-label').click();
	await main.locator('#menubar [data-action="setup-wizard"]').click();
	await wizard.waitFor({ state: "visible" });
	await main.locator("#setup-project").fill(name);
	await button("Next").click();
	// The VM, through the tunnel: the user's own Sump may run on the host.
	await main.locator("#setup-target").fill(`${VM_SUMP.user}@${VM_SUMP.host}`);
	await main.locator("#setup-ssh-port").fill(String(VM_SUMP.port));
	await button("Choose Key File…").click();
	await main.waitForFunction(() => document.querySelector("#setup-key-file")?.value);
	await main.locator("#setup-more > summary").click();
	await wizard.getByText("From a file…").click();
	await main.waitForFunction(() =>
		document.querySelector("#dlg-setup-wizard")?.textContent?.includes(".tar.gz"),
	);
	// The project and its Sump first, then its own list of containers.
	await button("Install Now").click();
	t.say("Install Now pressed");
	const listed = main.locator('#dlg-setup-wizard #docker-targets input[value="scn-la-exc"]');
	const installBy = Date.now() + 20 * 60_000;
	while (!(await listed.isVisible())) {
		const said = ((await main.locator("#setup-error").textContent()) ?? "").trim();
		if (said) throw new Error(`Install Now: ${said}`);
		if (Date.now() > installBy) throw new Error("Install Now took over 20 minutes");
		await A.pause(2_000);
	}
	await listed.check();
	await button("Next").click();
	await button("Next").click();
	const planned = await main.locator("#setup-steps li").allTextContents();
	t.say(`summary: ${planned.join(" | ")}`);
	t.check(planned.length === 3, `the summary lists ${planned.length} steps, not 3`);
	await button("Save as Setup Script…").click();
	await A.pause(2_000);
	const text = existsSync(script) ? readFileSync(script, "utf8") : "";
	t.say(`script: ${text.split("\n").length} lines`);
	t.check(text.startsWith("correlate-setup: 1"), "the setup script was not saved");
	t.check(!/PRIVATE KEY|passphrase|api_?key|access_?key/i.test(text), "the setup script holds a secret");
	await t.ctx.shot("w-summary");
	await button("Set Up").click();
	t.say("Set Up pressed");
	const deadline = Date.now() + 25 * 60_000;
	let states = [];
	for (;;) {
		states = await main
			.locator("#setup-steps li")
			.evaluateAll((items) => items.map((i) => i.dataset.state));
		if (states.length && states.every((s) => s === "done")) break;
		if (states.includes("failed") || Date.now() > deadline) break;
		await A.pause(3_000);
	}
	const lines = await main.locator("#setup-steps li").allTextContents();
	for (const l of lines) t.say(`  ${l}`);
	await t.ctx.shot("w-ended");
	// The Sump, in the new project, for the uninstall whatever happened.
	const panel = main.locator(`section[aria-label^="Project ${name}"]`).first();
	const row = panel.locator('[role="treeitem"][aria-label^="Log Sumps"] [role="treeitem"]').first();
	if (await row.count()) t.onSump(row);
	t.check(states.every((s) => s === "done"), `the setup did not finish: ${states.join(", ")}`);
	if (!states.every((s) => s === "done")) return;
	await button("Close").click();
	t.check((await panel.count()) === 1, "the new project has no panel");
	// Its Sump collects the followed container's lines.
	const w = await t.watch(30);
	await t.expect({ w, stream: SELF, name: "scn-la-exc", where: "vm", lagS: 10 });
}

/**
 * Open All Records and Close All Records (REQ-000126, FR-000385): on the
 * exceptions container's panel every traceback opens, those arriving while
 * it holds too; a mark closes one alone; Close All closes every one.
 */
async function openAll(t) {
	await A.follow(t.ctx, SELF, ["scn-la-exc"]);
	await A.pause(20_000);
	const exc = t.ctx.main.locator('section[aria-label="Logs of scn-la-exc"]').first();
	await exc.locator(".log-more").first().waitFor({ timeout: 60_000 });
	const pick = async (label) => {
		await exc.locator(".panel-menu-btn").click();
		await t.ctx.main.locator('[role="menuitem"]', { hasText: label }).first().click();
	};
	const closed = () => exc.locator('.log-more[aria-expanded="false"]').count();
	const opened = () => exc.locator('.log-more[aria-expanded="true"]').count();
	t.say(`before: ${await closed()} closed record(s) in sight`);
	await pick("Open All Records");
	await exc.locator('.log-more[aria-expanded="true"]').first().waitFor({ timeout: 10_000 });
	await A.pause(1_000);
	const first = await opened();
	t.say(`Open All: ${first} open, ${await closed()} closed in sight`);
	t.check(first > 0 && (await closed()) === 0, "not every record in sight is open");
	t.check(
		/Traceback \(most recent call last\)/.test((await exc.textContent()) ?? ""),
		"no traceback shown in full",
	);
	// New tracebacks arrive, the view reads again: still all open.
	await A.pause(20_000);
	t.say(`20 s later: ${await opened()} open, ${await closed()} closed in sight`);
	t.check((await closed()) === 0, "a record read or arriving later is closed");
	// A mark closes one alone.
	await exc.locator('.log-more[aria-expanded="true"]').first().click();
	await A.pause(1_000);
	t.check((await closed()) === 1, `${await closed()} closed after one mark, not 1`);
	t.check((await opened()) > 0, "the mark closed the others too");
	await pick("Close All Records");
	await A.pause(2_000);
	t.say(`Close All: ${await opened()} open, ${await closed()} closed in sight`);
	t.check((await opened()) === 0 && (await closed()) > 0, "Close All left a record open");
}

/**
 * The log panels of the project's live view (REQ-000124): the exceptions
 * container's tracebacks each one row with "... ˇ", opened in place by the
 * mark (its lines shown, "^"), still open after the view reads again, and
 * closed again; the ANSI container's colours drawn, no escape code shown.
 */
async function logPanels(t) {
	await A.follow(t.ctx, SELF, ["scn-la-exc", "scn-la-ansi"]);
	await A.pause(20_000);
	const panel = (name) => t.ctx.main.locator(`section[aria-label="Logs of ${name}"]`).first();
	const exc = panel("scn-la-exc");
	await exc.waitFor({ timeout: 60_000 });
	await exc.locator(".log-more").first().waitFor({ timeout: 60_000 });
	const marks = await exc.locator(".log-more").count();
	const rowsBefore = await exc.locator(".log-row").count();
	t.say(`scn-la-exc: ${rowsBefore} row(s) in sight, ${marks} collapsed record(s)`);
	// The newest record (the panel's first) with a mark: its row and its id.
	const markOf = exc.locator(".log-row:has(.log-more)").first();
	const label = await markOf.locator(".log-more").getAttribute("aria-label");
	const more = Number(/Show (\d+) more line/.exec(label ?? "")?.[1] ?? 0);
	const first = ((await markOf.textContent()) ?? "").replace(/\.\.\. ˇ$/, "");
	t.check(more > 0, `the mark says "${label}"`);
	t.check((await markOf.locator(".log-more").textContent()) === "... ˇ", "the mark is not \"... ˇ\"");
	t.check(!/Traceback \(most recent/.test(first), `a collapsed record shows its traceback: ${first}`);
	await markOf.locator(".log-more").click();
	const open = exc.locator('.log-more[aria-expanded="true"]');
	await open.waitFor({ timeout: 5_000 });
	t.check((await open.textContent()) === "^", `the open mark says "${await open.textContent()}"`);
	const shown = await exc.locator(".log-row .ts-cont").count();
	t.say(`opened: ${more} more line(s) said, ${shown} further line(s) in sight`);
	t.check(shown >= Math.min(more, 3), `only ${shown} further line(s) shown of ${more}`);
	const text = (await exc.textContent()) ?? "";
	t.check(/Traceback \(most recent call last\)/.test(text), "the opened record shows no traceback");
	// The live view reads again every 5 s: the record stays open.
	await A.pause(12_000);
	t.check((await open.count()) === 1, "the record closed when the view read again");
	await open.click();
	await A.pause(1_000);
	t.check((await exc.locator('.log-more[aria-expanded="true"]').count()) === 0, "the record did not close");
	// ANSI: drawn, never shown.
	const ansi = panel("scn-la-ansi");
	await ansi.locator(".log-row").first().waitFor({ timeout: 60_000 });
	const raw = await ansi.evaluate((el) => /[\u001b\u0007]|\[0m|\]0;/.test(el.textContent ?? ""));
	const red = await ansi.locator(".ansi-fg-1").count();
	const green = await ansi.locator(".ansi-fg-2").count();
	const sample = ((await ansi.locator(".log-row").first().textContent()) ?? "").slice(12);
	t.say(`scn-la-ansi: ${red} red and ${green} green span(s); a row reads "${sample}"`);
	t.check(!raw, "an escape code is shown as text");
	t.check(red > 0 && green > 0, "the colours are not drawn");
	// The level reads the text without its codes: "ERROR" in red is an error.
	const errors = await t.ctx.main.evaluate(() => document.querySelectorAll(".log-row.lvl-error").length);
	t.check(errors > 0, "no row of an error level");
}

/**
 * The host Sump's own log, as the app follows it over SSH (REQ-000123):
 * every line Docker kept in a window is in the app's book once, before and
 * after the container restarts; Show Sump Log shows them.
 */
async function followSumpLog(t) {
	{
		const id = await A.sumpIdOf(t.sumpRow);
		t.say(`Sump ${id}`);
		await A.waitSumpLogFollowed(t.ctx, id);
		const container = vmSumpContainer();
		t.check(container !== "", "the VM's Sump container was not found");
		// The app's own calls make the Sump log (uvicorn's lines).
		const w = await t.watch(30);
		await A.pause(5_000);
		const wanted = vmSumpLines(container, w.since, w.until);
		let book = (await A.sumpLog(t.ctx, id)).lines;
		checkSumpLines(t, "before the restart", wanted, book);
		// The container restarts: the follow ends, and goes on from its last line.
		inVm(`docker restart ${container} >/dev/null`);
		t.say("the Sump's container restarted");
		await A.pause(5_000);
		await A.waitSumpLogFollowed(t.ctx, id, 120_000);
		const after = await t.watch(30);
		await A.pause(5_000);
		book = (await A.sumpLog(t.ctx, id)).lines;
		checkSumpLines(
			t,
			"after the restart",
			vmSumpLines(container, after.since, after.until),
			book,
		);
		const keys = book.map((l) => `${l.at} ${l.text}`);
		t.check(
			new Set(keys).size === keys.length,
			`${keys.length - new Set(keys).size} line(s) twice in the book`,
		);
		const shown = await A.showSumpLog(t.ctx, t.sumpRow);
		t.say(`Show Sump Log: ${shown.lines} line(s); "${shown.state}"`);
		t.check(
			shown.lines >= Math.min(book.length, 5_000) && shown.lines > 0,
			`the tab shows ${shown.lines} of ${book.length} lines`,
		);
		t.check(/^Following /.test(shown.state), `the tab says "${shown.state}"`);
	}
}
