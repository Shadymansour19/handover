const $=id=>document.getElementById(id);
const SYSTEMS={'GTG':['GT-8040','GT-8050','GT-8060'],'Main Compressor':['GT-1710A','GT-1710B','GT-1710C','GT-1710D','GT-1710E'],'Booster Compressor':['GT-1050A','GT-1050B'],'Scarab GTG':[],'Workshop':[],'General':[]};
const TARGETS=Object.entries(SYSTEMS).flatMap(([s,l])=>[...l,'General'].map(e=>s+'|'+(l.length?e:'')));
const load=(k,d)=>{try{return localStorage.getItem(k)??d}catch{return d}};
const store=(k,v)=>{try{localStorage.setItem(k,v)}catch{}};
let data=null, shown=[], moves={};
let noRemarks=new Set();
try{noRemarks=new Set(JSON.parse(load('reportToWord.noRemarks','[]')))}catch{}
try{moves=JSON.parse(load('reportToWord.moves','{}'))}catch{}
$('exclude-textarea').value=load('reportToWord.exclude','Turbines Operation Status for Booster Compressors (PHV)(Phase 5)');
const norm=s=>s.toLowerCase().replace(/\s+/g,'');

function units(t){
  const u=new Set(), add=(re,f)=>{for(const m of t.matchAll(re))u.add(f(m[1].toUpperCase()))};
  add(/\b(?:G|GT|GTG|GCP|FG)\s*-?\s*(80[456]0)\b/gi,n=>'GTG|GT-'+n);
  add(/1710\s?([A-E])\b/gi,l=>'Main Compressor|GT-1710'+l);
  add(/\bMC\s*-?\s*([A-E])\b/g,l=>'Main Compressor|GT-1710'+l);
  add(/1050\s?([AB])\b/gi,l=>'Booster Compressor|GT-1050'+l);
  add(/\b(?:BC|[Bb]ooster)\s*-?\s*([AB])\b/g,l=>'Booster Compressor|GT-1050'+l);
  return [...u];
}
function route(name,text){
  if(/\bSCA\b|scarab|\bGT-80[013]0\b/i.test(name)) return 'Scarab GTG|';
  let u=units(name); if(!u.length) u=units(text);
  if(u.length===1) return u[0];
  if(u.length) { const s=u[0].split('|')[0]; if(u.every(x=>x.startsWith(s+'|'))) return s+'|General'; }
  if(/workshop/i.test(name)) return 'Workshop|';
  const all=name+' '+text;
  if(/booster/i.test(name)) return 'Booster Compressor|General';
  if(/compression station|main compressor/i.test(name)) return 'Main Compressor|General';
  if(/scarab/i.test(all)) return 'Scarab GTG|';
  if(/power generation|\bGTG\b/i.test(all)) return 'GTG|General';
  return 'General|';
}
function blocks(job){
  const out=[]; let b=null;
  for(const raw of job.lines){
    const star=raw.startsWith('*'), l=raw.replace(/^[*\-•]\s*/,'').trim();
    if(star||!b) out.push(b={title:'',details:[],status:''});
    if(!l.replace(/[.\-_]/g,'')) continue;
    const st=l.match(/^\W*work\b.*\b(done|progress)\b/i);
    if(st) b.status=st[1].toLowerCase()==='done'?'Work is Done':'Work in Progress';
    else if(!b.title) b.title=l.replace(/\s*:\s*-?$/,'');
    else b.details.push(l);
  }
  return out.length?out:[{title:'',details:[],status:''}];
}
function build(){
  const ex=$('exclude-textarea').value.split('\n').map(norm).filter(Boolean), map=new Map();
  for(const j of data.jobs){
    if(ex.some(e=>norm(j.name).includes(e)) || !($('empty').checked||j.lines.length)) continue;
    const auto=route(j.name,j.lines.join(' '));
    for(const b of blocks(j)){
      const title=b.title||j.name;
      const id=j.name+'#'+title.toLowerCase().replace(/job completed|[^a-z0-9]/g,'');
      const where=TARGETS.includes(moves[id])?moves[id]:auto;
      const key=where+j.type+id.split('#')[1];
      let it=map.get(key);
      if(!it) map.set(key,it={id,where,title,type:j.type,name:j.name,status:'',details:[],seen:new Set()});
      const sig=b.details.join('\n');
      if(!it.seen.has(sig)){it.seen.add(sig);it.details.push(...b.details)}
      if(b.status) it.status=b.status;
    }
  }
  const exPm=$('ex-pm').checked;
  return [...map.values()]
    .map(it=>{
      const isPm=/\bpm\b|preventive/i.test(it.type);
      const hideRemarks=(exPm && isPm) || noRemarks.has(it.id);
      return hideRemarks ? {...it, details:[]} : it;
    })
    .sort((a,b)=>TARGETS.indexOf(a.where)-TARGETS.indexOf(b.where));
}
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e};
const label=w=>w.split('|').filter(Boolean).join(' / ');
function walk(onSystem,onUnit,onItem){
  let sys='', where='';
  for(const it of shown){
    const [s,u]=it.where.split('|');
    if(s!==sys) onSystem(sys=s);
    if(it.where!==where){where=it.where; if(u) onUnit(u)}
    onItem(it);
  }
}
function render(){
  store('reportToWord.exclude',$('exclude-textarea').value);
  if(!data) return;
  shown=build();
  $('msg').textContent=`${shown.length} entries from ${data.jobs.length} jobs. Work orders found: ${data.wos}.`;
  $('save').disabled=!shown.length;
  const view=$('view'); view.replaceChildren();
  walk(s=>view.append(el('h2',s)), u=>view.append(el('h4',u)), it=>{
    const card=el('div'), h=el('h3'), b=el('button','Exclude'), sel=el('select');
    b.onclick=()=>{$('exclude-textarea').value=($('exclude-textarea').value.trim()+'\n'+it.name).trim();render()};

    const tog=el('button','','toggle-btn');
    tog.type='button';
    tog.setAttribute('aria-expanded','true');
    tog.title='Toggle details';
    tog.innerHTML='<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
    tog.onclick=()=>{
      const isCollapsed=card.classList.toggle('collapsed');
      tog.setAttribute('aria-expanded',String(!isCollapsed));
    };

    h.append(b,el('b',it.status),el('span',it.title),tog);
    card.append(h);
    if(it.type) card.append(el('p',it.type,'sub'));
    if(it.details.length){const ul=el('ul');ul.append(...it.details.map(d=>el('li',d)));card.append(ul)}

    const actions=el('div','','card-actions');
    sel.setAttribute('aria-label','Move to equipment');
    sel.append(...TARGETS.map(t=>new Option('Move to: '+label(t),t,false,t===it.where)));
    sel.onchange=()=>{moves[it.id]=sel.value;store('reportToWord.moves',JSON.stringify(moves));render()};

    const remLabel=el('label','','check card-check');
    const remCb=el('input'); remCb.type='checkbox';
    remCb.checked=noRemarks.has(it.id);
    remCb.onchange=()=>{
      if(remCb.checked) noRemarks.add(it.id);
      else noRemarks.delete(it.id);
      store('reportToWord.noRemarks',JSON.stringify([...noRemarks]));
      render();
    };
    remLabel.append(remCb,' Exclude remarks');

    actions.append(sel,remLabel);
    card.append(actions);
    view.append(card);
  });
}
$('file').onchange=async e=>{
  const f=e.target.files[0]; if(!f) return;
  data=null; $('view').replaceChildren(); $('save').disabled=true; $('msg').textContent='Reading…';
  try{
    data=await parseReport(pdfjsLib,new Uint8Array(await f.arrayBuffer()));
    if(!data.jobs.length){data=null;$('msg').textContent='No jobs found. Choose a Maintenance Major History Report PDF.';return}
    render();
  }catch(err){$('msg').textContent='Could not read this PDF: '+err.message}
};
for(const id of ['exclude-textarea','ex-pm','empty']) $(id).oninput=render;
$('save').onclick=async()=>{
  const {Document,Packer,Paragraph,TextRun,Tab}=docx;
  const P=(text,run={},o={})=>new Paragraph({children:[new TextRun({text,...run})],...o});
  const shade=fill=>({shading:{fill,type:'clear'},spacing:{before:240,after:80},keepNext:true});
  const body=[P($('title').value,{bold:true,size:32}),P(data.period,{italics:true,size:28})];
  walk(s=>body.push(P(s,{bold:true,size:28,color:'FFFFFF'},shade('1E293B'))),
    u=>body.push(P(u,{bold:true,color:'2563EB'},shade('E2E8F0'))),
    it=>{
      const runs=[new TextRun({text:it.title,bold:true})];
      if(it.status) runs.push(new TextRun({bold:true,color:it.status==='Work is Done'?'15803D':'B45309',children:[new Tab(),it.status]}));
      body.push(new Paragraph({children:runs,tabStops:[{type:'right',position:9020}],spacing:{before:160},keepNext:true}));
      if(it.type) body.push(P(it.type,{italics:true,color:'2563EB',size:20}));
      for(const d of it.details) body.push(P(d,{},{bullet:{level:0}}));
    });
  const doc=new Document({styles:{default:{document:{run:{font:'Calibri',size:24}}}},sections:[{properties:{page:{size:{width:11906,height:16838}}},children:body}]});
  const a=el('a');
  a.href=URL.createObjectURL(await Packer.toBlob(doc));
  a.download=($('title').value||'Report')+'.docx'; a.click();
};

$('title').value=load('reportToWord.title',$('title').value);
$('title').addEventListener('input',e=>store('reportToWord.title',e.target.value));
for(const id of ['ex-pm','empty']){
  const box=$(id), key='reportToWord.'+id;
  box.checked=load(key,String(box.checked))==='true';
  box.addEventListener('change',()=>store(key,box.checked));
}

const hasFiles=e=>e.dataTransfer.types.includes('Files');
const hint=on=>document.body.classList.toggle('dragging',on);
document.addEventListener('dragover',e=>{
  if(!hasFiles(e)) return;
  e.preventDefault(); hint(true);
});
document.addEventListener('dragleave',e=>{if(!e.relatedTarget) hint(false)});
document.addEventListener('drop',e=>{
  if(!hasFiles(e)) return;
  e.preventDefault(); hint(false);
  $('file').files=e.dataTransfer.files;
  $('file').onchange({target:$('file')});
});