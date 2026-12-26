const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vscode = require('vscode');
const delay = ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,desc,timeout=10000){
  let last;const end=Date.now()+timeout;
  while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=e;} await delay(100);}
  throw new Error('Timeout: '+desc+'; last '+String(last));
}
class CDP {
  constructor(url){this.ws=new WebSocket(url);this.id=0;this.pending=new Map();}
  async open(){
    await new Promise((resolve,reject)=>{this.ws.addEventListener('open',resolve,{once:true});this.ws.addEventListener('error',reject,{once:true});});
    this.ws.addEventListener('message',e=>{try{const m=JSON.parse(e.data);if(!m.id)return;const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);clearTimeout(p.timeout);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}catch{}});
  }
  send(method,params={}){
    return new Promise((resolve,reject)=>{const id=++this.id;const timeout=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP request timed out '+method));},5000);this.pending.set(id,{resolve,reject,timeout});this.ws.send(JSON.stringify({id,method,params}));});
  }
  async eval(expression){const r=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;}
  close(){this.ws.close();}
}
async function workbench(port){
  return until(async()=>{
    const res=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1000)});
    const list=await res.json();
    for(const page of list.filter(x=>x.type==='page'&&x.webSocketDebuggerUrl)){
      const c=new CDP(page.webSocketDebuggerUrl);
      try{await c.open();if(await c.eval("!!document.querySelector('.monaco-workbench')"))return c;}catch{}
      c.close();
    }return undefined;
  },'isolated desktop workbench debugging target',10000);
}
async function run(){
  const result={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,node:process.version,mode:'installed VSIX, isolated profile, local Electron DevTools target'}};
  const project=process.env.BLS_TEST_PROJECT,workspace=process.env.BLS_TEST_WORKSPACE,report=process.env.BLS_TEST_REPORT;
  let client;
  async function test(name,fn){try{await fn();result.passed++;result.tests.push({name,status:'PASS'});console.log('[PASS] '+name);}catch(e){result.failures++;result.tests.push({name,status:'FAIL',error:e.stack||String(e)});console.error('[FAIL] '+name+' '+(e.stack||e));}}
  let ext,cmdId,contribution,cmd,doc,editor;
  try{
    result.environment.vsixSha256=crypto.createHash('sha256').update(fs.readFileSync(process.env.BLS_TEST_VSIX)).digest('hex');
    await test('installed VSIX has native editor/title toolbar menu and a valid icon',async()=>{
      const pkg=JSON.parse(fs.readFileSync((process.env.BLS_TEST_MANIFEST||path.join(project,'package.json')),'utf8'));
      ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);
      assert.ok(ext,'installed extension missing');
      assert.notEqual(path.resolve(ext.extensionPath).toLowerCase(),path.resolve(project).toLowerCase());
      result.environment.extensionVersion=ext.packageJSON.version;
      assert.equal(ext.packageJSON.version,pkg.version);
      const commands=ext.packageJSON.contributes.commands;
      const menus=ext.packageJSON.contributes.menus?.['editor/title']||[];
      contribution=menus.find(m=>m.command==='bilingualStudio.open'&&String(m.group||'').startsWith('navigation'));
      assert.ok(contribution,'native navigation/editor/title contribution not found');
      cmdId=contribution.command;cmd=commands.find(c=>c.command===cmdId);
      assert.ok(cmd&&cmd.icon,'toolbar command lacks native icon');
      assert.match(String(contribution.when),/resourceScheme\s*==\s*file/,'toolbar not scoped to file resource');assert.match(String(contribution.when),/resourceScheme\s*==\s*untitled/,'untitled fallback missing');
      for(const icon of typeof cmd.icon==='string'?[cmd.icon]:Object.values(cmd.icon)){if(typeof icon==='string'&&!icon.startsWith('$('))assert.ok(fs.existsSync(path.join(ext.extensionPath,icon)),'missing icon asset '+icon);}
      result.environment.menu={command:cmdId,title:cmd.title,group:contribution.group,when:contribution.when,icon:cmd.icon};
      await ext.activate();
      assert.ok((await vscode.commands.getCommands()).includes(cmdId),'toolbar command not registered');
    });
    if(!cmdId)throw Error('Toolbar contribution unavailable');
    await test('actual LaTeX editor displays native launch button; clicking opens mirror',async()=>{
      const file=path.join(workspace,'main.tex');
      doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      editor=await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});
      assert.equal(vscode.window.activeTextEditor.document.uri.toString(),doc.uri.toString());
      client=await workbench(Number(process.env.BLS_TEST_CDP_PORT));
      const title=String(cmd.shortTitle||cmd.title);
      const labelMatch=JSON.stringify([title,String(cmd.title)]);
      // Native Monaco action bar uses an aria-label or title on the action-label element.
      const probe="(() => Array.from(document.querySelectorAll('.editor-actions .action-item')).map(e=>({label:(e.querySelector('.action-label')?.getAttribute('aria-label')||e.getAttribute('aria-label')||e.getAttribute('title')||e.querySelector('.action-label')?.getAttribute('title')||''),class:e.querySelector('.action-label')?.className||'',text:e.textContent||'',html:e.outerHTML.slice(0,450)})))()";
      const match=await until(async()=>{
        const data=await client.eval(probe);result.environment.toolbarCandidates=data;
        return data.find(x=>[title,String(cmd.title)].some(s=>s&&x.label.includes(s)));
      },'visible toolbar action for .tex',12000);
      assert.ok(match.class||match.label);
      result.environment.toolbarMatched=match;
      const click="(() => { const labels="+labelMatch+";const nodes=Array.from(document.querySelectorAll('.editor-actions .action-item'));const item=nodes.find(e=>{const a=e.querySelector('.action-label')||e;const l=a.getAttribute('aria-label')||e.getAttribute('aria-label')||e.getAttribute('title')||a.getAttribute('title')||'';return labels.some(s=>s&&l.includes(s))}); if(!item)return false;const a=item.querySelector('.action-label')||item;a.click();return true;})()";
      const rect=await client.eval(click.replace('a.click();return true;','const r=a.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height};'));
      assert.ok(rect&&rect.w>0&&rect.h>0,'toolbar action is not actually visible');
      result.environment.toolbarIconRect={width:rect.w,height:rect.h};
      const before=await client.send('Page.captureScreenshot',{format:'png'});
      const beforePath=path.join(path.dirname(report),'toolbar-before.png');fs.writeFileSync(beforePath,Buffer.from(before.data,'base64'));
      result.environment.screenshotBefore=beforePath;
      await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:rect.x,y:rect.y});
      await client.send('Input.dispatchMouseEvent',{type:'mousePressed',x:rect.x,y:rect.y,button:'left',clickCount:1});
      await client.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:rect.x,y:rect.y,button:'left',clickCount:1});
      await until(()=>vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.input instanceof vscode.TabInputWebview&&String(t.input.viewType).includes('bilingualStudio')), 'actual mirror Webview tab after toolbar click',12000);
      const api=await ext.activate();
      await until(async()=>{const state=api?.controller&&await api.controller.snapshot();return state?.documentUri===doc.uri.toString()&&state.blocks?.length>0;},'toolbar opens actual source document snapshot');
      await delay(3000);
      const after=await client.send('Page.captureScreenshot',{format:'png'});
      const afterPath=path.join(path.dirname(report),'toolbar-after.png');fs.writeFileSync(afterPath,Buffer.from(after.data,'base64'));
      result.environment.screenshotAfter=afterPath;
    });
    await test('native resource URI takes precedence over a different active editor',async()=>{
      const plainPath=path.join(workspace,'note.txt');fs.writeFileSync(plainPath,'Synthetic plain text.');
      const plain=await vscode.workspace.openTextDocument(vscode.Uri.file(plainPath));
      await vscode.window.showTextDocument(plain,{preview:false,preserveFocus:false});
      assert.equal(plain.languageId,'plaintext');
      for(const tab of vscode.window.tabGroups.all.flatMap(g=>g.tabs).filter(t=>t.input instanceof vscode.TabInputWebview&&String(t.input.viewType).includes('bilingualStudio')))await vscode.window.tabGroups.close(tab,true);
      await vscode.window.showTextDocument(plain,{preview:false,preserveFocus:false});
      assert.equal(vscode.window.activeTextEditor.document.uri.toString(),plain.uri.toString());
      await vscode.commands.executeCommand(cmdId,doc.uri);
      const tab=await until(()=>vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.input instanceof vscode.TabInputWebview&&String(t.input.viewType).includes('bilingualStudio')), 'actual Webview for URI command');
      assert.ok(tab);
      const api=await ext.activate();
      if(api?.controller){const snapshot=await api.controller.snapshot();assert.equal(snapshot.documentUri,doc.uri.toString(),'native Uri command should open clicked resource, not unrelated active editor');}
    });
  }catch(e){result.failures++;result.tests.push({name:'toolbar infrastructure',status:'FAIL',error:e.stack||String(e)});}
  finally{client?.close();fs.writeFileSync(report,JSON.stringify(result,null,2));}
  if(result.failures)throw Error(result.failures+' toolbar integration test(s) failed');
}
module.exports={run};
