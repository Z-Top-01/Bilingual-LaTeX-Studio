import * as vscode from 'vscode';
import { StudioController } from './host/controller';
import { secretForEndpoint } from './host/secrets';
import { ApiSettingsPanel } from './host/apiSettings';
import { Diagnostics } from './host/diagnostics';
let controller:StudioController|undefined;
let legacy:any;
let settingsPanel:ApiSettingsPanel|undefined;
let testing=false;
export function controllerForTests(){return testing?controller:undefined;}
function currentSecret(){return secretForEndpoint(vscode.workspace.getConfiguration('bilingualStudio').get('baseUrl','https://api.openai.com/v1'));}
async function activeDoc(controller:StudioController,project=false,resource?:vscode.Uri){
  const isTex=(d:vscode.TextDocument|undefined)=>Boolean(d&&d.uri.scheme==='file'&&/\.tex$/i.test(d.uri.fsPath)&&!d.isUntitled);
  let doc:vscode.TextDocument|undefined;
  try{
    if(resource?.scheme==='file'&&/\.tex$/i.test(resource.fsPath))doc=await vscode.workspace.openTextDocument(resource);
    if(!isTex(doc))doc=vscode.window.activeTextEditor?.document;
    if(!isTex(doc)){
      const visible=vscode.window.visibleTextEditors.map(e=>e.document).filter(isTex);
      if(visible.length===1)doc=visible[0];
    }
    if(!isTex(doc)){
      const selected=await vscode.window.showOpenDialog({title:'选择要打开中文镜像的 LaTeX 文件',openLabel:'打开中文镜像',canSelectMany:false,
        canSelectFiles:true,canSelectFolders:false,filters:{'LaTeX':['tex']},defaultUri:vscode.workspace.workspaceFolders?.[0]?.uri});
      if(!selected?.length)return;
      doc=await vscode.workspace.openTextDocument(selected[0]);
      await vscode.window.showTextDocument(doc,{preview:false});
    }
    if(!doc||!isTex(doc))return;
    if(project)await controller.openProject(doc);else await controller.openDocument(doc);
  }catch(e){await vscode.window.showErrorMessage(e instanceof Error?e.message:'无法打开中文镜像');}
}
export async function activate(context:vscode.ExtensionContext){
  testing=context.extensionMode===vscode.ExtensionMode.Test||Boolean(process.env.BLS_TEST_WORKSPACE&&process.env.BLS_TEST_REPORT&&process.env.BLS_TEST_PROJECT);
  const diagnosticChannel=vscode.window.createOutputChannel('Bilingual LaTeX Studio · API 诊断',{log:true});
  const diagnostics=new Diagnostics(diagnosticChannel);
  controller=new StudioController(context,diagnostics);await controller.init();
  const c=controller;
  const apiSettings=new ApiSettingsPanel(context,diagnostics);settingsPanel=apiSettings;
  context.subscriptions.push(c,apiSettings,diagnosticChannel,
    vscode.commands.registerCommand('bilingualStudio.open',(resource?:vscode.Uri)=>activeDoc(c,false,resource)),
    vscode.commands.registerCommand('bilingualStudio.openProject',()=>activeDoc(c,true)),
    vscode.commands.registerCommand('bilingualStudio.refresh',()=>c.handleMessage({type:'refresh'})),
    vscode.commands.registerCommand('bilingualStudio.retranslateSelection',async(resource?:vscode.Uri)=>{
      const editor=vscode.window.activeTextEditor;
      if(!editor||editor.document.uri.scheme!=='file'||!(/\.tex$/i.test(editor.document.uri.fsPath))||
        (resource?.scheme==='file'&&resource.toString()!==editor.document.uri.toString())){
        await vscode.window.showInformationMessage('请在当前英文 LaTeX 编辑器中选中需要重新翻译的段落。');return;
      }
      try{await c.retranslateEnglishSelection(editor.document,editor.selections);}catch(e){await vscode.window.showErrorMessage(e instanceof Error?e.message:'无法重新翻译选区。');}
    }),
    vscode.commands.registerCommand('bilingualStudio.configure',()=>apiSettings.open()),
    vscode.commands.registerCommand('bilingualStudio.setApiKey',()=>apiSettings.open()),
    vscode.commands.registerCommand('bilingualStudio.clearApiKey',async()=>{await context.secrets.delete(currentSecret());await vscode.window.showInformationMessage('API Key 已删除。');}),
    vscode.commands.registerCommand('bilingualStudio.clearTranslationCache',()=>c.clearTranslationCache()),
    vscode.commands.registerCommand('bilingualStudio.showDiagnostics',()=>diagnosticChannel.show(true)),
    vscode.commands.registerCommand('bilingualStudio.moveWindow',()=>c.movePanelToWindow()),
    vscode.window.registerWebviewPanelSerializer('bilingualStudio.mirror',{async deserializeWebviewPanel(panel){c.restorePanel(panel);}})
  );
  try{legacy=require('../legacy/dist/extension.js');legacy.activate(context);}
  catch(e){console.warn('Legacy PaperMirror reference mode not available',e instanceof Error?e.name:'unknown');}
  return testing?{controller:c}:Object.freeze({version:'0.1.14'});
}
export function deactivate(){settingsPanel?.dispose();settingsPanel=undefined;controller?.dispose();controller=undefined;testing=false;try{legacy?.deactivate?.();}catch{}}
