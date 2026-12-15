import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MEDIA_NOTE } from "../src/clients/codex-use.js";
import { KEY, cli, exists, read, readJson, tempHome } from "./helpers.js";

// `use codex` also connects OceanToken's tools: on OceanToken, Codex has no built-in image
// tool, and without these an image request fails or goes to a third-party app.

const USER_TOML = 'model = "gpt-5.5"\n\n[mcp_servers.github]\nurl = "https://g"\n';
const codexDir = (home) => path.join(home, ".codex");
const configOf = (home) => path.join(codexDir(home), "config.toml");
const skillsOf = (home) => path.join(home, ".agents", "skills");

function homeWith(files = {}) {
  const home = tempHome();
  fs.mkdirSync(codexDir(home));
  fs.writeFileSync(configOf(home), USER_TOML);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), text);
  }
  return home;
}

test("use codex adds the tools server with the same key, the skills and the instructions note; unuse removes exactly them", async () => {
  const home = homeWith({ ".codex/AGENTS.md": "# My rules\n\nBe brief.\n" });
  const res = await cli(["use", "codex", "--api-key", KEY], { home });
  assert.equal(res.code, 0, res.out);
  const toml = read(configOf(home));
  assert.match(toml, /\[mcp_servers\.oceantoken\]\nurl = "https:\/\/mcp\.oceantoken\.ai\/mcp"\nhttp_headers = \{ "Authorization" = "Bearer sk-/);
  for (const s of ["oceantoken-media", "oceantoken-models", "oceantoken-setup"]) {
    assert.ok(exists(path.join(skillsOf(home), s, "SKILL.md")), s);
  }
  const agents = read(path.join(codexDir(home), "AGENTS.md"));
  assert.ok(agents.startsWith("# My rules\n\nBe brief.\n\n<!-- OceanToken"), "the user's own instructions come first, untouched");
  assert.ok(agents.includes(MEDIA_NOTE));
  assert.match(MEDIA_NOTE, /generate_image/);
  assert.match(MEDIA_NOTE, /built-in image_gen/);
  assert.match(res.out, /Tools {5}oceantoken in ~\/\.codex\/config\.toml/);
  assert.ok(!res.out.includes(KEY));
  assert.equal(readJson(path.join(home, ".oceantoken", "cli-state.json")).codex.tools.mcp, "added");

  const again = await cli(["use", "codex", "--api-key", KEY], { home });
  assert.equal(again.code, 0, again.out);
  assert.equal((read(configOf(home)).match(/\[mcp_servers\.oceantoken\]/g) || []).length, 1, "a rerun adds nothing twice");
  assert.equal((read(path.join(codexDir(home), "AGENTS.md")).match(/<!-- OceanToken/g) || []).length, 1);

  const back = await cli(["unuse", "codex", "--forget-key"], { home });
  assert.equal(back.code, 0, back.out);
  assert.equal(read(configOf(home)), USER_TOML);
  assert.equal(read(path.join(codexDir(home), "AGENTS.md")), "# My rules\n\nBe brief.\n");
  assert.ok(!exists(path.join(skillsOf(home), "oceantoken-media")));
  assert.equal(readJson(path.join(home, ".oceantoken", "cli-state.json")).codex.tools, undefined);
});

test("use codex --dry-run shows the tools, skills and note it would add and changes nothing", async () => {
  const home = homeWith();
  const res = await cli(["use", "codex", "--api-key", KEY, "--dry-run"], { home });
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /MCP server .*config\.toml \(would be added\)/);
  assert.match(res.out, /Skills .*3 in ~\/\.agents\/skills/);
  assert.match(res.out, /Instructions .*AGENTS\.md \(would be created\)/);
  assert.equal(read(configOf(home)), USER_TOML);
  assert.ok(!exists(skillsOf(home)));
  assert.ok(!exists(path.join(codexDir(home), "AGENTS.md")));
  assert.ok(!exists(path.join(home, ".oceantoken")));
});

test("an AGENTS.md that use created is deleted again; --use-env-key keeps the key out of the tools entry too", async () => {
  const home = homeWith();
  const res = await cli(["use", "codex", "--use-env-key"], { home, env: { OCEANTOKEN_API_KEY: KEY } });
  assert.equal(res.code, 0, res.out);
  const toml = read(configOf(home));
  assert.match(toml, /\[mcp_servers\.oceantoken\]\nurl = "https:\/\/mcp\.oceantoken\.ai\/mcp"\nbearer_token_env_var = "OCEANTOKEN_API_KEY"/);
  assert.ok(!toml.includes(KEY));
  assert.ok(exists(path.join(codexDir(home), "AGENTS.md")));
  await cli(["unuse", "codex", "--forget-key"], { home });
  assert.ok(!exists(path.join(codexDir(home), "AGENTS.md")), "use created it, unuse removes it");
  assert.equal(read(configOf(home)), USER_TOML);
});

test("what connect set up stays after unuse: its server entry, its skills and its plugin", async () => {
  // connect --api-key first: a server entry and skills that belong to connect.
  const home = homeWith();
  assert.equal((await cli(["connect", "codex", "--api-key", KEY], { home, bins: ["codex"] })).code, 0);
  const connected = read(configOf(home));
  await cli(["use", "codex", "--api-key", KEY], { home });
  await cli(["unuse", "codex", "--forget-key"], { home });
  assert.equal(read(configOf(home)), connected, "connect's server entry is still there");
  assert.ok(exists(path.join(skillsOf(home), "oceantoken-media", "SKILL.md")), "connect's skills are still there");

  // The plugin (OAuth connect): no second server, the note still goes in.
  const plugged = homeWith();
  fs.appendFileSync(configOf(plugged), '\n[plugins."oceantoken@oceantoken"]\nenabled = true\n');
  const res = await cli(["use", "codex", "--api-key", KEY], { home: plugged });
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /Tools .*already connected through the oceantoken@oceantoken plugin/);
  assert.doesNotMatch(read(configOf(plugged)), /\[mcp_servers\.oceantoken\]/);
  assert.ok(!exists(skillsOf(plugged)));
  assert.ok(read(path.join(codexDir(plugged), "AGENTS.md")).includes(MEDIA_NOTE));
});

