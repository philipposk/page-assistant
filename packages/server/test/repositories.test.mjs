import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositoryTool } from "../dist/index.js";

function fixture(t) {
  const temp=mkdtempSync(join(tmpdir(),"pa-repo-test-"));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  function repo(id,doc) {
    const root=join(temp,id);
    mkdirSync(root);
    const git=(...args)=>execFileSync("git",["-C",root,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","core.hooksPath=/dev/null",...args]).toString().trim();
    git("init","-q");
    mkdirSync(join(root,"docs"));
    writeFileSync(join(root,"docs","guide.md"),doc);
    writeFileSync(join(root,"docs",".env"),"excluded-file-token");
    writeFileSync(join(root,"docs","internal.md"),'access_token: "NotARealTokenOnlyForTests"\nexcluded-pattern-token');
    writeFileSync(join(root,"docs","invalid.txt"),Buffer.from([0xff,0xff]));
    writeFileSync(join(root,"docs","large.txt"),"x".repeat(49_000));
    writeFileSync(join(root,"other.md"),"outside-allowlist-token");
    symlinkSync("guide.md",join(root,"docs","alias.md"));
    git("add","--all");git("commit","-qm","fixture");
    const attachment={id,root,commit:git("rev-parse","HEAD"),include:["docs"]};
    writeFileSync(join(root,"docs","guide.md"),"uncommitted change");
    return attachment;
  }
  return {temp,a:repo("store-web","# Guide\nPipeline filters are at the top.\nUse the export menu.\n"),b:repo("store-api","# Guide\nPipeline stage names are returned here.\n")};
}

test("bilingual questions find the relevant workflow, not repeated code keywords",t=>{
  const {a}=fixture(t);
  const git=(...args)=>execFileSync("git",["-C",a.root,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","core.hooksPath=/dev/null",...args]).toString().trim();
  writeFileSync(join(a.root,"docs","guide.md"),"Du kan ændre din aftale via Mine aftaler.\nEksportér salgspipelinen fra menuen.\n");
  writeFileSync(join(a.root,"docs","math.ts"),"export const Pipeline = Math.min(1,2);\n");
  writeFileSync(join(a.root,"docs","layout.css"),".example {min-width: 24rem}\n");
  writeFileSync(join(a.root,"docs","echo.md"),"Pipeline ".repeat(100));
  writeFileSync(join(a.root,"docs","example-command.md"),'node packages/cli/dist/index.js repo-search config.json "How do I export the pipeline?"');
  writeFileSync(join(a.root,"docs","wire.ts"),"export function exportPipeline() {}\n");
  git("add","--all");git("commit","-qm","bilingual retrieval fixture");
  const tool=createRepositoryTool([{...a,commit:git("rev-parse","HEAD")}]);
  for(const [q, path] of [
    ["Hvordan ændrer jeg min aftale?", ["docs/guide.md"]],
    ["How do I export the pipeline?", ["docs/guide.md","docs/wire.ts"]],
    ["Hvordan eksporterer jeg salgspipelinen?", ["docs/guide.md","docs/wire.ts"]],
    ["Eksportér salgspipelinen".normalize("NFD"), ["docs/guide.md","docs/wire.ts"]],
    ["Hvor finder jeg min faktura?", []],
    ["How do I delete the pipeline?", []],
    ["Hvordan gør jeg det?", []],
  ]) assert.deepEqual(tool.search(q,[a.id]).sources.map(s=>s.path),path,q);
});

test("all selected repositories have pinned citations; missing excerpts are honest",t=>{
  const {a,b}=fixture(t);
  const tool=createRepositoryTool([a,b]);
  const result=tool.search("Where is the pipeline?",[a.id,b.id]);
  assert.deepEqual(tool.search("Where are the pipeline filters?",[a.id,b.id]).sources.map(s=>s.repo),[a.id]);
  assert.deepEqual(result.sources.map(s=>s.repo),[a.id,b.id]);
  assert.equal(result.sources[0].commit,a.commit);
  assert.equal(result.sources[0].path,"docs/guide.md");
  assert.deepEqual([result.sources[0].line,result.sources[0].endLine],[1,3]);
  assert.match(result.sources[0].excerpt,/filters are at the top/);
  assert.equal(tool.search("bogusastronomicstring",[a.id]).sources.length,0);
  assert.deepEqual(tool.search("pipeline",[b.id]).sources.map(s=>s.repo),[b.id]);
});
test("approved paths only, no uncommitted file, symlink, invalid, oversized or secret content",t=>{
  const {a}=fixture(t);
  const tool=createRepositoryTool([a]);
  assert.deepEqual(tool.context(),[{id:a.id,commit:a.commit,indexed:1,omitted:6}]);
  for(const q of ["uncommitted", "excluded-file-token", "excluded-pattern-token", "outside-allowlist-token", "alias"]) {
    assert.equal(tool.search(q,[a.id]).sources.length,0);
  }
});
test("a request may not invent selections or pass file/commit/directory arguments",t=>{
  const {a,b}=fixture(t);
  const tool=createRepositoryTool([a]);
  for (const bad of [[b.id],[a.id,b.id],[a.id,a.id],[],["../outside"],[{root:b.root}],null]) {
    assert.throws(()=>tool.search("pipeline",bad),/Choose an attached/);
  }
  assert.throws(()=>createRepositoryTool([{...a,commit:"HEAD"}]),/Invalid trusted/);
  assert.throws(()=>createRepositoryTool([{...a,include:[".."]}]),/Invalid trusted/);
  assert.throws(()=>createRepositoryTool([a,a]),/Duplicate/);
});
test("existing CLI entry point uses the same lookup offline",t=>{
  const {a,b,temp}=fixture(t);
  const config=join(temp,"approved.json");
  writeFileSync(config,JSON.stringify([a,b]));
  const cli=new URL("../../cli/dist/index.js",import.meta.url);
  const run=spawnSync(process.execPath,[cli.pathname,"repo-search",config,"pipeline"],{encoding:"utf8",cwd:temp});
  assert.equal(run.status,0,run.stderr);
  const result=JSON.parse(run.stdout);
  assert.deepEqual(result.repos.map(r=>r.id),[a.id,b.id]);
  assert.deepEqual(result.sources.map(r=>r.repo),[a.id,b.id]);
  const invalid=spawnSync(process.execPath,[cli.pathname,"repo-search",config],{encoding:"utf8",cwd:temp});
  assert.equal(invalid.status,1);
  assert.doesNotMatch(invalid.stderr, new RegExp(temp));
});
test("long matching lines include the matching term; filename alone is not evidence",t=>{
  const {a}=fixture(t);
  const git=(...args)=>execFileSync("git",["-C",a.root,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","core.hooksPath=/dev/null",...args]).toString().trim();
  writeFileSync(join(a.root,"docs","guide.md"),"prefix ".repeat(120)+"watchpoint matched near the end. "+ "suffix ".repeat(120));
  writeFileSync(join(a.root,"docs","spectral-arcade.md"),"# Unrelated instructions.");
  git("add","--all");git("commit","-qm","long evidence test");
  const tool=createRepositoryTool([{...a,commit:git("rev-parse","HEAD")}]);
  assert.match(tool.search("watchpoint",[a.id]).sources[0].excerpt,/^….*watchpoint matched near the end.*…$/);
  assert.equal(tool.search("spectral arcade",[a.id]).sources.length,0);
});
