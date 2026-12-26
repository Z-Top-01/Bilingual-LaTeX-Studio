import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
test('native editor title launcher has icon, a primary navigation group and existing activation command',()=>{
  const p=JSON.parse(readFileSync(join(process.cwd(),'package.json'),'utf8'));
  const menu=p.contributes.menus['editor/title'].find((x:any)=>x.command==='bilingualStudio.open');
  assert.equal(menu.group,'navigation@0');
  const cmd=p.contributes.commands.find((x:any)=>x.command==='bilingualStudio.open');
  assert.ok(cmd.icon.light&&cmd.icon.dark);
  assert.ok(existsSync(join(process.cwd(),cmd.icon.light)));
  assert.ok(existsSync(join(process.cwd(),cmd.icon.dark)));
  assert.ok(p.activationEvents.includes('onCommand:bilingualStudio.open'));
});
