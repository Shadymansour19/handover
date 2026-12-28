async function parseReport(lib, data){
  const pdf = await lib.getDocument({data}).promise;
  const jobs=[]; let type=null, job=null, period='', total=null, wos=0, prevEnd=0;
  for(let p=1;p<=pdf.numPages && total===null;p++){
    const items=(await (await pdf.getPage(p)).getTextContent()).items.filter(i=>i.str.trim());
    const rows=[];
    items.sort((a,b)=>b.transform[5]-a.transform[5]).forEach(i=>{
      let r=rows[rows.length-1];
      if(!r||r.y-i.transform[5]>3) rows.push(r={y:i.transform[5],i:[]});
      r.i.push(i);
    });
    for(const r of rows){
      r.i.sort((a,b)=>a.transform[4]-b.transform[4]);
      const all=r.i.map(i=>i.str).join(' ').replace(/\s+/g,' ').trim();
      if(/Page \d+ of \d+/.test(all)) continue;
      const d=all.match(/From\s*:\s*([\d/]+)\s*To\s*([\d/]+)/); if(d) period=d[1]+' to '+d[2];
      const end=all.match(/No Of Completed Jobs\s*(\d+)/i); if(end){total=+end[1];break;}
      const keep=r.i.filter(i=>{
        const x=i.transform[4], s=i.str.trim();
        if(x<440) return true;
        const m=s.match(/\b20\d\d-\d{3,6}\b/g); if(m) wos+=m.length;
        return !/^(20\d\d-\d{3,6}|\d\d\/\d\d\/\d{4}|1|\s)+$/.test(s);
      });
      if(!keep.length) continue;
      const x=keep[0].transform[4], last=keep[keep.length-1];
      let t='', e=null;
      for(const i of keep){ if(e!==null && i.transform[4]-e>1.5) t+=' '; t+=i.str; e=i.transform[4]+i.width; }
      t=t.replace(/\s+/g,' ').trim();
      const h=t.match(/^Carried Out (.+?) For\s*:?$/i);
      if(h){ type=/corrective/i.test(h[1])?'':h[1].replace(/\s*-\s*/g,'-'); job=null; continue; }
      if(x<110){ job=null; continue; }
      if(x<124){
        if(type===null) continue;
        if(/^[\w\/.-]+ : /.test(t)) jobs.push(job={type,name:t,lines:[]});
        else if(job && job.lines.length) job.lines[job.lines.length-1]+=' '+t;
        else if(job) job.name+=' '+t;
      } else if(job){
        const L=job.lines;
        if(L.length && prevEnd>500 && !/^([*\-•]|work\b)/i.test(t)) L[L.length-1]+=' '+t;
        else L.push(t);
        prevEnd=last.transform[4]+last.width;
      }
    }
  }
  return {jobs,period,total,wos};
}
