'use strict';
const $=id=>document.getElementById(id);
const node=(tag,cls,value)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(value!==undefined)el.textContent=String(value);return el};
const context={repos:[],actions:[]};
let searchRevision=0,searchController,draftRevision=0,activeAction=null;
async function api(path,body,signal){
 const res=await fetch(path,{method:body===undefined?'GET':'POST',headers:body===undefined?{Accept:'application/json'}:{'Content-Type':'application/json',Accept:'application/json'},body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',signal});
 let json;try{json=await res.json()}catch{throw new Error('The local server did not return a response I could read.')}
 if(!res.ok)throw new Error(typeof json.error==='string'?json.error:'The request did not complete.');
 return json;
}
function say(t){$('status').textContent=t}
function selected(){return $('scope').selectedIndex<=0?context.repos:context.repos.filter(r=>r.id===$('scope').value)}
function updateCoverage(){
 const rs=selected(),n=rs.reduce((s,r)=>s+(Number(r.indexed)||0),0), m=rs.reduce((s,r)=>s+(Number(r.omitted)||0),0);
 $('coverage').textContent=rs.length? n+' indexed · '+m+' omitted'+(rs.length===1?' · revision '+String(rs[0].commit).slice(0,8):' · '+rs.length+' repositories'):'No repository attached.';
}
function resetResults(){++searchRevision;searchController?.abort();$('matches').hidden=true;$('matches').removeAttribute('aria-busy');$('source-list').replaceChildren();$('submit').disabled=!selected().length;$('submit').firstChild.textContent='Search';$('result-count').textContent='';$('match-message').textContent=''}
$('scope').addEventListener('change',()=>{resetResults();updateCoverage();say('Search scope changed.');$('app-error').hidden=true});
function heads(path,start,end){return path+':'+start+(end&&end!==start?'–'+end:'')}
function sourceCard(s,i){
 const a=node('article','source');a.append(node('p','source-meta',s.repo+' · '+String(s.commit).slice(0,8)),node('p','source-path',heads(s.path,s.line,s.endLine)));
 const detail=node('details');detail.open=i===0;detail.append(node('summary','', 'Source excerpt'),node('pre','',s.excerpt));a.append(detail);return a;
}
async function search(){
 const query=$('question').value.trim(),repoIds=selected().map(r=>r.id);if(!query||!repoIds.length)return;
 resetResults();const revision=searchRevision,ctrl=new AbortController();searchController=ctrl;
 $('matches').hidden=false;$('matches').setAttribute('aria-busy','true');$('match-message').textContent='Searching…';$('submit').disabled=true;$('submit').firstChild.textContent='Searching';say('Searching selected repositories.');$('app-error').hidden=true;
 try{
  const result=await api('/api/search',{query,repoIds},ctrl.signal);if(revision!==searchRevision)return;
  if(!Array.isArray(result.sources))throw new Error('Source response is incomplete.');
  const sources=result.sources;$('source-list').replaceChildren(...sources.map(sourceCard));$('match-message').textContent=result.message||(sources.length?'Relevant source excerpts.':'No matching source was found in the selected scope.');
  $('result-count').textContent=sources.length+' '+(sources.length===1?'match':'matches');say($('result-count').textContent+'. '+$('match-message').textContent);
 }catch(e){if(revision!==searchRevision||e.name==='AbortError')return;$('match-message').textContent='Search failed. '+e.message;say($('match-message').textContent)}
 finally{if(revision===searchRevision){$('matches').removeAttribute('aria-busy');$('submit').disabled=false;$('submit').firstChild.textContent='Search'}}
}
$('search-form').addEventListener('submit',e=>{e.preventDefault();search()});
function showDraft(action){
 ++draftRevision;activeAction=action;$('draft-h').textContent=action.label;$('draft-description').textContent=action.description;
 $('draft-title').value='';$('receipt').hidden=true;$('draft-error').textContent='';$('draft-form').hidden=false;$('draft-submit').disabled=false;
 $('draft-dialog').showModal();$('draft-title').focus();
}
$('draft-dialog').addEventListener('close',()=>{++draftRevision;activeAction=null});
$('draft-form').addEventListener('submit',async e=>{
 e.preventDefault();const title=$('draft-title').value.trim();if(!activeAction||!title)return;
 const revision=++draftRevision;$('draft-submit').disabled=true;$('draft-error').textContent='';
 try{const result=await api('/api/draft',{id:activeAction.id,title});if(revision!==draftRevision)return;
  if(result?.draft?.status!=='not-executed')throw new Error('Draft status could not be verified.');
  $('draft-form').hidden=true;$('receipt-title').textContent=result.draft.title;$('receipt-copy').textContent=result.draft.label+' · Nothing was changed.';$('receipt').hidden=false;$('close').focus();say('Draft ready. No action was executed.');
 }catch(err){if(revision===draftRevision)$('draft-error').textContent=err.message}finally{if(revision===draftRevision)$('draft-submit').disabled=false}
});
function renderActions(actions){$('actions').replaceChildren(...actions.map(a=>{const b=node('button');b.type='button';b.setAttribute('aria-haspopup','dialog');b.append(node('strong','',a.label),node('small','',a.description));b.addEventListener('click',()=>showDraft(a));return b}));$('tools').hidden=!actions.length}
async function load(){
 $('app-error').hidden=true;$('retry').disabled=true;
 try{const b=await api('/api/context');if(b.demo!==true||!Array.isArray(b.repos)||!Array.isArray(b.actions))throw new Error('This page requires a local preview server.');
  Object.assign(context,b);const scope=$('scope');scope.replaceChildren(new Option('All included repositories',''),...b.repos.map(r=>new Option(r.id,r.id)));scope.disabled=!b.repos.length;$('question').disabled=!b.repos.length;$('submit').disabled=!b.repos.length;renderActions(b.actions);updateCoverage();
 }catch(e){$('error-text').textContent='Could not load this workspace. '+e.message;$('app-error').hidden=false;$('scope').replaceChildren(new Option('Unavailable',''));$('question').disabled=true;$('submit').disabled=true;$('scope').disabled=true}
 finally{$('retry').disabled=false}
}
$('retry').addEventListener('click',load);load();
