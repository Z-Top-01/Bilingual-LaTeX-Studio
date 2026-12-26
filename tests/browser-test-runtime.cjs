'use strict';
const fs=require('node:fs');
const path=require('node:path');
// Public default: project-pinned Playwright + its installed Chromium. The
// optional overrides are explicit developer inputs, not machine-specific paths.
function browserRuntime(){
  let playwright;
  try{playwright=require('playwright');}catch{
    if(process.env.BLS_PLAYWRIGHT_PATH)playwright=require(path.resolve(process.env.BLS_PLAYWRIGHT_PATH));
  }
  if(!playwright)return {playwright,executable:undefined,available:false};
  const override=process.env.BLS_CHROMIUM_PATH;
  const edgeRoots=process.platform==='win32'?[process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA].filter(Boolean):[];
  const candidates=override?[path.resolve(override)]:[playwright.chromium.executablePath(),...edgeRoots.map(root=>path.join(root,'Microsoft','Edge','Application','msedge.exe'))];
  const executable=candidates.find(p=>p&&fs.existsSync(p));
  if(override&&!executable)throw Error('BLS_CHROMIUM_PATH does not point to an existing executable');
  return {playwright,executable,available:!!executable};
}
module.exports={browserRuntime};
