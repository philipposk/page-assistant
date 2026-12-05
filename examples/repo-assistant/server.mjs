import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRepositoryTool } from "../../packages/server/dist/repositories.js";

const temp=mkdtempSync(join(tmpdir(),"page-assistant-fixtures-"));
process.on("exit",()=>rmSync(temp,{recursive:true,force:true}));
process.on("SIGTERM",()=>process.exit(0));
process.on("SIGINT",()=>process.exit(0));
const fixtures=[
  {id:"atlas-web",files:{
      "README.md":"# Atlas web\nAtlas displays the customer pipeline and follow-up dates.\nUse the Pipeline tab to filter by stage or next action date.\n",
      "docs/booking.md":"# Booking workflow\nOpen Schedule to preview a booking. Staff review the time before confirming.\n"
    }},
  {id:"atlas-api",files:{
      "README.md":"# Atlas API\nThe pipeline endpoint serves contacts visible to the signed-in workspace.\nSaved filters live in the workspace preferences.\n",
      "docs/export.md":"# Export\nThe export API generates a CSV for the selected pipeline stage.\nIt does not send the file to anyone.\n"
    }}
];
const tool=createRepositoryTool(fixtures.map(({id,files})=>{
  const root=join(temp,id);
  mkdirSync(root);
  for (const [path,body] of Object.entries(files)) {
    const target=join(root,path);
    mkdirSync(join(target,".."),{recursive:true}); writeFileSync(target,body);
  }
  const git=(...args)=>execFileSync("git",["-C",root,"-c","user.name=Demo Fixtures","-c","user.email=demo@example.invalid","-c","core.hooksPath=/dev/null",...args],{stdio:["ignore","pipe","pipe"]}).toString().trim();
  git("init","-q");git("add","--all");git("commit","-qm","Synthetic app docs");
  return {id,root,commit:git("rev-parse","HEAD"),include:["README.md","docs"]};
}));
const actions=[
  {id:"booking",label:"Plan a booking",description:"Draft a booking title without creating an appointment."},
  {id:"export",label:"Plan an export",description:"Draft a CSV export request without accessing real customer data."}
];
const root=fileURLToPath(new URL("./public/",import.meta.url));
const port=Number(process.env.PORT??"8769");
const content=new Map([
  ["/",["index.html","text/html; charset=utf-8"]],
  ["/styles.css",["styles.css","text/css; charset=utf-8"]],
  ["/app.js",["app.js","text/javascript; charset=utf-8"]]
]);
const respond=(res,status,value)=>{res.writeHead(status,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(value));};
const host=(req)=>/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host??"");
async function body(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"]??"")) throw new Error("Send JSON.");
  const chunks=[]; let bytes=0;
  for await (const chunk of req) {
    bytes+=chunk.length;
    if(bytes>4096) throw new Error("Request too large.");
    chunks.push(chunk);
  }
  try {
    const parsed=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed!=="object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch { throw new Error("Enter a valid request."); }
}
const server=createServer(async (req,res)=>{
  res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Cache-Control","no-store");
  if (!host(req) || (req.headers.origin && req.headers.origin!==`http://${req.headers.host}`)) {
    return respond(res,403,{error:"This preview is local only."});
  }
  const path=(req.url??"/").split("?")[0];
  try {
    if(req.method==="GET"&&content.has(path)) {
      const [file,type]=content.get(path);
      res.writeHead(200,{"Content-Type":type});res.end(readFileSync(join(root,file)));return;
    }
    if(req.method==="GET"&&path==="/api/context") return respond(res,200,{repos:tool.context(),actions,demo:true});
    if(req.method==="POST"&&path==="/api/search") {
      const {query,repoIds}=await body(req);
      return respond(res,200,tool.search(query,repoIds));
    }
    if(req.method==="POST"&&path==="/api/draft") {
      const {id,title}=await body(req);
      const action=actions.find(a=>a.id===id);
      if(!action||typeof title!=="string"||!title.trim()||title.length>120) return respond(res,400,{error:"Choose an available action and enter a title (up to 120 characters)."});
      return respond(res,200,{draft:{label:action.label,title:title.trim(),status:"not-executed"}});
    }
    return respond(res,404,{error:"Not found."});
  } catch(e) {return respond(res,400,{error:e.message});}
});
server.listen(port,"127.0.0.1",()=>console.log(`Preview at http://127.0.0.1:${server.address().port}`));
