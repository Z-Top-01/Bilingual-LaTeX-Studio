import { parseSource } from "./sourcemap";
export interface ConsistencyFinding {severity:"warning"|"info";code:string;message:string;start:number;end:number;related?:{start:number;end:number}[]}
const metricLabels="P95\\s+(?:TTFT|ITL)|P99\\s+(?:TTFT|ITL)|TTFT|ITL|latency|throughput|goodput|accuracy|precision|recall|F1(?:\\s+score)?|attainment(?:\\s+rate)?|memory|workspace|sample\\s+size";
const numeric="[+\\-−]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?(?:[eE][+\\-]?\\d+)?";
const units="\\\\%|%|ms|us|μs|µs|ns|s|KiB|MiB|GiB|KB|MB|GB|req/s|tok/s|requests/s";
function normalize(value:string,unit:string):{number:number;dimension:string}|undefined{
 const n=Number(value.replaceAll(",","").replaceAll("−","-"));if(!Number.isFinite(n))return;
 const scale:Record<string,[number,string]>={ms:[.001,"time"],us:[.000001,"time"],"μs":[.000001,"time"],"µs":[.000001,"time"],ns:[1e-9,"time"],s:[1,"time"],KiB:[1024,"bytes"],MiB:[1048576,"bytes"],GiB:[1073741824,"bytes"],KB:[1000,"bytes"],MB:[1e6,"bytes"],GB:[1e9,"bytes"],"req/s":[1,"requests/s"],"requests/s":[1,"requests/s"],"tok/s":[1,"tokens/s"],"\\%":[1,"percent"],"%":[1,"percent"]};
 if(!unit)return{number:n,dimension:"unitless"};
 const spec=scale[unit];return spec?{number:n*spec[0],dimension:spec[1]}:undefined;
}
function almost(a:number,b:number):boolean{return Math.abs(a-b)<=Math.max(1e-12,1e-6*Math.max(Math.abs(a),Math.abs(b)))}
/** Local evidence warnings, not factual contradiction verdicts. */
export function checkScientificConsistency(text:string,uri:string):ConsistencyFinding[]{
 const findings:ConsistencyFinding[]=[],seen=new Map<string,{number:number;start:number;end:number}>();
 for(const block of parseSource(text,uri)){
  if(!block.editable)continue;
  let clean=block.source;
  for(const atom of [...block.atoms].reverse())if(!["number","symbol","whitespace"].includes(atom.kind)){
   const a=atom.start-block.start,b=atom.end-block.start;clean=clean.slice(0,a)+clean.slice(a,b).replace(/[^\r\n]/g," ")+clean.slice(b);
  }
  const emit=(code:string,message:string,start:number,end:number,related?:{start:number;end:number}[])=>findings.push({severity:"warning",code,message,start:block.start+start,end:block.start+end,...(related?{related}:{})});
  const metric=new RegExp("\\b("+metricLabels+")\\s*(?:=|:|is\\b|was\\b)\\s*("+numeric+")\\s*(?:"+ "(" +units+")(?![A-Za-z]))?","giu");
  for(const m of clean.matchAll(metric)){
   const label=m[1].toLowerCase().replace(/\s+/gu," "),value=normalize(m[2],m[3]??"");if(!value)continue;
   const start=m.index!,end=start+m[0].length;
   if(value.dimension==="percent"&&/^(?:accuracy|precision|recall|f1(?: score)?|attainment(?: rate)?)$/u.test(label)&&(value.number<0||value.number>100))emit("bounded-percent","该比例通常应在 0–100% 范围；请核对定义及原始数据。",start,end);
   if(label==="sample size"&&value.dimension==="unitless"&&(value.number<0||!Number.isInteger(value.number)))emit("sample-size","样本量通常应为非负整数；请核对统计口径。",start,end);
   const key=label+"|"+value.dimension,old=seen.get(key);
   if(old&&!almost(old.number,value.number))emit("same-label-value","相同指标名称出现不同数值；可能属于不同实验条件，请核对上下文，不能据此判定矛盾。",start,end,[{start:old.start,end:old.end}]);
   if(!old)seen.set(key,{number:value.number,start:block.start+start,end:block.start+end});
  }
  for(const m of clean.matchAll(new RegExp("\\bp\\s*=\\s*("+numeric+")(?!\\d|\\.\\d)","giu"))){
   const p=normalize(m[1],"")?.number;if(p!==undefined&&(p<0||p>1))emit("p-value-range","p 值通常在 [0,1]；请核对统计表达。",m.index!,m.index!+m[0].length);
  }
  for(const m of clean.matchAll(new RegExp("\\b(?:CI|confidence interval)\\s*[:=]?\\s*\\[\\s*("+numeric+")\\s*,\\s*("+numeric+")\\s*\\]","giu"))){
   const low=normalize(m[1],"")?.number,high=normalize(m[2],"")?.number;
   if(low!==undefined&&high!==undefined&&low>high)emit("interval-order","置信区间下界大于上界；请核对数值或次序。",m.index!,m.index!+m[0].length);
  }
 }
 return findings.slice(0,500);
}
