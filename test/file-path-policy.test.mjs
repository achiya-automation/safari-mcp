import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, readlinkSync, realpathSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

// The file tools (upload, paste image, save PDF, eval file) read or write a path the agent
// names. A path that reaches this server's own tokens, an SSH key or a shell history would hand a
// secret to a web page, so _validateFilePath refuses it, and safari_eval_file reads only scripts.
// Built from safari.js's source: importing safari.js would start its native helper.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "safari.js"), "utf8");

function slice(startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `${startMarker} not found in safari.js`);
  return src.slice(start, src.indexOf(endMarker, start) + endMarker.length);
}

// The whole policy section: the denylist, the key-store names, the private-key sniff and the
// nearest-folder real path.
const policyStart = src.indexOf("// ========== FILE PATH SAFETY ==========");
const policyEnd = src.indexOf("// safari_eval_file reads a script from disk", policyStart);
assert.ok(policyStart >= 0 && policyEnd > policyStart, "the FILE PATH SAFETY section was not found in safari.js");

const { validate, readScriptFile } = new Function(
  "resolvePath", "readlinkSync", "realpathSync", "statSync", "readFileSync", "join", "dirname", "basename", "openSync", "readSync", "closeSync",
  `${src.slice(policyStart, policyEnd)}
   ${slice("const SCRIPT_FILE_MAX_BYTES", ";\n")}
   ${slice("export function readScriptFile(filePath) {", "\n}\n").replace("export function", "function")}
   return { validate: _validateFilePath, readScriptFile };`,
)(resolvePath, readlinkSync, realpathSync, statSync, readFileSync, join, dirname, basename, openSync, readSync, closeSync);

test("this server's tokens, keys and histories are refused, wherever they sit under the home folder", () => {
  for (const p of [
    "/Users/me/.safari-mcp-proxy-token", "/Users/me/.safari-mcp-bridge-token", "/Users/me/.safari-mcp-http-token",
    "/Users/me/.safari-mcp-pairing", "/Users/me/Library/LaunchAgents/com.example.safari-mcp.plist",
    "/Users/me/Library/Keychains/login.keychain-db", "/Users/me/Library/Cookies/Cookies.binarycookies",
    "/Users/me/.config/gh/hosts.yml", "/Users/me/.docker/config.json", "/Users/me/.kube/config",
    "/Users/me/.git-credentials", "/Users/me/.pgpass", "/Users/me/.zsh_history", "/Users/me/.bash_history",
    "/Users/me/.python_history", "/Users/me/.node_repl_history", "/Users/me/.psql_history", "/Users/me/.mysql_history",
    "/Users/me/.ssh/id_ed25519", "/Users/me/.aws/credentials", "/Users/me/project/.env",
  ]) {
    assert.throws(() => validate(p), /Blocked: sensitive path/, p);
  }
});

test("AI clients' and CLI tools' tokens, key stores and a browser's passwords, cookies and history are refused", () => {
  for (const p of [
    "/Users/me/.claude/settings.json", "/Users/me/.claude.json", "/Users/me/.claude-accounts/work/.credentials",
    "/Users/me/.config/claude/mcp-servers.json", "/Users/me/.config/gcloud/application_default_credentials.json",
    "/Users/me/Library/Application Support/Claude/claude_desktop_config.json",
    "/Users/me/.wrangler/config/default.toml", "/Users/me/.cloudflared/cert.pem", "/Users/me/.oci/config",
    "/Users/me/.azure/msal_token_cache.json", "/Users/me/.vault-token", "/Users/me/.mcp-auth/tokens.json",
    "/Users/me/.private_keys/AuthKey_ABC123.p8", "/Users/me/.appstoreconnect/private_keys/AuthKey_ABC123.p8",
    "/Users/me/.ssh/id_ecdsa", "/Users/me/Documents/certs/dev.p12", "/Users/me/keys/release.jks", "/Users/me/vault.kdbx",
    "/Users/me/putty/server.ppk", "/Users/me/Library/Messages/chat.db", "/Users/me/Library/Safari/History.db",
    "/Users/me/Library/Containers/com.apple.Safari/Data/Library/WebKit/WebsiteData/LocalStorage/x.sqlite3",
    "/Users/me/Library/Application Support/Google/Chrome/Default/Login Data",
    "/Users/me/Library/Application Support/Firefox/Profiles/x.default/logins.json",
    // Any Chromium or Mozilla profile, wherever it sits: found by the store's own file name.
    "/Users/me/Library/Application Support/Vivaldi/Default/Login Data",
    "/Users/me/Library/Application Support/Vivaldi/Default/Login Data-journal",
    "/Users/me/Library/Application Support/Chromium/Profile 1/Cookies",
    "/Users/me/Library/Application Support/com.operasoftware.Opera/Web Data",
    "/Users/me/Library/Thunderbird/Profiles/x.default/logins.json", "/Users/me/Library/Thunderbird/Profiles/x.default/key4.db",
  ]) {
    assert.throws(() => validate(p), /Blocked: sensitive path/, p);
  }
  for (const p of ["/Users/me/Downloads/claude-export.zip", "/Users/me/Documents/config/settings.json",
    "/Users/me/Desktop/certificate.pem", "/Users/me/Pictures/keystore-diagram.png",
    "/Users/me/Documents/cookies/recipe.pdf", "/Users/me/Downloads/login data export.xlsx"]) {
    assert.doesNotThrow(() => validate(p), p);
  }
});

