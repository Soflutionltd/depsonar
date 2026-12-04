// Run with: npm test (builds first, then tests dist/)
// The tools as an MCP client sees them: argument names and scan scope.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const serverEntry = fileURLToPath(new URL("../dist/index.js", import.meta.url));

// A home of its own: the projects directory holds one clean project, nothing of the user's.
function sandbox() {
  const home = mkdtempSync(join(tmpdir(), "depsonar-tools-"));
  const projects = join(home, "projects");
  const app = join(projects, "app");
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "app", version: "1.0.0", license: "MIT" }));
  writeFileSync(join(home, ".depsonarrc.json"), JSON.stringify({ projectsDir: projects }));
  return { home, projects, app };
}

async function connect(home) {
  const client = new Client({ name: "depsonar-tools-test", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry],
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stderr: "pipe",
    })
  );
  return client;
}

const scopedTools = [
  "depsonar_actions",
  "depsonar_docker",
  "depsonar_envcheck",
  "depsonar_audit",
  "depsonar_cve",
  "depsonar_deprecated",
  "depsonar_secrets",
  "depsonar_licenses",
  "depsonar_live_cve",
  "depsonar_migrate",
];

// A refused call comes back either as a thrown protocol error or as an error result.
async function refusal(client, name, args) {
  try {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true, `${name} accepted ${JSON.stringify(args)}`);
    return result.content[0].text;
  } catch (thrown) {
    return thrown.message;
  }
}

test("an argument the tool does not declare is refused, never dropped", async (t) => {
  const { home, app } = sandbox();
  const client = await connect(home);
  t.after(async () => {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  });

  const listed = (await client.listTools()).tools.map((tool) => tool.name);
  for (const name of scopedTools) assert.ok(listed.includes(name), `${name} is registered`);

  for (const name of ["depsonar_audit", "depsonar_secrets", "depsonar_licenses", "depsonar_check"]) {
    assert.match(await refusal(client, name, { dir: app }), /Unrecognized key.*dir/s, name);
  }
});

test("path is read as project, never as a reason to scan everything", async (t) => {
  const { home, app } = sandbox();
  const client = await connect(home);
  t.after(async () => {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  });

  for (const name of ["depsonar_secrets", "depsonar_licenses", "depsonar_check"]) {
    const byPath = await client.callTool({ name, arguments: { path: app } });
    const byProject = await client.callTool({ name, arguments: { project: app } });
    assert.notEqual(byPath.isError, true, name);
    assert.equal(byPath.content[0].text, byProject.content[0].text, name);
  }
  assert.match(await refusal(client, "depsonar_check", {}), /Pass `project` \(or `path`\)/, "check without a project");
});

test("a call that names no project, no directory and not all scans nothing", async (t) => {
  const { home, app, projects } = sandbox();
  const client = await connect(home);
  t.after(async () => {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  });

  for (const name of scopedTools) {
    assert.match(await refusal(client, name, {}), /No scope given.*`all: true`/s, name);
  }

  const call = async (args) => {
    const result = await client.callTool({ name: "depsonar_secrets", arguments: args });
    assert.notEqual(result.isError, true, JSON.stringify(args));
    return result.content[0].text;
  };
  for (const args of [{ project: app }, { project: "app" }, { directory: projects }, { all: true }]) {
    assert.doesNotMatch(await call(args), /No scope given/, JSON.stringify(args));
  }
});

test("depsonar_install with clean on a Go project never empties the shared module cache", async (t) => {
  const { home, projects } = sandbox();
  const goApp = join(projects, "goapp");
  const bin = join(home, "bin");
  const log = join(home, "go-calls.log");
  mkdirSync(goApp);
  mkdirSync(bin);
  writeFileSync(join(goApp, "go.mod"), "module example.com/goapp\n\ngo 1.22\n");
  // A fake `go` that only records its arguments.
  writeFileSync(join(bin, "go"), `#!/bin/sh\necho "go $*" >> "${log}"\n`);
  chmodSync(join(bin, "go"), 0o755);
  writeFileSync(log, "");

  const client = new Client({ name: "depsonar-tools-test", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry],
      env: { HOME: home, USERPROFILE: home, PATH: `${bin}:/usr/bin:/bin` },
      stderr: "pipe",
    })
  );
  t.after(async () => {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  });

  const result = await client.callTool({ name: "depsonar_install", arguments: { project: goApp, clean: true } });
  assert.notEqual(result.isError, true, result.content[0].text);
  assert.equal(readFileSync(log, "utf-8"), "go mod download\n");
  assert.match(result.content[0].text, /Nothing was cleaned: Go keeps modules in a cache shared by every project/);
});

test("the text sent to agents is generic: no private product name, the right server name", async (t) => {
  const { home, projects } = sandbox();
  const client = await connect(home);
  t.after(async () => {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  });

  const { tools } = await client.listTools();
  const texts = tools.map((tool) => `${tool.title} ${tool.description} ${JSON.stringify(tool.inputSchema)}`).join("\n");
  assert.doesNotMatch(texts, /JobPin|Showly|RoomPilot|DepUp|McpHub/i);
  assert.match(texts, /Check my-app for outdated deps/);

  const config = await client.callTool({ name: "depsonar_config", arguments: { show: true } });
  assert.match(config.content[0].text, /^# Depsonar Configuration/);
  assert.match(config.content[0].text, new RegExp(projects.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("the projects directory comes from DEPSONAR_PROJECTS_DIR, the old DEPUP_PROJECTS_DIR still works", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "depsonar-env-"));
  const current = join(home, "current");
  const legacy = join(home, "legacy");
  mkdirSync(current);
  mkdirSync(legacy);
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const shown = async (env) => {
    const client = new Client({ name: "depsonar-tools-test", version: "1.0.0" });
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [serverEntry], stderr: "pipe",
      env: { HOME: home, USERPROFILE: home, PATH: "/usr/bin:/bin", ...env },
    }));
    const result = await client.callTool({ name: "depsonar_config", arguments: { show: true } });
    await client.close();
    return result.content[0].text;
  };

  assert.ok((await shown({ DEPSONAR_PROJECTS_DIR: current })).includes(`\`${current}\``));
  assert.ok((await shown({ DEPUP_PROJECTS_DIR: legacy })).includes(`\`${legacy}\``));
  assert.ok((await shown({ DEPSONAR_PROJECTS_DIR: current, DEPUP_PROJECTS_DIR: legacy })).includes(`\`${current}\``));
  // Nothing set, no usual folder in this home: the documented last resort, never a personal path.
  assert.ok((await shown({})).includes(`\`${join(home, "Projects")}\``));
});
