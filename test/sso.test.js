import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { main } from "../src/cli.js";

function capture() {
  const out = new PassThrough();
  const err = new PassThrough();
  let stdout = "";
  let stderr = "";
  out.on("data", (d) => (stdout += d.toString()));
  err.on("data", (d) => (stderr += d.toString()));
  return { stdout: out, stderr: err, text: () => ({ stdout, stderr }) };
}

function fakeArkcli(dir, body) {
  const file = path.join(dir, "fake-arkcli.sh");
  fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  return file;
}

test("qg sso：Phase 1 输出 authorize_url（human + json）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-sso-"));
  const bin = fakeArkcli(
    dir,
    `if [ "$1" = auth ] && [ "$2" = login ] && [ "$3" = volc-sso ]; then
  echo '{"stage":"authorize_pending","authorize_url":"https://signin.example/auth?x=1","expires_in_sec":600}'
  exit 0
fi
exit 2`,
  );
  const io = capture();
  assert.equal(await main(["sso", "--format", "json"], { ...io, env: { QG_ARKCLI_BIN: bin } }), 0, io.text().stderr);
  const doc = JSON.parse(io.text().stdout);
  assert.equal(doc.authorize_url, "https://signin.example/auth?x=1");
  assert.match(doc.next_command, /qg sso --code/);

  const io2 = capture();
  assert.equal(await main(["sso"], { ...io2, env: { QG_ARKCLI_BIN: bin } }), 0);
  assert.match(io2.text().stdout, /https:\/\/signin\.example\/auth\?x=1/);
  assert.match(io2.text().stdout, /qg sso --code/);
});

test("qg sso --code：Phase 2 传递 --no-browser --code", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-sso-"));
  const log = path.join(dir, "args.log");
  const bin = fakeArkcli(
    dir,
    `printf '%s\\n' "$@" > ${JSON.stringify(log)}
if [ "$1" = auth ] && [ "$2" = login ]; then echo '{"auth_method":"sso_no_browser"}'; exit 0; fi
exit 2`,
  );
  const io = capture();
  assert.equal(await main(["sso", "--code", "ABC123=="], { ...io, env: { QG_ARKCLI_BIN: bin } }), 0, io.text().stderr);
  const args = fs.readFileSync(log, "utf8").trim().split("\n");
  assert.deepEqual(args.slice(0, 4), ["auth", "login", "--no-browser", "--code"]);
  assert.equal(args[4], "ABC123==");
});

test("qg sso：失败返回 exit 1", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-sso-"));
  const bin = fakeArkcli(dir, "echo 'sso boom' >&2; exit 1");
  const io = capture();
  assert.equal(await main(["sso"], { ...io, env: { QG_ARKCLI_BIN: bin } }), 1);
  assert.match(io.text().stderr, /SSO start failed/);

  const io2 = capture();
  assert.equal(await main(["sso", "--code", "x"], { ...io2, env: { QG_ARKCLI_BIN: bin } }), 1);
  assert.match(io2.text().stderr, /SSO login failed/);
});