test("--no-tools adds only the provider; the note follows AGENTS.override.md; a rerun reuses the saved key", async () => {
  const home = homeWith();
  const res = await cli(["use", "codex", "--api-key", KEY, "--no-tools"], { home });
  assert.equal(res.code, 0, res.out);
  assert.doesNotMatch(read(configOf(home)), /mcp_servers\.oceantoken/);
  assert.ok(!exists(skillsOf(home)));
  assert.ok(!exists(path.join(codexDir(home), "AGENTS.md")));

  // Codex reads AGENTS.override.md instead of AGENTS.md when it has content.
  fs.writeFileSync(path.join(codexDir(home), "AGENTS.override.md"), "Team rules.\n");
  const rerun = await cli(["use", "codex"], { home });
  assert.equal(rerun.code, 0, `${rerun.out}${rerun.err}`);
  assert.match(rerun.out, /Using the API key an earlier `use` saved/);
  assert.ok(read(path.join(codexDir(home), "AGENTS.override.md")).includes(MEDIA_NOTE));
  assert.ok(!exists(path.join(codexDir(home), "AGENTS.md")));
  assert.match(read(configOf(home)), /\[mcp_servers\.oceantoken\]/);
  await cli(["unuse", "codex", "--forget-key"], { home });
  assert.equal(read(path.join(codexDir(home), "AGENTS.override.md")), "Team rules.\n");
});

test("the tools server goes with the API: mcp.<domain> for api.<domain>, --url, or none for a bare host", async () => {
  const dev = homeWith();
  await cli(["use", "codex", "--api-key", KEY, "--api-base", "https://api.dev.example.com"], { home: dev });
  assert.match(read(configOf(dev)), /url = "https:\/\/mcp\.dev\.example\.com\/mcp"/);

  const local = homeWith();
  await cli(["use", "codex", "--api-key", KEY, "--api-base", "http://127.0.0.1:4000", "--url", "http://127.0.0.1:8765/mcp"], { home: local });
  assert.match(read(configOf(local)), /url = "http:\/\/127\.0\.0\.1:8765\/mcp"/);

  const bare = homeWith();
  const res = await cli(["use", "codex", "--api-key", KEY, "--api-base", "http://127.0.0.1:4000"], { home: bare });
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /Tools .*pass --url <mcp-url>/);
  assert.doesNotMatch(read(configOf(bare)), /mcp_servers\.oceantoken/);
});