// The disk of a Mac takes these letters for the same: "\u017F" for s, "\u212A" for k, "\u00DF" for ss, and the ligatures for the letters in them.
// toLowerCase() does not, so a path written with them opened the very file that the list refuses.
test("a secret is refused in every spelling under which the disk finds it", () => {
  for (const p of [
    "/Users/me/.\u017F\u017Fh/id_ed25519", "/Users/me/.\u017Fsh/config", "/Users/me/.\u00DFh/config", "/Users/me/.\u017Fafari-mcp-proxy-token",
    "/Users/me/.aw\u017F/config", "/Users/me/Library/Me\u017F\u017Fages/chat.db", "/Users/me/Library/Me\u00DFages/chat.db", "/Users/me/.con\uFB01g/gh/hosts.yml",
    "/Users/me/Library/\u212Aeychains/login.keychain-db", "/Users/me/.\u212Aube/config", "/Users/me/Library/Application Support/Vivaldi/Default/Cookie\u017F",
    "/Users/me/Documents/vault.\u212Adbx", "/USERS/me/.SSH/config".replace("/USERS", "/Users"),
  ]) {
    assert.throws(() => validate(p), /Blocked: sensitive path/, p);
  }
  for (const p of ["/Users/me/Documents/Stra\u00DFe/plan.pdf", "/Users/me/Downloads/\u05D7\u05E9\u05D1\u05D5\u05E0\u05D9\u05EA.pdf", "/Users/me/Pictures/o\uFB03ce.png"]) {
    assert.doesNotThrow(() => validate(p), p);
  }
  // And on this disk, where it can be seen: the other spelling opens the same file.
  const dir = mkdtempSync(join(tmpdir(), "safari-mcp-spelling-"));
  try {
    mkdirSync(join(dir, ".ssh"));
    writeFileSync(join(dir, ".ssh", "config"), "Host a");
    const other = join(dir, ".\u017F\u017Fh", "config");
    let same = false;
    try { same = readFileSync(other, "utf8") === "Host a"; } catch { /* a disk that tells the two apart */ }
    if (same) assert.throws(() => validate(other), /Blocked: sensitive path/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a private key is refused by what it holds, whatever its name; a certificate or public key passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "safari-mcp-key-"));
  // Built from parts, so no complete key header sits in this file.
  const head = (kind) => "-----BEGIN " + kind + "-----\nnot a real key\n";
  try {
    const files = {
      "notes.txt": head("OPENSSH PRIVATE KEY"),
      "server.crt.bak": head("RSA PRIVATE KEY"),
      "ec.txt": head("EC PRIVATE KEY"),
      "locked.txt": head("ENCRYPTED PRIVATE KEY"),
      "backup.asc": head("PGP PRIVATE KEY BLOCK"),
      // openssl puts "Bag Attributes" before the key when it exports a .p12 to PEM.
      "export.pem": "Bag Attributes\n    localKeyID: 01 02 03\n".repeat(40) + head("PRIVATE KEY"),
      "putty.txt": "PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\n",
    };
    for (const [name, body] of Object.entries(files)) {
      writeFileSync(join(dir, name), body);
      assert.throws(() => validate(join(dir, name)), /Blocked: sensitive path \(a private key\)/, name);
    }
    writeFileSync(join(dir, "cert.pem"), head("CERTIFICATE"));
    writeFileSync(join(dir, "id.pub.txt"), head("PUBLIC KEY"));
    writeFileSync(join(dir, "photo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    for (const name of ["cert.pem", "id.pub.txt", "photo.png"]) assert.doesNotThrow(() => validate(join(dir, name)), name);
    // A key behind a harmless-looking symlink is judged by the file it points at.
    symlinkSync(join(dir, "notes.txt"), join(dir, "upload-me.jpg"));
    assert.throws(() => validate(join(dir, "upload-me.jpg")), /a private key/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file that does not exist yet is judged by where its folder really is", () => {
  const dir = mkdtempSync(join(tmpdir(), "safari-mcp-out-"));
  try {
    mkdirSync(join(dir, ".ssh"));
    symlinkSync(join(dir, ".ssh"), join(dir, "out"));
    // savePDF writes a new file: through the symlink it would land inside .ssh.
    assert.throws(() => validate(join(dir, "out", "page.pdf")), /Blocked: sensitive path/);
    assert.throws(() => validate(join(dir, "out", "new", "deeper", "page.pdf")), /Blocked: sensitive path/);
    symlinkSync("/etc", join(dir, "etc-link"));
    assert.throws(() => validate(join(dir, "etc-link", "page.pdf")), /must be under/);
    assert.doesNotThrow(() => validate(join(dir, "reports", "page.pdf")), "a new folder under an allowed one passes");
    // A link to a file that is not there yet: what is written through it lands where it leads.
    symlinkSync(join(dir, ".ssh", "authorized_keys"), join(dir, "page.pdf"));
    assert.throws(() => validate(join(dir, "page.pdf")), /Blocked: sensitive path/);
    symlinkSync("/etc/new-file", join(dir, "other.pdf"));
    assert.throws(() => validate(join(dir, "other.pdf")), /must be under/);
    symlinkSync(join(dir, "round.pdf"), join(dir, "round.pdf"));
    assert.doesNotThrow(() => validate(join(dir, "round.pdf")), "a link that leads to itself ends the search");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ordinary files under the home folder or a temp folder pass, anything else is refused", () => {
  for (const p of ["/Users/me/Downloads/photo.png", "/tmp/report.pdf", "/Users/me/safari-mcp/examples/scrape.js"]) {
    assert.doesNotThrow(() => validate(p), p);
  }
  assert.throws(() => validate("/etc/passwd"), /must be under/);
  assert.throws(() => validate("/Users/me/../../etc/passwd"), /Path traversal not allowed/);
});

test("a symlink is judged by where it points", () => {
  const dir = mkdtempSync(join(tmpdir(), "safari-mcp-path-"));
  try {
    mkdirSync(join(dir, ".ssh"));
    writeFileSync(join(dir, ".ssh", "id_ed25519"), "not a real key");
    symlinkSync(join(dir, ".ssh", "id_ed25519"), join(dir, "harmless.js"));
    assert.throws(() => validate(join(dir, "harmless.js")), /Blocked: sensitive path/);
    assert.throws(() => readScriptFile(join(dir, "harmless.js")), /Blocked: sensitive path/, "safari_eval_file follows the same policy");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("safari_eval_file reads only .js, .mjs and .cjs files, up to 1 MB", () => {
  const dir = mkdtempSync(join(tmpdir(), "safari-mcp-script-"));
  try {
    writeFileSync(join(dir, "count.mjs"), "document.links.length");
    writeFileSync(join(dir, "notes.txt"), "not a script");
    writeFileSync(join(dir, "big.js"), "x".repeat(1024 * 1024 + 1));
    assert.equal(readScriptFile(join(dir, "count.mjs")), "document.links.length");
    assert.throws(() => readScriptFile(join(dir, "notes.txt")), /\.js, \.mjs or \.cjs files only/);
    assert.throws(() => readScriptFile(join(dir, "big.js")), /at most 1048576/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
