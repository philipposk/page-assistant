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
const stop = new Set('a an how can i do does the this it is in of to can we for tell me about use what where find and or get'.split(' '));
const MAX_FILES = 400;
const MAX_FILE_BYTES = 48_000;
const DATA_LIMIT = 4_000_000;
const tokenize = (input: string) => input.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const terms = (input: string) => Array.from(new Set(tokenize(input))).filter(t=>t.length > 1 && !stop.has(t)).slice(0,12);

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
      const words=terms(query);
      const scored: Match[][]=[];
      for (const id of repoIds) {
        const {commit,files}=repos.get(id)!;
        const perRepo: Match[]=[];
        for (const {path,lines} of files) {
          const wordSet = (value:string)=>new Set(tokenize(value));
          const pathWords=wordSet(path);
          let best: Match|undefined;
          lines.forEach((value,i)=>{
            let bodyWeight=0;
            let pathWeight=0;
            let firstHit: number|undefined;
            for (const word of value.matchAll(/[\p{L}\p{N}]+/gu)) {
              const token=word[0].toLowerCase();
              const exact=words.includes(token);
              if (!exact && !words.some(w=>token===w+'s'||w===token+'s')) continue;
              firstHit??=word.index;
              bodyWeight+=exact ? 3 : 2;
            }
            if (firstHit===undefined) return; // A filename alone is not evidence.
            for(const word of words) if(pathWords.has(word)) pathWeight++;
            const weight=Math.min(bodyWeight,30)+pathWeight;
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