test("unuse removes the tools server even after the ChatGPT app dropped its end marker", async () => {
  const home = homeWith();
  await cli(["use", "codex", "--api-key", KEY], { home });
  // The app rewrites config.toml and appends its own tables; the end comments go missing.
  const rewritten = read(configOf(home)).replace(/# end OceanToken\n/, "").replace(/# end OceanToken model provider\n/, "") + '\n[desktop]\nlocaleOverride = "en-US"\n';
  fs.writeFileSync(configOf(home), rewritten);
  const back = await cli(["unuse", "codex", "--forget-key"], { home });
  assert.equal(back.code, 0, back.out);
  assert.equal(read(configOf(home)), `${USER_TOML}\n[desktop]\nlocaleOverride = "en-US"\n`);
});

// Codex's model picker lists its catalog's models; `use` gives it OceanToken's ids.
const BUNDLED = {
  models: [
    { slug: "gpt-6-luna", display_name: "GPT-6-Luna", visibility: "list", shell_type: "unified_exec", context_window: 400000 },
    { slug: "gpt-5.5", display_name: "GPT-5.5", visibility: "list", shell_type: "unified_exec" },
    { slug: "gpt-reserve", display_name: "GPT-Reserve", visibility: "list" },
    { slug: "codex-auto-review", display_name: "Auto review", visibility: "hide" },
  ],
};
// `version` is what `codex --version` prints: 0.163 is before provider-owned model lists.
const catalogRunOn = (version) => (cmd, args) => {
  if (args.join(" ") === "debug models --bundled") return { code: 0, stdout: JSON.stringify(BUNDLED), stderr: "" };
  if (args.join(" ") === "--version") return { code: 0, stdout: `codex-cli ${version}\n`, stderr: "" };
  return { code: 0, stdout: "", stderr: "" };
};
const catalogRun = catalogRunOn("0.163.0");

test("Codex before 0.177.4: use codex writes the model list file and the model line, and says to update", async () => {
  const home = homeWith();
  fs.appendFileSync(configOf(home), "");
  const before = read(configOf(home));
  const res = await cli(["use", "codex", "--api-key", KEY], {
    home,
    bins: ["codex"],
    respond: catalogRun,
    models: ["openai/gpt-6-luna", "openai/gpt-5.5"],
  });
  assert.equal(res.code, 0, res.out);
  const file = path.join(codexDir(home), "oceantoken-models.json");
  const catalog = readJson(file);
  const listed = catalog.models.filter((m) => m.visibility === "list");
  assert.deepEqual(listed.map((m) => m.slug), ["openai/gpt-6-luna", "openai/gpt-5.5"], "only what OceanToken offers");
  assert.equal(listed[0].context_window, 400000, "each model keeps Codex's settings for it");
  assert.ok(catalog.models.some((m) => m.slug === "gpt-6-luna" && m.visibility === "hide"), "chats still on ChatGPT keep their model's settings");
  assert.match(read(configOf(home)), new RegExp(`model_provider = "oceantoken"\\nmodel = "openai/gpt-6-luna"\\nmodel_catalog_json = ".*oceantoken-models\\.json"\\n# end OceanToken model provider`));
  assert.match(res.out, /Model list .*lists 2: openai\/gpt-6-luna, openai\/gpt-5\.5/);
  const probe = res.calls.find((c) => c.args.join(" ") === "debug models --bundled");
  assert.ok(probe, "the list comes from the user's own codex");
  assert.match(res.out, /Codex 0\.177\.4 or later lets the ChatGPT app switch .*codex on your PATH is 0\.163\.0/s);
  assert.doesNotMatch(read(configOf(home)), /model_catalog_url/);

  const back = await cli(["unuse", "codex", "--forget-key"], { home });
  assert.equal(back.code, 0, back.out);
  assert.equal(read(configOf(home)), before);
  assert.ok(!exists(file), "the list goes, after config.toml stopped naming it");
});

test("no model list when Codex's catalog cannot be read; the user's own model_catalog_json is parked and restored", async () => {
  const home = homeWith();
  const res = await cli(["use", "codex", "--api-key", KEY], {
    home,
    bins: ["codex"],
    respond: (cmd, args) => (args[0] === "--version" ? { code: 0, stdout: "codex-cli 0.163.0", stderr: "" } : { code: 2, stdout: "", stderr: "unknown command" }),
  });
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /Model list .*could not be read/);
  assert.doesNotMatch(read(configOf(home)), /model_catalog_json/);

  const own = homeWith();
  fs.writeFileSync(configOf(own), `model_catalog_json = "/mine.json"\n${USER_TOML}`);
  await cli(["use", "codex", "--api-key", KEY], { home: own, bins: ["codex"], respond: catalogRun, models: ["openai/gpt-6-luna"] });
  const toml = read(configOf(own));
  assert.match(toml, /# disabled by @oceantoken\/cli: model_catalog_json = "\/mine\.json"/);
  assert.equal((toml.match(/^model_catalog_json = /gm) || []).length, 1, "TOML gets one key");
  await cli(["unuse", "codex", "--forget-key"], { home: own });
  assert.equal(read(configOf(own)), `model_catalog_json = "/mine.json"\n${USER_TOML}`);
});

// Board 2026-12-15: which models Codex runs on and which tools it has are separate choices.
test("unuse codex switches only the models: tools, skills, provider table and profile stay; use again needs no key", async () => {
  const home = homeWith({ ".codex/AGENTS.md": "# My rules\n\nBe brief.\n" });
  assert.equal((await cli(["use", "codex", "--api-key", KEY], { home })).code, 0);
  const profile = path.join(codexDir(home), "oceantoken.config.toml");
  assert.match(read(profile), /^# OceanToken profile .*codex -p oceantoken\nmodel_provider = "oceantoken"\nmodel = "openai\/gpt-5\.5"\n$/);

  const off = await cli(["unuse", "codex"], { home });
  assert.equal(off.code, 0, off.out);
  const toml = read(configOf(home));
  assert.match(toml, /^model = "gpt-5\.5"$/m, "the user's own model line is back");
  assert.doesNotMatch(toml, /^model_provider\s*=/m, "the ChatGPT plan is the provider again");
  assert.match(toml, /\[model_providers\.oceantoken\]/, "OceanToken chats still open");
  assert.match(toml, /\[mcp_servers\.oceantoken\]/, "the tools stay");
  assert.ok(exists(path.join(skillsOf(home), "oceantoken-media", "SKILL.md")), "the skills stay");
  assert.equal(read(path.join(codexDir(home), "AGENTS.md")), "# My rules\n\nBe brief.\n", "the 'runs on OceanToken' note goes");
  assert.ok(exists(profile), "codex -p oceantoken still works");
  assert.match(off.out, /Tools {5}OceanToken's tools and skills kept/);
  assert.match(off.out, /codex -p oceantoken/);
  assert.ok(!off.out.includes(KEY));

  const status = await cli(["status"], { home });
  assert.match(status.out, /codex +not OceanToken - its own sign-in \(your ChatGPT plan\); OceanToken stays one switch away/);

  // Back on OceanToken with the key from the kept table: nothing pasted, nothing doubled.
  const on = await cli(["use", "codex"], { home });
  assert.equal(on.code, 0, on.out);
  const again = read(configOf(home));
  assert.equal((again.match(/\[model_providers\.oceantoken\]/g) || []).length, 1);
  assert.equal((again.match(/\[mcp_servers\.oceantoken\]/g) || []).length, 1);
  assert.match(again, /^model_provider = "oceantoken"$/m);
  assert.equal((read(path.join(codexDir(home), "AGENTS.md")).match(/<!-- OceanToken/g) || []).length, 1, "the note is back once");

  // A second unuse in a row changes nothing more.
  await cli(["unuse", "codex"], { home });
  const twice = await cli(["unuse", "codex"], { home });
  assert.equal(twice.code, 0, twice.out);
  assert.match(read(configOf(home)), /\[mcp_servers\.oceantoken\]/);
});

test("a profile file the user wrote is neither overwritten by use nor deleted by unuse --forget-key", async () => {
  const mine = 'model = "o3"\n';
  const home = homeWith({ ".codex/oceantoken.config.toml": mine });
  const res = await cli(["use", "codex", "--api-key", KEY], { home });
  assert.match(res.out, /Result {4}incomplete/, "a manual step is reported");
  assert.match(res.out, /oceantoken\.config\.toml was not written by this CLI/);
  assert.equal(read(path.join(codexDir(home), "oceantoken.config.toml")), mine);
  await cli(["unuse", "codex", "--forget-key"], { home });
  assert.equal(read(path.join(codexDir(home), "oceantoken.config.toml")), mine);
  assert.equal(read(configOf(home)), USER_TOML);
});

test("Codex 0.177.4+: the model list belongs to the provider, no top-level model, the app switches in one click", async () => {
  const home = homeWith();
  const before = read(configOf(home));
  const res = await cli(["use", "codex", "--api-key", KEY], {
    home,
    bins: ["codex"],
    respond: catalogRunOn("0.178.0-alpha.5"),
    models: ["openai/gpt-6-luna", "openai/gpt-5.5"],
  });
  assert.equal(res.code, 0, res.out);
  const toml = read(configOf(home));
  // Codex's own default (first listed) under OceanToken's id is the model to start on.
  assert.match(toml, /\[model_providers\.oceantoken\][^[]*\nmodel_catalog_url = "https:\/\/api\.oceantoken\.ai\/v1\/codex\/models\?default_model=openai%2Fgpt-6-luna"\n/);
  assert.match(toml, /# OceanToken model provider[^\n]*\nmodel_provider = "oceantoken"\n# end OceanToken model provider/);
  assert.doesNotMatch(toml, /^model = /m, "the user's own model line is parked, none of ours is written");
  assert.doesNotMatch(toml, /^model_catalog_json/m);
  assert.ok(!exists(path.join(codexDir(home), "oceantoken-models.json")), "no list file");
  assert.equal(read(path.join(codexDir(home), "oceantoken.config.toml")).split("\n")[2], 'model = "openai/gpt-6-luna"', "codex -p oceantoken starts on it too");
  assert.match(res.out, /In app +Settings > Provider & Gateway/);
  assert.doesNotMatch(res.out, /or later lets the ChatGPT app/);

  const off = await cli(["unuse", "codex"], { home });
  assert.match(read(configOf(home)), /^model = "gpt-5\.5"$/m);
  assert.match(read(configOf(home)), /model_catalog_url = /, "the provider keeps its list for the app's switch");
  assert.match(off.out, /Settings > Provider & Gateway > OceanToken > \.\.\. > Switch provider/);
  await cli(["unuse", "codex", "--forget-key"], { home });
  assert.equal(read(configOf(home)), before);
});

test("the model to start on: --model wins; else Codex's default by priority that OceanToken offers; else GPT-5.5", async () => {
  const { defaultCodingModel } = await import("../src/lib/codex-catalog.js");
  const models = [
    { slug: "gpt-new", visibility: "list", priority: 5 },
    { slug: "gpt-best", visibility: "list", priority: 1 },
    { slug: "gpt-hidden", visibility: "hide", priority: 0 },
  ];
  assert.equal(defaultCodingModel(models, null), "openai/gpt-best");
  assert.equal(defaultCodingModel(models, new Set(["openai/gpt-new"])), "openai/gpt-new", "skips what OceanToken does not offer");
  assert.equal(defaultCodingModel(models, new Set()), null);
  const home = homeWith();
  await cli(["use", "codex", "--api-key", KEY, "--model", "openai/gpt-5.5"], { home, bins: ["codex"], respond: catalogRunOn("0.178.0"), models: ["openai/gpt-6-luna", "openai/gpt-5.5"] });
  assert.match(read(configOf(home)), /default_model=openai%2Fgpt-5\.5"/);
});

test("the cut-off is Codex 0.177.4: 0.177.3 keeps the older setup, 0.177.4 gets the provider's list", async () => {
  for (const [version, modern] of [["0.177.3", false], ["0.177.4", true], ["0.178.0", true]]) {
    const home = homeWith();
    const res = await cli(["use", "codex", "--api-key", KEY], { home, bins: ["codex"], respond: catalogRunOn(version), models: ["openai/gpt-6-luna"] });
    assert.equal(res.code, 0, res.out);
    assert.equal(/model_catalog_url/.test(read(configOf(home))), modern, `${version}: ${res.out}`);
  }
});
