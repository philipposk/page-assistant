import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';

/** Trusted operator configuration, NOT request input. Only marked paths are indexed. */
export interface RepositoryAttachment {
  id: string;
  root: string;
  commit: string;
  include: readonly string[];
}
export interface RepositorySource {
  repo: string; path: string; commit: string; line: number; endLine: number; excerpt: string;
}
interface Snapshot {
  id: string; commit: string; files: {path:string; lines:string[]}[]; omitted: number;
}
type Match = RepositorySource & {weight:number};
export interface RepositoryTool {
  context(): {id:string;commit:string;indexed:number;omitted:number}[];
  search(query:unknown,repoIds:unknown): {sources:RepositorySource[];message:string};
}

const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const repoId = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const pathOk = /^(?:[a-zA-Z0-9._@()+ -]+\/)*[a-zA-Z0-9._@()+ -]+$/;
const excludedPath = /(?:^|\/)(?:\.[^/]+|node_modules|vendor|coverage|dist|build|fixtures|secrets?|credentials?|private-keys?)(?:\/|\.|$)|(?:\.pem|\.key|\.pfx|\.p12|\.kdbx|\.env)(?:\.|$)/i;
const textPath = /(?:\.(?:mdx?|txt|json|ya?ml|toml|tsx?|jsx?|m?js|py|rb|rs|go|java|swift|css|html|sql|sh)|(?:^|\/)(?:README|Makefile|Dockerfile|AGENTS))$/i;
const secretText = /-----BEGIN [^-\n]+ PRIVATE KEY-----|\b(?:sk-(?:proj-|ant-|or-)?[a-z0-9_-]{20,}|gh[pousr]_[a-z0-9_]{20,}|github_pat_[a-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b|\b(?:password|client_secret|api[_-]?key|access[_-]?token|bearer)\b["']?\s*(?:[:=]\s*|\s+)["'][^"'\n]{12,}["']/i;
const decimal = /^[0-9]+$/;
const stop = new Set((
  'a an how can i do does the this it is are was were be been being have has had in of to we for tell me about use what where find and or get my your handle handles handled '+
  'hvordan hvor hvad hvilken hvilke jeg vi du man kan skal må er har det den de en et min mit mine din dit dine '+
  'på til fra om af og eller som ved med i at der her gør finder se vis mig'
).split(' '));
const MAX_FILES = 400;
const MAX_FILE_BYTES = 48_000;
const DATA_LIMIT = 4_000_000;
const concepts = new Map<string,string>();
const aliases = new Map<string,string[]>();
const actions = new Set(['export','change','delete','create','import','cancel']);
for (const [head, ...variants] of [
  ['export','exports','exporting','exported','eksport','eksporter','eksportér','eksporterer','eksportere'],
  ['change','changes','changing','changed','ændr','ændre','ændrer','ændring'],
  ['delete','deletes','deleting','deleted','slet','slette','sletter'],
  ['create','creates','creating','created','opret','oprette','opretter'],
  ['import','imports','importing','imported','importer','importér','importere','importerer'],
  ['cancel','cancels','canceled','cancelled','annuller','annullér','annullere','aflys','aflyse','aflyser'],
  ['pipeline','pipelines','salgspipeline','salgspipelinen','pipelinens','pipelinen'],
  ['aftale','aftalen','aftaler','aftalerne'],
  ['faktura','fakturaen','fakturaer','invoice','invoices'],
  ['filter','filters','filtrene','filtre','filteret'],
]) {
  aliases.set(head,[head,...variants]);
  for (const word of [head,...variants]) concepts.set(word,head);
}
const normalized = (word:string) => word.toLowerCase().normalize('NFC');
const concept = (word:string) => concepts.get(word) ?? (word.length>4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0,-1) : word);
const sourceWords = /[\p{L}\p{M}\p{N}]+/gu;
const codePath = /\.[cm]?[jt]sx?$/i;
const moduleKeyword = /^\s*(?:export|import)\b/;
const queryExample = /^\s*(?:node|npx|npm|pnpm|page-assistant)\b[^\n]*\brepo-search\b/;

// Split camelCase identifier parts while retaining the UTF-16 offsets the
// excerpt slicer expects. Keep accented words intact.
function* searchableWords(value:string): Generator<{token:string;offset:number}> {
  for (const raw of value.matchAll(sourceWords)) {
    const word=raw[0], offset=raw.index;
    const token=normalized(word);
    yield {token,offset};
    if (/^[A-Za-z0-9]+$/.test(word) && /[a-z][A-Z]|[A-Z]{2}[a-z]/.test(word)) {
      for (const part of word.matchAll(/[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|[0-9]+/g)) {
        if (part[0].length<word.length) yield {token:normalized(part[0]),offset:offset+part.index};
      }
    }
  }
}

function queryTerms(query:string) {
  const relevant = new Map<string,string>();
  for (const {token} of searchableWords(query)) {
    if (token.length>1 && !stop.has(token)) relevant.set(concept(token),token);
    if (relevant.size>=12) break;
  }
  return relevant;
}

function git(dir: string, args: string[], maxBuffer=8_000_000, input?: string) {
  // Fixed Git verbs and validated object identifiers only. No shell, filters, network, or repo instructions.
  return execFileSync('git',['--no-replace-objects','--no-pager','-C',dir,...args], {
    env:{ PATH:process.env.PATH, GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null',
      GIT_NO_LAZY_FETCH:'1', GIT_TERMINAL_PROMPT:'0', LC_ALL:'C' },
    maxBuffer, input, timeout:7000, stdio:[input ? 'pipe' : 'ignore','pipe','pipe']
  });
}

function snapshot({id, root, commit, include}: RepositoryAttachment): Snapshot {
  if (typeof id!=='string' || typeof commit!=='string' || !repoId.test(id) || typeof root !== 'string' || !isAbsolute(root) || !oid.test(commit) || !Array.isArray(include) || !include.length || include.length>100 ||
      include.some(path=>typeof path!=='string' || !pathOk.test(path) || path.split('/').some(part=>part==='.'||part==='..'))) {
    throw new Error('Invalid trusted repository configuration.');
  }
  const dir = realpathSync(root);
  if (git(dir,['cat-file','-t',commit]).toString().trim() !== 'commit') throw new Error('Pin a commit, not a branch or another object.');
  const raw = git(dir,['ls-tree','-r','-z','-l',commit]).toString().split('\0').filter(Boolean);
  const files: Snapshot['files'] = [];
  let omitted = 0;
  const selected: {path:string; hash:string; size:number}[] = [];
  let bytes = 0;
  for (const entry of raw) {
    const tab = entry.indexOf('\t');
    const [mode, type, hash, size] = entry.slice(0,tab).trim().split(/\s+/);
    const path = entry.slice(tab+1);
    if (tab<0 || !['100644','100755'].includes(mode) || type!=='blob' || !oid.test(hash) ||
        !decimal.test(size) || Number(size)>MAX_FILE_BYTES || selected.length>=MAX_FILES ||
        bytes+Number(size)>DATA_LIMIT || !pathOk.test(path) || !include.some(prefix=>path===prefix||path.startsWith(prefix+'/')) || excludedPath.test(path) || !textPath.test(path)) {
      omitted++; continue;
    }
    selected.push({path,hash,size:Number(size)});
    bytes+=Number(size);
  }
  if (!selected.length) return {id,commit,files,omitted};
  const contents=git(dir,['cat-file','--batch'],DATA_LIMIT+MAX_FILES*120,selected.map(file=>file.hash).join('\n')+'\n');
  let offset=0;
  for(const {path,hash,size} of selected) {
    const newline=contents.indexOf(10,offset);
    const end=newline+1+size;
    if(newline<0 || contents.subarray(offset,newline).toString('ascii')!==`${hash} blob ${size}` || contents[end]!==10) {
      throw new Error('The local repository snapshot is incomplete.');
    }
    const buffer=contents.subarray(newline+1,end);
    offset=end+1;
    if (buffer.includes(0)) { omitted++; continue; }
    let body;
    try { body = new TextDecoder('utf-8',{fatal:true}).decode(buffer); }
    catch { omitted++; continue; }
    if (secretText.test(body)) { omitted++; continue; }
    files.push({path, lines:body.split(/\r?\n/)});
  }
  if(offset!==contents.length) throw new Error('The local repository snapshot is incomplete.');
  return {id,commit,files,omitted};
}

// The trusted host supplies a pre-authorized attachment list for the current session.
// Never accept directories, commits, or other users' repo selections from the browser.
export function createRepositoryTool(attachments: readonly RepositoryAttachment[]): RepositoryTool {
  if (!Array.isArray(attachments) || attachments.length>12) throw new Error('Invalid number of attachments.');
  const repos = new Map<string, Snapshot>();
  for (const item of attachments) {
    if (!item || typeof item!=='object') throw new Error('Invalid trusted repository configuration.');
    if (repos.has(item.id)) throw new Error('Duplicate repository.');
    repos.set(item.id,snapshot(item));
  }
  return Object.freeze({
    context() {
      return Array.from(repos.values(),({id,commit,files,omitted})=>({id,commit,indexed:files.length,omitted}));
    },
    search(query: unknown, repoIds: unknown) {
      if (typeof query!=='string' || !query.trim() || query.length>300 ||
          !Array.isArray(repoIds) || !repoIds.length || repoIds.length>repos.size ||
          new Set(repoIds).size!==repoIds.length || repoIds.some(id=>typeof id!=='string'||!repos.has(id))) {
        throw new Error('Choose an attached repository and enter a question (up to 300 characters).');
      }
      const words=queryTerms(query);
      const requestedActions=[...words.keys()].filter(w=>actions.has(w));
      const requestedTopics=words.size-requestedActions.length;
      const minimumTopics=requestedTopics <= 2 ? requestedTopics : Math.ceil(requestedTopics*.6);
      // A substring prefilter only avoids tokenizing lines that cannot match.
      // It is not evidence itself; precise, Unicode-aware checks follow.
      const spellings=[...words.keys()].flatMap(key=>aliases.get(key) ?? [key]);
      if (!spellings.length) return {sources:[],message:'No matching excerpt in the indexed files. Try a feature name or fewer words.'};
      const scored: Match[][]=[];
      for (const id of repoIds) {
        const {commit,files}=repos.get(id)!;
        const perRepo: Match[]=[];
        for (const {path,lines} of files) {
          const pathWords=new Set([...searchableWords(path)].map(w=>concept(w.token)));
          const pathWeight=Math.min(3,[...words.keys()].filter(word=>pathWords.has(word)).length);
          const isCode=codePath.test(path);
          let best: Match|undefined;
          lines.forEach((value,i)=>{
            const lower=normalized(value);
            if (!spellings.some(word=>lower.includes(word)) || queryExample.test(value)) return;
            const declaration=isCode ? moduleKeyword.exec(value) : null;
            const hits=new Map<string,boolean>();
            let firstHit: number|undefined;
            for (const {token,offset} of searchableWords(value)) {
              // TypeScript's module keyword does not constitute a product feature.
              if (declaration && offset < declaration[0].length) continue;
              const key=concept(token);
              if (!words.has(key)) continue;
              hits.set(key, Boolean(hits.get(key)) || words.get(key)===token);
              firstHit??=offset;
            }
            const actionMatches=requestedActions.filter(key=>hits.has(key)).length;
            const topicMatches=hits.size-actionMatches;
            if (firstHit===undefined || topicMatches<minimumTopics || actionMatches!==requestedActions.length) return;
            const exactness=[...hits.values()].filter(Boolean).length;
            // Unique concept coverage outranks repeated keywords. Paths only
            // break ties and never contribute to the evidence threshold.
            const weight=hits.size*20 + exactness + pathWeight + (/\.mdx?$/i.test(path) ? 3 : 0);
            if (best && best.weight>=weight) return;
            const start=Math.max(0,i-1), end=Math.min(lines.length,i+2);
            const excerpt=lines.slice(start,end).map((text,n)=>{
              const offset=n+start===i ? Math.max(0,firstHit-65) : 0;
              return (offset>0 ? '…' : '')+text.slice(offset,offset+240)+(text.length>offset+240 ? '…' : '');
            }).join('\n');
            best={repo:id,path,commit,line:start+1,endLine:end,excerpt,weight};
          });
          if (best) perRepo.push(best);
        }
        perRepo.sort((a,b)=>b.weight-a.weight);
        // Keep one relevant source per selected repo when present; don't claim missing data means absence.
        scored.push(perRepo.slice(0,3));
      }
      const first=scored.flatMap(group=>group.slice(0,1));
      const rest=scored.flatMap(group=>group.slice(1)).sort((a,b)=>b.weight-a.weight);
      const sources=[...first,...rest].slice(0,12).map(({weight,...source})=>source);
      return { sources, message:sources.length ? 'Matching excerpts from the selected repository snapshots.' :
        'No matching excerpt in the indexed files. Try a feature name or fewer words.' };
    }
  });
}

