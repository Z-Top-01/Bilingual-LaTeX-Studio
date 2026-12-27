/* Bilingual LaTeX Studio. Render untrusted manuscript/provider text only as text nodes. */
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const nodes = new Map();
  const drafts = new Map();
  const insertionDrafts = new Map();
  const formulaDrafts = new Map();
  const tableDrafts = new Map();
  const inlinePending = new Map();
  const timers = new Map();
  const acknowledgements = new Map();
  let snapshot = null;
  let deferredSnapshot = null;
  let sourceVisible = false;
  let diagnosticsVisible = false;
  let sessionEpoch;
  let progressTimer=null;
  let revisionClock = 0;
  let mathReadyPromise;
  let mathWork=Promise.resolve();
  const versions = new Map();
  const keyOf = (uri, id) => JSON.stringify([String(uri || ''), String(id || '')]);
  const saved = vscode.getState() || {};
  const rs=saved.researchUi&&typeof saved.researchUi==='object'?saved.researchUi:{};
  let readingLayout=['zh','side','stack'].includes(rs.layout)?rs.layout:'zh';
  let sidebarTab=['outline','search','annotations','tools'].includes(rs.tab)?rs.tab:'outline';
  let sidebarOpen=rs.open===true;
  const collapsedSections=new Set(Array.isArray(rs.collapsed)?rs.collapsed.filter(x=>typeof x==='string'):[]);
  const noteDrafts=new Map(Array.isArray(rs.noteDrafts)?rs.noteDrafts.filter(x=>Array.isArray(x)&&typeof x[0]==='string'&&typeof x[1]==='string'):[]);
  let selectedResearchId='',sectionMembership=new Map(),outlineSignature='',annotationSignature='',glossarySignature='',searchTimer,viewportTimer;
  let visibleObserver,visibleKeys=new Set(),lastViewport='',researchResult=null,resultCount=0;
  let pendingResearchAction=null;
  let richResearchDraft=rs.richEdit&&typeof rs.richEdit.documentUri==='string'&&typeof rs.richEdit.blockId==='string'&&typeof rs.richEdit.baseHash==='string'&&typeof rs.richEdit.text==='string'?rs.richEdit:null;
  if (Array.isArray(saved.pendingDrafts)) for (const draft of saved.pendingDrafts) {
    if (validDraft(draft)) {
      drafts.set(keyOf(draft.documentUri, draft.blockId), draft);
      revisionClock = Math.max(revisionClock, draft.revision);
    }
  }
  if (Array.isArray(saved.insertionDrafts)) for (const d of saved.insertionDrafts) if(validDraft(d)) { insertionDrafts.set(keyOf(d.documentUri,d.blockId),d); revisionClock=Math.max(revisionClock,d.revision); }
  if (Array.isArray(saved.formulaDrafts)) for (const d of saved.formulaDrafts) if(validDraft(d)&&typeof d.formulaId==='string') {formulaDrafts.set(keyOf(d.documentUri,d.blockId),d);revisionClock=Math.max(revisionClock,d.revision);}
  if(Array.isArray(saved.tableDrafts))for(const d of saved.tableDrafts)if(validDraft(d)&&typeof d.tableId==="string"&&typeof d.cellId==="string"){tableDrafts.set(keyOf(d.documentUri,d.blockId),d);revisionClock=Math.max(revisionClock,d.revision);}
  if(Array.isArray(saved.inlinePending))for(const d of saved.inlinePending)if(d&&typeof d.documentUri==='string'&&typeof d.blockId==='string'&&typeof d.id==='string'&&typeof d.text==='string'&&typeof d.baseHash==='string')inlinePending.set(keyOf(d.documentUri,d.blockId),d);
  if (Array.isArray(saved.pendingOperations)) for (const ack of saved.pendingOperations) {
    if (ack && typeof ack.operationId === 'string' && typeof ack.key === 'string' && Number.isSafeInteger(ack.revision)) acknowledgements.set(ack.operationId,ack);
  }
  if (typeof saved.showSource === 'boolean') sourceVisible = saved.showSource;
  $('show-source').checked = sourceVisible;
  if(typeof saved.showDiagnostics==='boolean')diagnosticsVisible=saved.showDiagnostics;
  $('show-diagnostics').checked=diagnosticsVisible;
  document.body.classList.toggle('diagnostics-visible',diagnosticsVisible);
  document.body.classList.toggle('source-visible',sourceVisible);

  function validDraft(draft) {
    return draft && typeof draft.documentUri === 'string' && typeof draft.blockId === 'string'
      && typeof draft.baseHash === 'string' && typeof draft.text === 'string'
      && Number.isSafeInteger(draft.revision) && draft.revision >= 0;
  }
  function post(type, payload = {}) {
    vscode.postMessage({type, ...payload});
  }
  function persist() {
    vscode.setState({pendingDrafts: Array.from(drafts.values()), insertionDrafts:Array.from(insertionDrafts.values()),formulaDrafts:Array.from(formulaDrafts.values()),tableDrafts:Array.from(tableDrafts.values()),inlinePending:Array.from(inlinePending.values()), pendingOperations:Array.from(acknowledgements,([operationId,ack])=>({operationId,...ack})), showSource:sourceVisible,showDiagnostics:diagnosticsVisible,researchUi:{layout:readingLayout,open:sidebarOpen,tab:sidebarTab,collapsed:Array.from(collapsedSections).slice(-500),noteDrafts:Array.from(noteDrafts).slice(-100),richEdit:richResearchDraft}});
  }
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  }
  function button(text, action, title, primary) {
    const node = element('button', primary ? 'primary' : '', text);
    node.type = 'button';
    if (title) node.title = title;
    node.addEventListener('click', action);
    return node;
  }
  function clearTimer(key) {
    const old = timers.get(key);
    if (old !== undefined) {
      clearTimeout(old);
      timers.delete(key);
    }
  }
  function publishEdit(key) {
    clearTimer(key);
    const draft = drafts.get(key);
    const entry = nodes.get(key);
    if (!draft || (entry && (integrityConflict(entry.block)||entry.composing||entry.inlineOpen||entry.inlineComposing))) return;
    if(entry?.lastPublishedRevision===draft.revision)return;
    if(entry)entry.lastPublishedRevision=draft.revision;
    post('edit', draft);
  }
  function queueEdit(key) {
    clearTimer(key);
    timers.set(key, setTimeout(() => publishEdit(key), 800));
  }
  function cleanAtomEdits(value){return Array.isArray(value)?value.filter(x=>x&&typeof x.id==='string'&&typeof x.text==='string').map(x=>({id:x.id,text:x.text})).sort((a,b)=>a.id.localeCompare(b.id)):[];}
  function activeAtomEdits(entry){const local=drafts.get(entry.key);return cleanAtomEdits(local?local.atomEdits:entry.block?.draftAtomEdits);}
  function sameAtomEdits(a,b){return JSON.stringify(cleanAtomEdits(a))===JSON.stringify(cleanAtomEdits(b));}
  function capture(entry, schedule = true, atomEdits=activeAtomEdits(entry)) {
    if (entry.composing || !entry.key || !entry.block || integrityConflict(entry.block)||translationFailed(entry)) return;
    const prior = drafts.get(entry.key);
    const text = entry.textarea.value;
    if(entry.rawMode&&JSON.stringify(tokenSequence(text))!==JSON.stringify(tokenSequence(prior?.text??entry.block.draft??entry.block.chinese??''))){
      entry.textarea.value=prior?.text??entry.block.draft??entry.block.chinese??'';showNotice('禁止删除、移动或复制保护标记；已恢复有效草稿。');return;
    }
    // Persist new content immediately; submitting it to the model is debounced.
    if (!prior || prior.text !== text || !sameAtomEdits(prior.atomEdits,atomEdits)) {
      if (!prior && text === (entry.block.draft ?? entry.block.chinese ?? '')&&sameAtomEdits(entry.block.draftAtomEdits,atomEdits)) return;
      const draft = {documentUri:entry.documentUri, blockId:entry.block.id,
        baseHash:prior?.baseHash ?? entry.block.baseHash, text,
        ...(typeof (prior?.baseDocumentHash??entry.editBaseDocumentHash??entry.block.draftBaseDocumentHash??snapshot?.documentHash)==='string'?{baseDocumentHash:prior?.baseDocumentHash??entry.editBaseDocumentHash??entry.block.draftBaseDocumentHash??snapshot?.documentHash}:{}),
        revision:++revisionClock,atomEdits:cleanAtomEdits(atomEdits)};
      drafts.set(entry.key, draft);
      persist();
      post('draft', draft);
    }
    if (drafts.has(entry.key) && schedule&&!entry.editing) queueEdit(entry.key);
    updateLocalStatus(entry);
  }
  function resizeTextarea(node) {
    node.style.height = 'auto';
    node.style.height = Math.max(32, node.scrollHeight + 2) + 'px';
  }
  function updateLocalStatus(entry) {
    const local = drafts.get(entry.key);
    const applying = entry.block.status === 'applying';
    if(local){entry.discardButton.hidden=false;entry.insertButton.disabled=true;entry.deleteButton.disabled=true;}
    if (local && (local.text !== entry.block.draft||!sameAtomEdits(local.atomEdits,entry.block.draftAtomEdits)) && !applying && !['conflict','failed','stale','readonly'].includes(entry.block.status)) {
      entry.state.textContent = '草稿已保留 · 等待同步';
      entry.state.dataset.level = 'alert';
      entry.root.dataset.status = 'draft';
      applyReadingMode(entry);
    }
  }
  function hasDraft(entry) {
    return !!(entry.block && (drafts.has(entry.key) || formulaDrafts.has(entry.key) || tableDrafts.has(entry.key) || entry.block.draft!==undefined || entry.block.proposal));
  }
  function failed(entry) { return ['failed','error'].includes(entry.block?.status); }
  function translationFailed(entry) { return failed(entry) && !hasDraft(entry); }
  function failureStatus(entry) {
    const kind=entry.block.draftKind || entry.block.proposal?.operationType;
    if(!hasDraft(entry)&&isVisual(entry.block))return '图表预览失败 · 原文保留';
    if(!hasDraft(entry)) return entry.block.translationReady===true?'重译失败 · 保留上一版译文':'翻译失败 · 未覆盖原文';
    if(kind==='insert')return '新增段落失败 · 草稿保留';
    if(kind==='delete')return '删除段落失败 · 原文保留';
    if(kind==='formula')return '公式修改失败 · 原公式保留';
    if(kind==='table')return '表格修改失败 · 原数据保留';
    return '英文修订失败 · 草稿保留';
  }
  function canEdit(entry) {
    const b=entry.block;
    return !!(!entry.foreign&&b?.editable && !integrityConflict(b)&&typeof b.draftExplicitRichSource!=='string' && !isVisual(b) && !translationFailed(entry) && (b.translationReady!==false || hasDraft(entry)) && !entry.insertionOpen && !entry.formulaOpen && !formulaDrafts.has(entry.key) && !['insert','delete','formula','table'].includes(b.draftKind) && b.status!=='applying' && (!['idle','translating'].includes(b.status) || drafts.has(entry.key) || b.draft!==undefined));
  }
  function setEditing(entry, on) {
    if (on) {
      if (!canEdit(entry)) return;
      entry.editing = true;
      entry.editBaseDocumentHash=drafts.get(entry.key)?.baseDocumentHash??entry.block.draftBaseDocumentHash??snapshot?.documentHash;
      entry.preview.hidden = true;
      entry.rawMode=false;
      entry.editButton.textContent = '结束编辑';
      showEditSurface(entry,true);
    } else {
      if (entry.composing||entry.inlineComposing) return;
      if(entry.inlineOpen){showNotice('请先暂存或取消当前原位修改。');return;}
      if(!entry.rawMode)captureRich(entry,false);
      capture(entry, false);
      entry.editing = false;
      entry.textarea.hidden = true;
      entry.segmentEditor.hidden=true;entry.rawToggle.hidden=true;
      entry.preview.hidden = false;
      entry.editButton.textContent = '编辑中文';
      renderPreview(entry, drafts.get(entry.key)?.text ?? entry.block.draft ?? entry.block.chinese ?? '');
      renderLocks(entry);
      publishEdit(entry.key);
    }
    applyReadingMode(entry);
  }

  // Rendering fallback for older snapshots: TeX comments are never display
  // content. Skip actual control sequences and literal verbatim bodies so an
  // escaped percentage or code sample is not confused with a comment.
  function stripTexComments(value){
    const text=String(value??'');let out='',i=0;
    const verbatim=new Set(['verbatim','verbatim*','Verbatim','BVerbatim','LVerbatim','SaveVerbatim','lstlisting','minted','alltt']);
    while(i<text.length){
      if(text[i]==='\\'){
        const env=text.slice(i).match(/^\\begin\s*\{([^{}]+)\}/);
        if(env){
          if(env[1]==='comment'){const end=text.indexOf('\\end{comment}',i+env[0].length);i=end<0?text.length:end+'\\end{comment}'.length;continue;}
          if(verbatim.has(env[1])){const closing='\\end{'+env[1]+'}',end=text.indexOf(closing,i+env[0].length),next=end<0?text.length:end+closing.length;out+=text.slice(i,next);i=next;continue;}
        }
        const inline=text.slice(i).match(/^\\(?:verb(?![A-Za-z@])\*?|lstinline(?![A-Za-z@])\*?(?:\[[^\]\r\n]*\])?)/);
        if(inline){
          const start=i+inline[0].length,delimiter=text[start];
          if(delimiter&&!/\s/.test(delimiter)){let end=text.indexOf(delimiter,start+1);if(end<0)end=text.length-1;out+=text.slice(i,end+1);i=end+1;continue;}
        }
        const cmd=text.slice(i).match(/^\\[A-Za-z]+/);
        const size=cmd?cmd[0].length:Math.min(2,text.length-i);out+=text.slice(i,i+size);i+=size;continue;
      }
      if(text[i]==='%'){
        while(i<text.length&&text[i]!=='\r'&&text[i]!=='\n')i++;
        // TeX eats the line ending following a comment. Do not insert a
        // visible newline into mathematical or formatted text.
        if(text[i]==='\r')i++;
        if(text[i]==='\n')i++;
        continue;
      }
      out+=text[i++];
    }
    return out;
  }
  function lockAtom(entry,id){return entry.block.atoms?.find(a=>a.id===id||a.id==='LOCK_'+id);}
  function commentLock(entry,piece){return piece.token&&lockAtom(entry,piece.atomId)?.kind==='comment';}

  function splitProtected(text) {
    const pieces=[];
    let cursor=0;
    for(const m of String(text).matchAll(/\[\[LOCK_([^\]]+)\]\]/g)){
      pieces.push({text:text.slice(cursor,m.index)});
      pieces.push({token:m[0],atomId:m[1]});
      cursor=m.index+m[0].length;
    }
    pieces.push({text:text.slice(cursor)});
    return pieces;
  }

  function inlineTarget(entry,id){return entry.foreign||integrityConflict(entry.block)?undefined:entry.block?.inlineTargets?.find(t=>t.id===id||t.id==='LOCK_'+id);}
  function stagedValue(entry,id){return activeAtomEdits(entry).find(e=>e.id===id)?.text;}
  function tokenSequence(text){return String(text).match(/\[\[LOCK_[^\]]+\]\]/g)||[];}
  function integrityConflict(block){return !!(block?.unverifiedDraft||block?.historicalAuthorConflict||block?.clientIntegrityConflict);}
  function locksMatch(text,atoms){
    if(typeof text!=='string'||!Array.isArray(atoms))return false;
    const expected=atoms.map(a=>'[[LOCK_'+String(a.id).replace(/^LOCK_/,'')+']]');
    const actual=tokenSequence(text);
    return expected.length===actual.length&&new Set(expected).size===expected.length&&expected.every((t,i)=>t===actual[i])&&!text.replace(/\[\[LOCK_[^\]]+\]\]/g,'').includes('[[LOCK_');
  }
  // A host-side proof of the historical map is still required; the UI cannot
  // detect same-ID/different-meaning aliases. But it can fail closed on visibly
  // incompatible token sequences, rather than painting current atoms under
  // old labels or letting an invalid pending edit reach the host.
  function verifyMirrorBlock(block,uri){
    if(!block||integrityConflict(block)||block.translationReady!==true||isVisual(block)||['math','readonly','environment','structure','recovery','comment'].includes(block.kind))return block;
    const local=drafts.get(keyOf(uri,block.id));
    const proseDraft=block.draftKind===undefined||block.draftKind==='revise';
    const badChinese=!locksMatch(block.chinese,block.atoms);
    const badDraft=proseDraft&&typeof block.draft==='string'&&!locksMatch(block.draft,block.atoms);
    const badLocal=!!local&&!locksMatch(local.text,block.atoms);
    if(!badChinese&&!badDraft&&!badLocal)return block;
    return {...block,clientIntegrityConflict:true,retainedAuthorText:badChinese?block.chinese:undefined,status:'conflict',editable:false,translationReady:false,reason:'保护标记与当前英文结构不一致。仅显示当前英文；历史内容保留供复制，无法安全编辑或回写。',proposal:undefined,canInsert:false,canDelete:false};
  }
  function richTokenPart(entry,piece){
    const atom=lockAtom(entry,piece.atomId),target=inlineTarget(entry,piece.atomId);
    const lock=element('span','rich-lock');
    lock.contentEditable='false';lock.dataset.lockToken=piece.token;
    entry.richLocks.set(piece.token,lock);
    const staged=target?stagedValue(entry,target.id):undefined;
    if(atom?.kind==='comment'||(atom?.kind==='structure'&&!target&&displayed(atom.displayText,atom.text,entry.block.displayMacros)===atom.text&&!/^\\(?:sep|newline|linebreak)\b|^\\\\/.test(atom.text))){
      lock.classList.add('rich-lock-invisible');lock.setAttribute('aria-hidden','true');
    }else{
      const rendered=renderInlineValue(entry,atom,target,staged);
      if(rendered)lock.append(rendered);
      if(!lock.childNodes.length){lock.classList.add('rich-lock-invisible');lock.setAttribute('aria-hidden','true');}
    }
    if(target){
      lock.classList.add('rich-atom-editable');lock.dataset.inlineTarget=target.id;
      lock.dataset.inlineKind=target.kind;lock.tabIndex=0;lock.setAttribute('role','button');
      lock.setAttribute('aria-label','编辑'+inlineKindLabel(target.kind)+' '+(staged??target.tex));
      lock.title=inlineKindLabel(target.kind)+' · '+(target.kind==='formula'?'双击':'单击')+'修改';
      if(staged!==undefined)lock.classList.add('staged-atom');
      const open=e=>{e.preventDefault();e.stopPropagation();openInlineEditor(entry,target.id,lock);};
      if(target.kind==='formula')lock.addEventListener('dblclick',open);
      else{lock.addEventListener('click',open);lock.addEventListener('dblclick',e=>e.stopPropagation());}
      lock.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();openInlineEditor(entry,target.id,lock);}});
    }else if(atom&&(/math|formula|equation/.test(atom.kind||'')||['command','symbol','number','group','term'].includes(atom.kind))&&!lock.classList.contains('rich-lock-invisible')){
      lock.classList.add('rich-atom-readonly');lock.tabIndex=0;lock.title='此内容需在英文源码精确编辑';
      const reveal=e=>{e.preventDefault();e.stopPropagation();post('revealAtom',{documentUri:entry.sourceUri||entry.documentUri,blockId:entry.block.id,atomId:atom.id});};
      lock.addEventListener('dblclick',reveal);lock.addEventListener('keydown',e=>{if(e.key==='Enter')reveal(e);});
    }
    return lock;
  }
  function normalizedInlineValue(target,value){let text=String(value??'');if(target?.kind==='number'&&/%\s*$/.test(text)){const i=text.lastIndexOf('%');let n=0;for(let j=i-1;j>=0&&text[j]==='\\';j--)n++;if(!(n%2))text=text.slice(0,i)+'\\'+text.slice(i);}return text;}
  function inlineKindLabel(kind){return ({formula:'公式',number:'数值',symbol:'符号',reference:'引用键',term:'术语'})[kind]||'保护内容';}
  function renderInlineValue(entry,atom,target,staged){
    if(!atom)return element('span','inline-tex','〔受保护内容〕');
    if(target?.kind==='formula'||/math|formula|equation/.test(atom.kind||'')){
      const span=element('span','rich-math locked-atom');
      const descriptor=entry.block.formulas?.find(f=>f.id===target?.id||f.id===atom.id);
      const raw=displayed(atom.displayText,atom.text,entry.block.displayMacros,true);
      const projected=staged!==undefined?projectDisplayTex(staged,entry.block.displayMacros,true):target?.displayTex??descriptor?.displayTex;
      renderMathSpan(span,raw,projected,descriptor?.display,entry.block.kind);
      return span;
    }
    if(staged!==undefined&&target){
      const span=element('span','inline-tex');
      if(target.kind==='reference'){
        const raw=String(atom.text||'');
        const updated=raw.replace(/\{[^{}]*\}$/,()=>'{'+staged+'}');
        const marker=referenceText(updated,entry.block.references);
        if(marker){span.append(marker);return span;}
      }
      appendTex(span,projectDisplayTex(staged,entry.block.displayMacros),0,entry.block.references);
      return span;
    }
    return readingAtom(atom,entry,true);
  }
  function richSignature(entry){return JSON.stringify([entry.textarea.value,activeAtomEdits(entry),entry.block.atoms,entry.block.inlineTargets]);}
  function bookmarkRich(entry){
    const editor=entry.segmentEditor,s=window.getSelection();
    if(!s?.rangeCount||!editor.contains(s.anchorNode)||!editor.contains(s.focusNode))return null;
    function count(n){if(n.nodeType===Node.TEXT_NODE)return n.data.length;if(n.nodeType!==Node.ELEMENT_NODE&&n.nodeType!==Node.DOCUMENT_FRAGMENT_NODE)return 0;if(n.dataset?.lockToken!==undefined||n.nodeName==='BR')return 1;return Array.from(n.childNodes,count).reduce((a,b)=>a+b,0);}
    function offset(node,i){try{const r=document.createRange();r.selectNodeContents(editor);r.setEnd(node,i);return count(r.cloneContents());}catch{return 0;}}
    return {anchor:offset(s.anchorNode,s.anchorOffset),focus:offset(s.focusNode,s.focusOffset)};
  }
  function restoreRichBookmark(entry,bookmark){
    if(!bookmark)return false;
    const editor=entry.segmentEditor;
    function locate(pos){
      let n=0;
      for(const [i,child] of Array.from(editor.childNodes).entries()){
        if(child.nodeType===Node.TEXT_NODE){const length=child.data.length;if(pos<=n+length)return [child,Math.max(0,pos-n)];n+=length;}
        else{if(pos<=n)return [editor,i];if(pos===n+1)return [editor,i+1];n++;}
      }
      return [editor,editor.childNodes.length];
    }
    const a=locate(bookmark.anchor),f=locate(bookmark.focus),sel=window.getSelection();
    try{sel.setBaseAndExtent(a[0],a[1],f[0],f[1]);return true;}catch{return false;}
  }
  function focusAfterInline(entry,id){
    const editor=entry.segmentEditor,node=editor.querySelector('[data-inline-target="'+CSS.escape(id)+'"]');editor.focus({preventScroll:true});
    if(node){const r=document.createRange();r.setStartAfter(node);r.collapse(true);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(r);}
  }
  function buildRich(entry,focus=false,force=false){
    const sig=richSignature(entry);
    if(!force&&entry.segmentSignature===sig){if(focus)entry.segmentEditor.focus();return;}
    const editor=entry.segmentEditor,bookmark=bookmarkRich(entry);entry.richLocks=new Map();entry.richExpectedTokens=tokenSequence(entry.textarea.value);
    editor.replaceChildren();
    for(const piece of splitProtected(entry.textarea.value)){
      if(piece.token)editor.append(richTokenPart(entry,piece));
      else if(piece.text)editor.append(document.createTextNode(piece.text));
    }
    entry.segmentSignature=sig;
    if(focus)editor.focus();if(!restoreRichBookmark(entry,bookmark)&&focus){const r=document.createRange();r.selectNodeContents(editor);r.collapse(false);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(r);}
  }
  function serializeRich(entry){
    const editor=entry.segmentEditor,seen=[];
    let valid=true;
    function walk(node){
      if(node.nodeType===Node.TEXT_NODE){if(/\[\[LOCK_/.test(node.data))valid=false;return node.data;}
      if(node.nodeType!==Node.ELEMENT_NODE)return '';
      const lock=node.dataset?.lockToken;
      if(lock!==undefined){
        if(entry.richLocks.get(lock)!==node){valid=false;return '';}
        seen.push(lock);return lock;
      }
      if(node!==editor&&!['DIV','SPAN','BR','P'].includes(node.tagName)){valid=false;return '';}
      if(node.tagName==='BR')return '\n';
      return Array.from(node.childNodes,walk).join('');
    }
    const text=walk(editor);
    return valid&&JSON.stringify(seen)===JSON.stringify(entry.richExpectedTokens)&&JSON.stringify(tokenSequence(text))===JSON.stringify(entry.richExpectedTokens)?text:null;
  }
  function captureRich(entry,schedule=true){
    if(entry.composing||entry.rawMode||!entry.editing)return false;
    const text=serializeRich(entry);
    if(text===null){buildRich(entry,true,true);showNotice('禁止删除、移动或复制保护内容；已恢复上一次有效草稿。');return false;}
    entry.textarea.value=text;
    entry.segmentSignature=richSignature(entry);
    capture(entry,schedule);
    return true;
  }
  function rangeTouchesLocks(entry,range){
    if(!range||range.collapsed)return false;
    for(const node of entry.richLocks.values()){
      if(!node.isConnected)continue;
      try{
        const bounds=document.createRange();bounds.selectNode(node);
        const part=range.cloneRange();
        if(part.compareBoundaryPoints(Range.START_TO_START,bounds)<0)part.setStart(bounds.startContainer,bounds.startOffset);
        if(part.compareBoundaryPoints(Range.END_TO_END,bounds)>0)part.setEnd(bounds.endContainer,bounds.endOffset);
        if(!part.collapsed)return true;
      }catch{}
    }
    return false;
  }
  function richSelection(entry){
    const s=window.getSelection();
    if(!s?.rangeCount)return null;
    const r=s.getRangeAt(0);return entry.segmentEditor.contains(r.commonAncestorContainer)?r:null;
  }
  function insertRichText(entry,value){
    const r=richSelection(entry);
    if(!r||rangeTouchesLocks(entry,r)){showNotice('选区含保护内容，请在其前后编辑文字，禁止覆盖。');return false;}
    const text=String(value).replace(/\r\n|\r|\n/g,' ');
    if(/\[\[LOCK_/.test(text)){showNotice('禁止粘贴内部保护标记。');return false;}
    // Native text insertion retains browser undo and creates no pasted markup.
    if(document.execCommand('insertText',false,text))return true;
    r.deleteContents();const n=document.createTextNode(text);r.insertNode(n);r.setStartAfter(n);r.collapse(true);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(r);captureRich(entry);return true;
  }
  function initRichEditor(entry){
    const editor=entry.segmentEditor;
    editor.setAttribute('role','textbox');editor.setAttribute('aria-multiline','true');editor.setAttribute('aria-label','中文段落连续编辑');
    editor.spellcheck=false;
    editor.addEventListener('compositionstart',()=>{entry.composing=true;clearTimer(entry.key);});
    editor.addEventListener('compositionend',()=>{entry.composing=false;captureRich(entry);if(deferredSnapshot&&!anyComposing()){const q=deferredSnapshot;deferredSnapshot=null;renderSnapshot(q);}});
    editor.addEventListener('beforeinput',e=>{
      if(!canEdit(entry)||entry.rawMode){e.preventDefault();return;}
      if(e.inputType.startsWith('format')||['insertFromDrop','deleteByDrag','insertFromPasteAsQuotation'].includes(e.inputType)){e.preventDefault();return;}
      const ranges=Array.from(e.getTargetRanges?.()||[]);
      const touched=ranges.some(sr=>{try{const r=document.createRange();r.setStart(sr.startContainer,sr.startOffset);r.setEnd(sr.endContainer,sr.endOffset);return rangeTouchesLocks(entry,r);}catch{return true;}});
      if(touched||rangeTouchesLocks(entry,richSelection(entry))){e.preventDefault();showNotice('禁止覆盖保护内容；请在其前后编辑，或单独修改可编辑值。');return;}
      if(['insertParagraph','insertLineBreak'].includes(e.inputType)){e.preventDefault();if(!e.isComposing)insertRichText(entry,' ');}
    });
    editor.addEventListener('input',()=>{if(!entry.composing)captureRich(entry);});
    editor.addEventListener('paste',e=>{e.preventDefault();if(!entry.composing&&canEdit(entry))insertRichText(entry,e.clipboardData?.getData('text/plain')||'');});
    editor.addEventListener('drop',e=>e.preventDefault());
    editor.addEventListener('dragstart',e=>e.preventDefault());
    editor.addEventListener('keydown',e=>{
      if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&!entry.composing&&!e.isComposing){e.preventDefault();captureRich(entry,false);publishEdit(entry.key);}
    });
  }
  function showEditSurface(entry,focus) {
    const pieces=splitProtected(entry.textarea.value);
    const hasLocks=pieces.some(p=>p.token),hasCommentLocks=pieces.some(piece=>commentLock(entry,piece));
    if(hasCommentLocks)entry.rawMode=false;
    // All paragraph prose now uses one continuous rich editing surface, even if
    // no locks exist. Raw marker view is an explicit advanced compatibility mode.
    entry.rawToggle.hidden=!hasLocks||hasCommentLocks;
    entry.rawToggle.textContent=entry.rawMode?'连续编辑':'查看锁定标记';
    entry.textarea.hidden=!entry.rawMode;
    entry.segmentEditor.hidden=entry.rawMode;
    entry.segmentEditor.contentEditable=canEdit(entry)?'true':'false';
    renderLocks(entry);
    if(entry.rawMode){resizeTextarea(entry.textarea);if(focus)entry.textarea.focus();return;}
    buildRich(entry,focus);
  }
  function createInlineEditor(entry){
    const panel=element('div','inline-atom-editor');panel.hidden=true;
    const title=element('label','inline-atom-title','原位修改');
    const input=element('textarea','inline-atom-input');input.rows=1;input.spellcheck=false;input.setAttribute('aria-label','原位保护内容编辑');
    const preview=element('div','inline-atom-preview');
    const controls=element('div','inline-atom-actions');
    const stage=button('暂存修改',()=>stageInlineEditor(entry),'暂存到当前段落草稿',true);
    const cancel=button('取消',()=>closeInlineEditor(entry,true),'取消本次未暂存修改');
    controls.append(stage,cancel);panel.append(title,input,preview,controls);entry.root.append(panel);
    Object.assign(entry,{inlinePanel:panel,inlineTitle:title,inlineInput:input,inlinePreview:preview,inlineStage:stage,inlineCancel:cancel,inlineOpen:false,inlineComposing:false,inlineId:null});
    const changed=()=>{if(entry.inlineComposing||!entry.inlineOpen)return;inlinePending.set(entry.key,{documentUri:entry.documentUri,blockId:entry.block.id,id:entry.inlineId,text:input.value,baseHash:entry.inlineBaseHash,baseDocumentHash:entry.inlineBaseDocumentHash});persist();renderInlineEditor(entry);};
    input.addEventListener('compositionstart',()=>{entry.inlineComposing=true;clearTimer(entry.key);});
    input.addEventListener('compositionend',()=>{entry.inlineComposing=false;changed();if(deferredSnapshot&&!anyComposing()){const q=deferredSnapshot;deferredSnapshot=null;renderSnapshot(q);}});
    input.addEventListener('input',changed);
    input.addEventListener('keydown',e=>{if(e.key==='Escape'&&!entry.inlineComposing){e.preventDefault();closeInlineEditor(entry,true);}else if(e.key==='Enter'&&!e.shiftKey&&!entry.inlineComposing&&!e.isComposing){e.preventDefault();stageInlineEditor(entry);}});
  }
  function openInlineEditor(entry,id,anchor){
    const target=inlineTarget(entry,id);
    if(!target||!canEdit(entry))return;
    if(entry.inlineOpen&&entry.inlineId!==id){showNotice('请先暂存或取消当前原位修改。');return;}
    if(!entry.editing)setEditing(entry,true);
    if(!entry.editing||entry.rawMode)return;
    if(!captureRich(entry,false))return;
    entry.inlineOpen=true;entry.inlineId=target.id;
    const pending=inlinePending.get(entry.key);
    entry.inlineInput.value=pending?.id===target.id?pending.text:stagedValue(entry,target.id)??target.tex;
    entry.inlineBaseHash=pending?.id===target.id?pending.baseHash:entry.block.currentHash??entry.block.baseHash;
    entry.inlineBaseDocumentHash=pending?.id===target.id?pending.baseDocumentHash:(drafts.get(entry.key)?.baseDocumentHash??entry.editBaseDocumentHash??entry.block.draftBaseDocumentHash??snapshot?.documentHash);
    entry.inlinePanel.hidden=false;
    const actual=entry.segmentEditor.querySelector('[data-inline-target="'+CSS.escape(target.id)+'"]')||anchor;
    const rootRect=entry.root.getBoundingClientRect(),rect=actual?.getBoundingClientRect();
    entry.inlinePanel.style.left=Math.max(0,Math.min(rect?rect.left-rootRect.left:0,entry.root.clientWidth-Math.min(340,entry.root.clientWidth)))+'px';
    entry.inlinePanel.style.top=Math.max(0,rect?rect.bottom-rootRect.top+6:entry.segmentEditor.offsetTop+entry.segmentEditor.offsetHeight+4)+'px';
    clearTimer(entry.key);renderInlineEditor(entry);entry.inlineInput.focus();entry.inlineInput.select();
  }
  function renderInlineEditor(entry){
    if(!entry.inlineOpen)return;
    const t=inlineTarget(entry,entry.inlineId),value=normalizedInlineValue(t,entry.inlineInput.value);
    const stale=!t||entry.inlineBaseHash!==(entry.block.currentHash??entry.block.baseHash)||(typeof entry.inlineBaseDocumentHash==='string'&&typeof snapshot?.documentHash==='string'&&entry.inlineBaseDocumentHash!==snapshot.documentHash)||!canEdit(entry);
    entry.inlineTitle.textContent=stale?'源位置变化；保留原位草稿':inlineKindLabel(t.kind)+' · 修改后暂存到本段';
    entry.inlineInput.readOnly=stale;
    entry.inlineStage.disabled=stale||!value.trim()||value.length>12000;
    const sig=JSON.stringify([value,t?.displayTex,t?.kind,entry.block.displayMacros]);
    if(entry.inlinePreviewSig!==sig){
      entry.inlinePreviewSig=sig;entry.inlinePreview.replaceChildren();
      if(t?.kind==='formula'){const span=element('span','math locked-atom');entry.inlinePreview.append(span);const p=value===t.tex&&typeof t.displayTex==='string'?t.displayTex:projectDisplayTex(value,entry.block.displayMacros,true);renderMathSpan(span,p,p);}
      else appendTex(entry.inlinePreview,value===t?.tex&&typeof t.displayTex==='string'?t.displayTex:projectDisplayTex(value,entry.block.displayMacros),0,entry.block.references);
    }
    resizeTextarea(entry.inlineInput);
  }
  function closeInlineEditor(entry,discardPending){
    if(entry.inlineComposing)return;
    if(discardPending)inlinePending.delete(entry.key);
    entry.inlineOpen=false;entry.inlineId=null;entry.inlinePanel.hidden=true;entry.inlinePreviewSig=null;persist();
    if(drafts.has(entry.key)&&!entry.editing)queueEdit(entry.key);
    if(entry.editing&&!entry.rawMode)entry.segmentEditor.focus({preventScroll:true});
  }
  function stageInlineEditor(entry){
    if(entry.inlineComposing||!entry.inlineOpen||entry.inlineStage.disabled)return;
    const t=inlineTarget(entry,entry.inlineId),value=normalizedInlineValue(t,entry.inlineInput.value);
    if(!t||entry.inlineBaseHash!==(entry.block.currentHash??entry.block.baseHash)||(typeof entry.inlineBaseDocumentHash==='string'&&typeof snapshot?.documentHash==='string'&&entry.inlineBaseDocumentHash!==snapshot.documentHash)||!captureRich(entry,false))return;
    const map=new Map(activeAtomEdits(entry).map(a=>[a.id,a.text]));
    if(value===normalizedInlineValue(t,t.tex))map.delete(t.id);else map.set(t.id,value);
    const edits=Array.from(map,([id,text])=>({id,text})).sort((a,b)=>a.id.localeCompare(b.id));
    inlinePending.delete(entry.key);entry.inlineOpen=false;entry.inlineId=null;entry.inlinePanel.hidden=true;
    capture(entry,false,edits);buildRich(entry,false,true);focusAfterInline(entry,t.id);applyReadingMode(entry);
  }

  function createEntry(uri, id) {
    const root = element('section', 'mirror-block');
    root.dataset.blockId = id;
    root.tabIndex=0; // focus activates contextual controls before their tab stops
    const meta = element('div', 'block-meta');
    const state = element('span','block-state','');
    const tools = element('div','block-tools');
    meta.append(state, tools);
    const preview = element('p','zh-text','');
    const presentationLabel=element('h2','presentation-label');presentationLabel.hidden=true;
    const visual=element('div','visual-content');visual.hidden=true;
    const textarea = element('textarea','zh-edit raw-editor');
    const segmentEditor=element('div','segment-editor rich-editor');
    segmentEditor.hidden=true;
    textarea.rows = 1;
    textarea.hidden = true;
    textarea.spellcheck = false;
    textarea.setAttribute('aria-label','中文段落编辑');
    const reason = element('p','block-reason','');
    reason.hidden = true;
    const locks = element('div','locked-elements');
    locks.hidden = true;
    const source = element('pre','source-text','');
    source.hidden = !sourceVisible;
    const insertion = element('div','insertion-panel');
    insertion.hidden = true;
    const insertionArea=element('textarea','zh-edit');
    insertionArea.setAttribute('aria-label','新增段落中文草稿');
    insertionArea.rows=2; insertionArea.spellcheck=false;
    const insertionTitle=element('h3','','新增段落草稿');
    const insertionNote=element('p','proposal-summary','输入拟新增的中文，生成独立英文段落建议。不会修改当前英文段落，仍需确认写回。');
    const insertionControls=element('div','proposal-controls');
    const formulaPanel=element('div','formula-panel');
    formulaPanel.hidden=true;
    const formulaTitle=element('h3','','公式编辑');
    const formulaHint=element('p','proposal-summary','仅修改公式内部的 LaTeX，外层定界符保持不变。不会调用模型。');
    const formulaArea=element('textarea','formula-editor');
    formulaArea.rows=2;formulaArea.spellcheck=false;formulaArea.setAttribute('aria-label','公式 LaTeX 内核');
    const formulaPreview=element('div','formula-live-preview');
    const formulaControls=element('div','proposal-controls');
    const formulaSubmit=button('生成公式修改建议',()=>submitFormula(entry),'安全校验后生成确认 Diff',true);
    const formulaCancel=button('取消公式编辑',()=>cancelFormula(entry),'放弃当前未提交公式草稿');
    formulaControls.append(formulaSubmit,formulaCancel);
    formulaPanel.append(formulaTitle,formulaHint,formulaArea,formulaPreview,formulaControls);
    const proposal = element('div','proposal');
    proposal.hidden = true;
    const retainedRich=element('details','retained-rich');retainedRich.hidden=true;
    const retainedSummary=element('summary','','保留的英文结构草稿');const retainedText=element('pre','retained-rich-text');
    const retainedCopy=button('复制保留草稿',()=>copyText(retainedText.textContent||''));
    retainedRich.append(retainedSummary,retainedText,retainedCopy);
    const entry = {root, meta, state, tools, preview, textarea, segmentEditor, reason, locks, source, proposal,
      documentUri:uri, key:keyOf(uri,id), block:null, editing:false, composing:false, lastPreview:null,
      renderedLocks:null, renderedProposal:null,formulaPanel,formulaTitle,formulaHint,formulaArea,formulaPreview,formulaSubmit,formulaCancel,formulaOpen:false,formulaComposing:false,formulaTarget:null,insertion,insertionArea,insertionTitle,insertionNote,insertionControls,insertionOpen:false,insertionComposing:false};
    const editButton = button('编辑中文', () => setEditing(entry,!entry.editing), '编辑中文正文');
    const rawToggle=button('查看锁定标记',()=>{if(entry.inlineOpen||entry.composing)return;if(!entry.rawMode&&!captureRich(entry,false))return;entry.rawMode=!entry.rawMode;showEditSurface(entry,true);},'在只读锁定片段编辑和完整占位标记编辑之间切换');
    rawToggle.hidden=true;Object.assign(entry,{rawToggle,rawMode:false,segmentSignature:null});
    const exactButton=button('精确定位',()=>revealEnglish(entry),'定位已选中的英文；否则定位当前段');exactButton.hidden=true;entry.exactButton=exactButton;
    const revealButton = button('定位英文', () => post('reveal',{documentUri:entry.sourceUri||uri,blockId:entry.block.id}), '在 VS Code 中定位源段落');
    const retranslateButton = button('重译', () => {if(entry.block?.historicalAuthorConflict){if(canRetranslateHistorical(entry))post('retranslateHistorical',{documentUri:uri,blockId:entry.block.id,baseHash:entry.block.currentHash??entry.block.baseHash});}else if(!integrityConflict(entry.block))requestRetranslation(uri,translationTargets([entry]));}, '仅重新翻译本段（有草稿时不可用）');
    const retryButton = button('重试', () => {if(integrityConflict(entry.block))return;clearTimer(entry.key);post('retry',{documentUri:uri,blockId:entry.block.id});}, '重新生成或重试');
    const failureSettings=button('接口设置',()=>post('settings',{documentUri:uri}),'检查翻译 API 配置');
    failureSettings.hidden=true;
    const discardButton = button('放弃草稿', () => requestDiscard(entry), '放弃本段中文草稿');
    const insertButton=button('新增段落',()=>openInsertion(entry),'在当前段落之后新增一段英文；独立确认');
    const deleteButton=button('删除段落',()=>requestDelete(entry),'生成删除当前英文段落的明确提案；不立即删除');
    const submitInsert=button('生成英文新增段落建议',()=>submitInsertion(entry),'生成建议，不直接写入英文',true);
    const cancelInsert=button('关闭新增草稿',()=>closeInsertion(entry),'仅关闭编辑框，保留未提交草稿');
    const clearInsert=button('放弃新增草稿',()=>discardInsertion(entry),'放弃该新增段落草稿');
    insertionControls.append(submitInsert,cancelInsert,clearInsert);
    insertion.append(insertionTitle,insertionNote,insertionArea,insertionControls);
    Object.assign(entry,{insertButton,deleteButton,submitInsert,cancelInsert,clearInsert});
    retryButton.hidden = true;
    discardButton.hidden = true;
    const openSource=button('打开此文件编辑',()=>post('selectFile',{uri:entry.sourceUri}),'连续阅读中的非当前文件仅预览');openSource.classList.add('open-source-file');openSource.hidden=true;entry.openSourceButton=openSource;
    tools.append(openSource,editButton,rawToggle,revealButton,exactButton,retranslateButton,insertButton,deleteButton,retryButton,failureSettings,discardButton);
    Object.assign(entry,{editButton,revealButton,retranslateButton,retryButton,failureSettings,discardButton});
    const foreignLabel=button('',()=>{},'打开此文件编辑');foreignLabel.classList.add('foreign-source-label');foreignLabel.hidden=true;entry.foreignLabel=foreignLabel;foreignLabel.addEventListener('click',()=>post('selectFile',{uri:entry.sourceUri}));
    const row=element('div','bilingual-row'),chineseColumn=element('div','chinese-column'),englishPane=element('div','english-reading');
    englishPane.hidden=true;englishPane.tabIndex=0;englishPane.setAttribute('aria-label','英文对照；双击选中文字定位源码');
    chineseColumn.append(preview,textarea,segmentEditor);row.append(chineseColumn,englishPane);
    root.append(meta,foreignLabel,presentationLabel,row,visual,reason,locks,source,insertion,formulaPanel,retainedRich,proposal);
    Object.assign(entry,{bilingualRow:row,englishPane,chineseColumn,englishSignature:null});
    entry.presentationLabel=presentationLabel;Object.assign(entry,{retainedRich,retainedSummary,retainedText});
    entry.visual=visual;createTableEditor(entry);initRichEditor(entry);createInlineEditor(entry);
    root.addEventListener('pointerdown',()=>setResearchSelection(entry.block?.id));
    englishPane.addEventListener('dblclick',()=>revealEnglish(entry));
    englishPane.addEventListener('keydown',e=>{if((e.altKey&&e.key==='Enter')||e.key==='F2'){e.preventDefault();revealEnglish(entry);}});
    preview.addEventListener('dblclick',e => {if(!e.target.closest?.('.editable-formula'))setEditing(entry,true);});
    preview.tabIndex = 0;
    preview.addEventListener('keydown', e => { if (e.key==='Enter' && entry.block?.editable && !e.target.closest?.('.editable-formula')) { e.preventDefault(); setEditing(entry,true); } });
    textarea.addEventListener('compositionstart', () => {
      entry.composing = true;
      clearTimer(entry.key);
    });
    textarea.addEventListener('compositionend', () => {
      entry.composing = false;
      capture(entry);
      resizeTextarea(textarea);
      if (deferredSnapshot && !anyComposing()) {
        const queued = deferredSnapshot;
        deferredSnapshot = null;
        renderSnapshot(queued);
      }
    });
    textarea.addEventListener('input', () => {
      entry.segmentSignature=null;
      resizeTextarea(textarea);
      if (!entry.composing) capture(entry);
    });
    textarea.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !entry.composing && !e.isComposing) {
        e.preventDefault(); capture(entry,false); publishEdit(entry.key);
      }
    });
    insertionArea.addEventListener('compositionstart',()=>{entry.insertionComposing=true;});
    insertionArea.addEventListener('compositionend',()=>{entry.insertionComposing=false;saveInsertion(entry); if(deferredSnapshot&&!anyComposing()){const q=deferredSnapshot;deferredSnapshot=null;renderSnapshot(q);}});
    insertionArea.addEventListener('input',()=>{resizeTextarea(insertionArea);if(!entry.insertionComposing)saveInsertion(entry);});
    formulaArea.addEventListener('compositionstart',()=>{entry.formulaComposing=true;});
    formulaArea.addEventListener('compositionend',()=>{entry.formulaComposing=false;saveFormulaDraft(entry);renderFormulaEditor(entry);renderProposal(entry);applyReadingMode(entry);if(deferredSnapshot&&!anyComposing()){const q=deferredSnapshot;deferredSnapshot=null;renderSnapshot(q);}});
    formulaArea.addEventListener('input',()=>{if(!entry.formulaComposing){saveFormulaDraft(entry);renderFormulaEditor(entry);renderProposal(entry);applyReadingMode(entry);}});
    return entry;
  }
  // Structural changes are separate author intents, never inferred from edits
  // to the existing paragraph.
  function structuralBusy(entry) {
    const b=entry.block;
    return !b || integrityConflict(b)||entry.foreign || isVisual(b) || !!b.proposal || b.draft!==undefined || drafts.has(entry.key) || entry.editing || b.translationReady===false || entry.formulaOpen || formulaDrafts.has(entry.key)
      || ['applying','revising','translating','idle','conflict','failed','error'].includes(b.status);
  }
  function openInsertion(entry) {
    if (!entry.block.canInsert || structuralBusy(entry)) return;
    entry.insertionClosed=false;entry.insertionOpen=true;
    const existing=insertionDrafts.get(entry.key);
    entry.insertionArea.value=existing?.text || '';
    updateInsertion(entry);
    applyReadingMode(entry);
    entry.insertionArea.focus();
    resizeTextarea(entry.insertionArea);
  }
  function saveInsertion(entry) {
    if(entry.insertionComposing || !entry.insertionOpen || entry.block.draftKind==='insert') return;
    const previous=insertionDrafts.get(entry.key),text=entry.insertionArea.value;
    if(previous?.text===text) return;
    if(!previous&&!text) return;
    insertionDrafts.set(entry.key,{documentUri:entry.documentUri,blockId:entry.block.id,baseHash:previous?.baseHash??entry.block.baseHash,text,revision:++revisionClock});
    persist(); updateInsertion(entry);applyReadingMode(entry);
  }
  function submitInsertion(entry) {
    if(entry.insertionComposing || structuralBusy(entry) || !entry.block.canInsert) return;
    saveInsertion(entry);
    const d=insertionDrafts.get(entry.key);
    if(!d||!d.text.trim()||d.baseHash!==(entry.block.currentHash??entry.block.baseHash)) return;
    d.submitted=true;persist();entry.submitInsert.disabled=true;
    post('insertParagraph',d);
  }
  function closeInsertion(entry) {
    if(entry.insertionComposing) return;
    saveInsertion(entry);entry.insertionOpen=false;entry.insertionClosed=true;updateInsertion(entry);applyReadingMode(entry);
  }
  function discardInsertion(entry) {
    if(entry.insertionComposing) return;
    if(entry.block.draftKind==='insert'){requestDiscard(entry);return;}
    insertionDrafts.delete(entry.key);entry.insertionOpen=false;persist();updateInsertion(entry);applyReadingMode(entry);
  }
  function requestDelete(entry) {
    if(!entry.block.canDelete || structuralBusy(entry) || entry.insertionOpen || insertionDrafts.has(entry.key)) return;
    entry.deleteButton.disabled=true;
    post('deleteParagraph',{documentUri:entry.documentUri,blockId:entry.block.id,baseHash:entry.block.baseHash,revision:++revisionClock});
  }
  function updateInsertion(entry) {
    const b=entry.block;
    if(integrityConflict(b)){entry.insertion.hidden=true;entry.insertionOpen=false;return;}
    const active=b.draftKind==='insert';
    const local=insertionDrafts.get(entry.key);
    if(!entry.insertionInitialised){entry.insertionInitialised=true;if(local?.submitted&&!active&&!Array.from(acknowledgements.values()).some(a=>a.key===entry.key&&a.kind==='insert')){local.submitted=false;persist();}}
    if(active && typeof b.draft==='string' && (!local || local.text!==b.draft || local.revision!==b.revision)){
      insertionDrafts.set(entry.key,{documentUri:entry.documentUri,blockId:b.id,baseHash:b.baseHash,text:b.draft,revision:b.revision||++revisionClock,submitted:true});persist();
    }
    const d=insertionDrafts.get(entry.key);
    // Keep a locally typed, unsent insertion draft visible on reload.
    if(d && !d.submitted && !entry.insertionOpen && !entry.editing && !entry.insertionClosed) entry.insertionOpen=true;
    const visible=active||entry.insertionOpen;
    entry.insertion.hidden=!visible;
    if(!visible) return;
    entry.editButton.disabled=true;entry.deleteButton.disabled=true;
    if(!entry.insertionComposing && entry.insertionArea.value!==(d?.text||'')) entry.insertionArea.value=d?.text||'';
    const stale=d && d.baseHash!==(b.currentHash??b.baseHash);
    entry.insertionArea.readOnly=active||!!stale;
    entry.submitInsert.hidden=active;
    entry.submitInsert.disabled=!!stale||!d?.text.trim()||!!d.submitted||structuralBusy(entry);
    entry.cancelInsert.hidden=active;
    entry.insertionNote.textContent=stale?'英文锚点已经变化，保留新增中文草稿供复制或放弃，不会自动写回。':'输入拟新增的中文，生成独立英文段落建议。不会修改当前英文段落，仍需确认写回。';
    resizeTextarea(entry.insertionArea);
  }

  function requestDiscard(entry) {
    if (entry.composing||entry.inlineComposing) return;
    if(entry.inlineOpen)closeInlineEditor(entry,true);
    clearTimer(entry.key);
    const draft = entry.block.draftKind==='table'?tableDrafts.get(entry.key):entry.block.draftKind==='formula'?formulaDrafts.get(entry.key):drafts.get(entry.key);
    entry.discardRequest = draft?.revision ?? entry.block.revision ?? -1;
    entry.discardKind=entry.block.draftKind || 'revise';
    post('discard',{documentUri:entry.documentUri,blockId:entry.block.id});
  }

  // MathJax may finish async startup after the first document snapshot. Wait
  // for its conversion API (including cached local fonts); no DOM signature is
  // marked as rendered until a connected span actually contains an SVG.
  function mathReady(){
    if(!mathReadyPromise)mathReadyPromise=(async()=>{
      const deadline=Date.now()+15000;
      while(Date.now()<deadline){
        const mj=window.MathJax;
        if(mj?.startup?.promise){
          await mj.startup.promise;
          if(typeof mj.tex2svgPromise==='function')return mj;
        }
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      throw new Error('MathJax startup timeout');
    })().catch(error=>{mathReadyPromise=undefined;throw error;});
    return mathReadyPromise;
  }

  // The host is the sole authority for accessibility annotation projection.
  // This defensive check never removes a wrapper or interprets its metadata.
  // A surviving actual control sequence means the preview needs a clean fallback.
  function accessibilityProjection(value){
    const text=stripTexComments(value);
    if(!/\\(?:BeginAccSupp|EndAccSupp)\b/.test(text))return {text,valid:true};
    for(let i=0;i<text.length;){
      if(text[i]!=='\\'){i++;continue;}
      const cmd=text.slice(i).match(/^\\([A-Za-z@]+|.)/);
      if(!cmd){i++;continue;}
      const name=cmd[1];i+=cmd[0].length;
      if(name==='verb'||name==='lstinline'){
        if(text[i]==='*')i++;
        const delimiter=text[i];if(delimiter&&!/\s/.test(delimiter)){const limit=text.slice(i).search(/[\r\n]/);const end=text.indexOf(delimiter,i+1);i=end>=0&&(limit<0||end<i+limit)?end+1:limit<0?text.length:i+limit;}continue;
      }
      if(name==='begin'){
        const env=text.slice(i).match(/^\s*\{(verbatim\*?|Verbatim|BVerbatim|LVerbatim|lstlisting|minted)\}/);
        if(env){const closing='\\end{'+env[1]+'}',end=text.indexOf(closing,i+env[0].length);i=end<0?text.length:end+closing.length;continue;}
      }
      if(name==='BeginAccSupp'||name==='EndAccSupp')return {text,valid:false};
    }
    return {text,valid:true};
  }
  function mathSvgHasError(container){
    if(!container?.querySelector?.('svg')||container.querySelector('[data-mjx-error],[data-mml-node="merror"]'))return true;
    // MathJax noUndefined produces a red mtext node for a control word, with
    // a valid-looking SVG and without merror. A legitimate red math style is
    // represented differently (mstyle / ordinary text), so don't reject color alone.
    return Array.from(container.querySelectorAll('[data-mml-node="mtext"]')).some(node=>{
      const latex=(node.getAttribute('data-latex')||'').trim();
      const red=['fill','stroke'].some(a=>/^(?:red|#ff0000|#f00)$/i.test(node.getAttribute(a)||''))||/(?:color:red|fill:red)(?:;|$)/i.test(node.getAttribute('data-semantic-attributes')||'');
      return red&&/^\\[A-Za-z@]+$/.test(latex);
    });
  }
  function mathFallback(span){
    span.replaceChildren(element('span','math-fallback-label','公式预览不可用 · 查看英文源码'));
    span.dataset.mathRendered='fallback';span.dataset.copyText='〔公式预览不可用〕';
    span.title='公式预览不可用；开启「英文源码」查看完整原始 LaTeX';
    span.setAttribute('aria-label','数学公式预览不可用；可查看英文源码');
  }

  function normalizeFormula(raw, explicitTex, explicitDisplay, blockKind){
    const projectedSource=accessibilityProjection(raw);
    const projectedInner=typeof explicitTex==='string'?accessibilityProjection(explicitTex):projectedSource;
    const source=projectedSource.text.trim();
    let inner=typeof explicitTex==='string'?projectedInner.text:source;
    let display=!!explicitDisplay||blockKind==='math';
    const stripped=inner.match(/^\$\$([\s\S]*)\$\$$/)||inner.match(/^\\\[([\s\S]*)\\\]$/);
    if(stripped){inner=stripped[1];display=true;}
    else {
      const inline=inner.match(/^\$([\s\S]*)\$$/)||inner.match(/^\\\(([\s\S]*)\\\)$/);
      if(inline)inner=inline[1];
    }
    const env=source.match(/^\\begin\{(equation\*?|align\*?|alignat\*?|gather\*?|flalign\*?|multline\*?|eqnarray\*?|displaymath|math)\}([\s\S]*)\\end\{\1\}$/);
    if(env){
      display=env[1]!=='math';
      if(typeof explicitTex!=='string'||inner===source)inner=env[2];
      if(/^(align|flalign|eqnarray)/.test(env[1])&&!/^\s*\\begin\{aligned\}/.test(inner)){
        if(env[1].startsWith('alignat'))inner=inner.replace(/^\s*\{\d+\}/,'');
        if(env[1].startsWith('eqnarray'))inner=inner.replace(/&\s*(=|<|>|\\(?:leq?|geq?|neq|equiv|approx|sim|propto|ll|gg))\s*&/g,'&$1 ');
        inner='\\begin{aligned}'+inner+'\\end{aligned}';
      }else if(/^(gather|multline)/.test(env[1])&&!/^\s*\\begin\{gathered\}/.test(inner)){
        inner='\\begin{gathered}'+inner+'\\end{gathered}';
      }
    }
    // The visible equation is the complete source atom. Omit only nonprinting
    // labels and TeX comments; do not remove visible tokens outside editable subrange.
    inner=inner.replace(/\\label\s*\{[^{}]*\}/g,'').replace(/\\(?:nonumber|notag)\b/g,'');
    return {tex:inner,display,invalidMetadata:!projectedInner.valid};
  }

  // Display-only static math alias validation. Never recursively evaluate aliases.
  const fixedDisplayAliases=Object.freeze({soft:'Soft',edf:'EDF',fixed:'Fixed',zero:'Zero',debt:'Debt',guard:'Guard',ms:'\\,\\mathrm{ms}',ind:'\\mathbf{1}',PredP:'\\widehat{P}',PredD:'\\widehat{D}',NotEqual:'\\ne',QueueGrowth:'\\Delta Q',BestPlan:'\\pi^\\star'});
  const staticMathCommands=new Set('alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa varkappa lambda mu nu xi omicron pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega infty partial nabla ell hbar imath jmath aleph cdot times pm mp ast star circ bullet otimes oplus le leq ge geq ne neq equiv approx sim in notin subset subseteq superset supseteq forall exists emptyset varnothing leftarrow rightarrow to gets top bot perp ldots cdots dots prime mathbf mathbb mathcal mathrm mathit mathsf mathtt mathfrak mathnormal boldsymbol hat widehat bar overline underline tilde widetilde vec dot ddot check breve acute grave mathring mathord mathrel mathbin'.split(' '));
  function staticDisplayReplacement(name,replacement,mathMode){
    if(typeof replacement!=='string'||!replacement||replacement.length>260)return undefined;
    if(Object.hasOwn(fixedDisplayAliases,name)){
      if(replacement!==fixedDisplayAliases[name])return undefined;
      return mathMode&&/^[A-Za-z]+$/.test(replacement)?'\\mathrm{'+replacement+'}':replacement;
    }
    if(/^[A-Za-z0-9][A-Za-z0-9 .,:;()\/+\-]{0,79}$/.test(replacement)&&!/:\/\/|\bwww\./i.test(replacement))return mathMode?'\\mathrm{'+replacement+'}':replacement;
    if(!replacement.startsWith('{')||!replacement.endsWith('}')||/[\r\n%#$]/.test(replacement)||/:\/\/|\bwww\./i.test(replacement))return undefined;
    let depth=0,i=0,env;
    while(i<replacement.length){
      const c=replacement[i++];
      if(c==='{'){if(++depth>8)return undefined;continue;}if(c==='}'){if(--depth<0)return undefined;continue;}
      if(c==='\\'){
        if(replacement[i]==='\\'){if(!env)return undefined;i++;continue;}
        const m=replacement.slice(i).match(/^[A-Za-z]+/);if(!m)return undefined;i+=m[0].length;
        const name=m[0];
        if(name==='begin'||name==='end'){
          const t=replacement.slice(i).match(/^\{(matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|smallmatrix)\}/);if(!t)return undefined;i+=t[0].length;
          if(name==='begin'){if(env)return undefined;env=t[1];}else{if(env!==t[1])return undefined;env=undefined;}continue;
        }
        if(!staticMathCommands.has(name))return undefined;continue;
      }
      if(c==='&'){if(!env)return undefined;continue;}
      if(!/[A-Za-z0-9\s+\-=().,/:;|!?*\[\]_^]/.test(c))return undefined;
    }
    return depth===0&&!env?replacement:undefined;
  }
  function projectDisplayTex(value,macros,mathMode=false){
    const text=stripTexComments(value);
    if(!macros||typeof macros!=='object'||Array.isArray(macros)||text.length>50000)return text;
      let out='',i=0;
      while(i<text.length){
        if(text[i]!=='\\'){out+=text[i++];continue;}
        const m=text.slice(i).match(/^\\[A-Za-z@]+/);
        if(!m){out+=text.slice(i,i+2);i+=2;continue;}
        const command=m[0],start=i;i+=command.length;
        if(command==='\\verb'||command==='\\lstinline'){
          if(text[i]==='*')i++;const delimiter=text[i];
          if(delimiter&&!/\s/.test(delimiter)){const end=text.indexOf(delimiter,i+1);i=end>=0?end+1:text.length;out+=text.slice(start,i);continue;}
        }
        const name=command.slice(1),replacement=Object.hasOwn(macros,name)?staticDisplayReplacement(name,macros[name],mathMode):undefined;
        if(replacement!==undefined){
          if(text.slice(i,i+2)==='{}')i+=2;
          out+=replacement;if(/\\[A-Za-z@]+$/.test(replacement)&&/[A-Za-z@]/.test(text[i]||''))out+=' ';
        }else out+=command;
        if(out.length>50000)return text;
      }
      return out;
  }
  function displayed(value,original,macros,mathMode=false){return typeof value==='string'?stripTexComments(value):projectDisplayTex(original,macros,mathMode);}
  function referenceText(raw,labels){
    const cite=raw.match(/^\\(cite\w*|ref|eqref|autoref|cref|Cref|pageref)\*?(?:\[[^\]]*\])*\{([^{}]+)\}$/);
    if(!cite)return null;
    const keys=cite[2].split(',').map(x=>x.trim()).filter(Boolean),isCitation=cite[1].toLowerCase().startsWith('cite');
    const map=(isCitation?snapshot?.references?.citations:snapshot?.references?.labels)??labels;
    let allResolved=keys.length>0;
    const resolved=keys.map(key=>{
      const value=map&&Object.hasOwn(map,key)&&typeof map[key]==='string'?map[key].trim():'';
      if(!value)allResolved=false;
      return value||key;
    });
    const full=resolved.join(', '),short=full.length>58?full.slice(0,55)+'…':full;
    const decorate=value=>isCitation?'['+value+']':cite[1].toLowerCase()==='eqref'?'('+value+')':allResolved?value:'['+value+']';
    const marker=element('span','reference-marker',decorate(short));
    marker.title=cite[2]+(full!==cite[2]?' · '+full:'');marker.setAttribute('aria-label',full);
    marker.dataset.copyText=decorate(full);if(keys.length===1)marker.dataset.referenceKey=keys[0];
    return marker;
  }
  function renderMathSpan(span,raw,explicitTex,explicitDisplay,blockKind){
    const m=normalizeFormula(raw,explicitTex,explicitDisplay,blockKind);
    // Restrict MathJax to source-approved mathematical snippets. No dynamic
    // package, HTML/CSS/URL or macro definition support in the preview.
    span.classList.add('math');
    span.classList.toggle('display-math',m.display);
    span.dataset.mathRendered='pending';
    span.textContent='…';
    if(!meaningfulFormula(raw,explicitTex,blockKind)){span.hidden=true;span.textContent='';span.dataset.mathRendered='empty';return;}
    span.hidden=false;span.setAttribute('role','img');span.setAttribute('aria-label','数学公式 '+m.tex);span.title='数学公式 · '+m.tex;
    span.dataset.copyText=(m.display?'$$':'$')+m.tex+(m.display?'$$':'$');
    const ticket={};span._mathTicket=ticket;
    if(m.invalidMetadata||!m.tex||m.tex.length>12000||/\\(?:require|def|gdef|edef|xdef|newcommand|renewcommand|href|url|html|style|class|cssId|include|input)\b/i.test(m.tex)){mathFallback(span);return;}
    mathWork=mathWork.catch(()=>{}).then(async()=>{
      if(!span.isConnected||span._mathTicket!==ticket)return null;
      const mj=await mathReady();
      if(!span.isConnected||span._mathTicket!==ticket)return null;
      return mj.tex2svgPromise(m.tex,{display:m.display});
    }).then(svg=>{
      if(!svg)return;
      if(!span.isConnected||span._mathTicket!==ticket)return;
      if(mathSvgHasError(svg))throw new Error('Formula could not be typeset');
      span.replaceChildren(svg);span.dataset.mathRendered='true';
    }).catch(()=>{
      if(!span.isConnected||span._mathTicket!==ticket)return;
      mathFallback(span);
    });
  }
  function canFormulaEdit(entry,descriptor){
    const b=entry?.block;
    if(entry?.foreign||integrityConflict(b)||!descriptor?.editable||stripTexComments(descriptor.tex)!==descriptor.tex||!b||isVisual(b)||entry.editing||entry.insertionOpen||drafts.has(entry.key)||insertionDrafts.has(entry.key)||b.status==='applying'||b.status==='conflict')return false;
    if(b.draft!==undefined&&(b.draftKind!=='formula'||b.draftFormulaId!==descriptor.id))return false;
    const local=formulaDrafts.get(entry.key);
    return !local||local.formulaId===descriptor.id;
  }
  function formulaNode(atom, blockKind, entry, formulaId){
    const raw=stripTexComments(atom.text);
    const span=element('span','locked-atom');
    span.title='锁定的 '+(atom.kind||'LaTeX')+' · '+raw;
    const descriptor=entry?.block?.formulas?.find(f=>f.id===(formulaId??atom.id));
    const kind=blockKind==='math'?'math':String(atom.kind||'').toLowerCase();
    if(descriptor||/math|formula|equation/.test(kind)){
      const projection=displayed(atom.displayText,raw,entry?.block?.displayMacros,true);
      renderMathSpan(span,projection,atom.displayText===undefined?descriptor?.displayTex:undefined,descriptor?.display,blockKind);
      if(!span.hidden&&canFormulaEdit(entry,descriptor)){
        span.classList.add('editable-formula');
        span.dataset.formulaId=descriptor.id;
        span.tabIndex=0;span.setAttribute('role','button');
        const spoken=span.getAttribute('aria-label')||'数学公式';span.setAttribute('aria-label','编辑'+spoken);
        span.title=span.dataset.mathRendered==='fallback'?'公式预览不可用；双击或 Enter 可查看原始 LaTeX':'双击或 Enter 编辑公式（保留原始 LaTeX）';
        span.addEventListener('dblclick',e=>{e.preventDefault();e.stopPropagation();openFormula(entry,descriptor.id);});
        span.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();openFormula(entry,descriptor.id);}});
      } else {
        // Double-clicking a locked math node must never activate the enclosing prose editor.
        span.addEventListener('dblclick',e=>{e.stopPropagation();if(entry&&atom.id)post('revealAtom',{documentUri:entry.sourceUri||entry.documentUri,blockId:entry.block.id,atomId:formulaId??atom.id});});
      }
    }else span.textContent=displayed(atom.displayText,raw,entry?.block?.displayMacros);
    return span;
  }
  function openFormula(entry,id){
    const descriptor=entry.block.formulas?.find(f=>f.id===id);
    if(!canFormulaEdit(entry,descriptor))return;
    const local=formulaDrafts.get(entry.key);
    entry.formulaTarget=id;entry.formulaOpen=true;
    entry.formulaArea.value=local?.formulaId===id?local.text:descriptor.tex;
    renderFormulaEditor(entry);
    applyReadingMode(entry);
    entry.formulaArea.focus();
  }
  function saveFormulaDraft(entry){
    if(entry.formulaComposing||!entry.formulaOpen||!entry.formulaTarget)return;
    const old=formulaDrafts.get(entry.key);
    const descriptor=entry.block.formulas?.find(f=>f.id===entry.formulaTarget);
    const text=entry.formulaArea.value;
    if(old&&old.text===text)return;
    if(!old&&text===descriptor?.tex)return;
    formulaDrafts.set(entry.key,{documentUri:entry.documentUri,blockId:entry.block.id,formulaId:entry.formulaTarget,baseHash:old?.baseHash??entry.block.baseHash,text,revision:++revisionClock,submitted:false});
    persist();
  }
  function submitFormula(entry){
    if(entry.formulaComposing)return;
    const descriptor=entry.block.formulas?.find(f=>f.id===entry.formulaTarget);
    if(!canFormulaEdit(entry,descriptor)||entry.block.status==='applying')return;
    saveFormulaDraft(entry);
    const d=formulaDrafts.get(entry.key);
    if(!d||stripTexComments(d.text)!==d.text||!d.text.trim()||d.text===descriptor.tex||d.baseHash!==(entry.block.currentHash??entry.block.baseHash))return;
    d.submitted=true;entry.formulaSubmit.disabled=true;persist();
    post('formulaEdit',{documentUri:d.documentUri,blockId:d.blockId,baseHash:d.baseHash,formulaId:d.formulaId,text:d.text});
  }
  function cancelFormula(entry){
    if(entry.formulaComposing||entry.block.status==='applying')return;
    if(entry.block.draftKind==='formula'){requestDiscard(entry);return;}
    formulaDrafts.delete(entry.key);entry.formulaOpen=false;entry.formulaTarget=null;
    persist();renderFormulaEditor(entry);applyReadingMode(entry);
  }
  function renderFormulaEditor(entry){
    const b=entry.block;
    if(!b)return;
    if(integrityConflict(b)){entry.formulaPanel.hidden=true;entry.formulaOpen=false;entry.formulaTarget=null;return;}
    const active=b.draftKind==='formula'&&typeof b.draft==='string';
    let local=formulaDrafts.get(entry.key);
    if(active&&typeof b.draftFormulaId==='string'){
      // Never overwrite newer local input (possibly typed after a host snapshot).
      if(!local||local.submitted||local.text===b.draft){
        if(!local||local.text!==b.draft||local.revision!==b.revision||local.formulaId!==b.draftFormulaId){
          local={documentUri:entry.documentUri,blockId:b.id,formulaId:b.draftFormulaId,baseHash:b.baseHash,text:b.draft,revision:b.revision||++revisionClock,submitted:true};
          formulaDrafts.set(entry.key,local);persist();
        }
      }
      entry.formulaTarget=b.draftFormulaId;entry.formulaOpen=true;
    }else if(local&&!entry.formulaOpen){
      entry.formulaTarget=local.formulaId;entry.formulaOpen=true;
      if(!entry.formulaInitialised&&local.submitted&&!Array.from(acknowledgements.values()).some(a=>a.key===entry.key&&a.kind==='formula')){local.submitted=false;persist();}
    }
    entry.formulaInitialised=true;
    const visible=entry.formulaOpen||active;
    entry.formulaPanel.hidden=!visible;
    if(!visible)return;
    const d=formulaDrafts.get(entry.key);
    const descriptor=b.formulas?.find(f=>f.id===entry.formulaTarget);
    const rawText=d?.text??descriptor?.tex??'';const text=stripTexComments(rawText);
    if(!entry.formulaComposing&&entry.formulaArea.value!==text)entry.formulaArea.value=text;
    const stale=!descriptor?.editable||rawText!==text||(d&&d.baseHash!==(b.currentHash??b.baseHash));
    entry.formulaArea.readOnly=!!stale||b.status==='applying';
    entry.formulaSubmit.disabled=!!stale||!text.trim()||text===descriptor?.tex||!!d?.submitted||b.status==='applying';
    entry.formulaCancel.disabled=b.status==='applying';
    entry.formulaCancel.textContent=active?'放弃公式草稿':'取消公式编辑';
    entry.formulaHint.textContent=stale?'公式锚点或允许范围已变化。草稿保留供复制，不能写回。':'修改公式内部 LaTeX；外层定界符不变，无需模型，确认建议后才写入英文。';
    const previewSignature=JSON.stringify([text,descriptor?.display,descriptor?.displayTex,b.displayMacros]);
    if(entry.formulaPreviewSignature!==previewSignature){
      entry.formulaPreviewSignature=previewSignature;
      entry.formulaPreview.replaceChildren();
      const span=element('span','formula-preview-node');
      entry.formulaPreview.append(span);
      const projected=text===descriptor?.tex&&typeof descriptor.displayTex==='string'?descriptor.displayTex:projectDisplayTex(text,b.displayMacros,true);renderMathSpan(span,projected,projected,descriptor?.display);
    }
    resizeTextarea(entry.formulaArea);
  }
  function naturalLiteral(raw) {
    return String(raw||'').replace(/\\([%_&#{}$])/g,'$1').replace(/\\[,;]/g,' ').replace(/~/g,'\u00a0');
  }
  function readingAtom(atom,entry,insideRich=false) {
    if(!atom)return document.createTextNode('');
    const raw=stripTexComments(atom.text);
    const view=displayed(atom.displayText,raw,entry.block.displayMacros);
    const target=!insideRich?inlineTarget(entry,atom.id):null;
    if(target){const lock=element('span','reading-inline-target');lock.dataset.inlineTarget=target.id;lock.tabIndex=0;lock.setAttribute('role','button');lock.title='双击原位修改'+inlineKindLabel(target.kind);lock.append(renderInlineValue(entry,atom,target,stagedValue(entry,target.id)));const open=e=>{e.preventDefault();e.stopPropagation();openInlineEditor(entry,target.id,lock);};lock.addEventListener('dblclick',open);lock.addEventListener('keydown',e=>{if(e.key==='Enter')open(e);});return lock;}
    if(/^\\sep\s*$/.test(raw))return document.createTextNode('；');
    if(/^\\\\(?:\[[^\]]*\])?\s*$|^\\(?:newline|linebreak)\s*$/.test(raw))return element('br');
    if(/^\\footnote(?:\[[^\]]*\])?\s*\{/.test(raw)){const note=element('span','paper-footnote','〔注：');appendTex(note,metadataValue(view),0,entry.block.references);note.append(document.createTextNode('〕'));note.title=metadataValue(view);return note;}
    if(atom.kind==='comment'||/^\\label\s*\{/.test(raw))return document.createTextNode('');
    if(atom.kind==='whitespace')return document.createTextNode(raw.replace(/\r?\n[ \t]*/g,' ')||' ');
    const descriptor=entry.block.formulas?.find(f=>f.id===atom.id);
    if(descriptor||/math|formula|equation/.test(atom.kind||''))return formulaNode(atom,entry.block.kind,entry,atom.id);
    const marker=referenceText(raw,entry.block.references);
    if(marker)return marker;
    // A structure token normally vanishes. A known projected zero-argument custom
    // macro may have meaningful visible content, so display the projection instead.
    if(atom.kind==='structure'&&view===raw)return document.createTextNode('');
    const span=element('span','inline-tex');appendTex(span,view,0,entry.block.references);
    return span;
  }
  function isVisual(b){return b?.kind==='figure'||b?.kind==='table'||b?.kind==='algorithm';}
  function appendTex(parent,input,depth=0,references){
    const projected=accessibilityProjection(input);
    if(!projected.valid){const span=element('span','math locked-atom');parent.append(span);mathFallback(span);return;}
    const text=projected.text;
    if(depth>10||text.length>50000){parent.append(document.createTextNode(text));return;}
    const wrappers={textbf:'strong',mathbf:'strong',textit:'em',emph:'em',texttt:'code',textnormal:'span',mathrm:'span',textsuperscript:'sup',textsubscript:'sub',underline:'u',footnote:'span'};
    let normal='',i=0;
    const flush=()=>{if(normal){parent.append(document.createTextNode(normal));normal='';}};
    while(i<text.length){
      const rest=text.slice(i);
      const escaped=rest.match(/^\\([%_&#{}$])/);
      if(escaped){normal+=escaped[1];i+=escaped[0].length;continue;}
      if(rest[0]==='~'){normal+='\u00a0';i++;continue;}
      const sep=rest.match(/^\\sep(?![A-Za-z])\s*/);if(sep){normal+='；';i+=sep[0].length;continue;}
      const cite=rest.match(/^\\(cite\w*|ref|eqref|autoref|cref|Cref|pageref)\*?(?:\[[^\]]*\])*\{([^{}]+)\}/);
      if(cite){flush();parent.append(referenceText(cite[0],references));i+=cite[0].length;continue;}
      // Standalone typesetting directives do not belong to a readable caption.
      const layout=rest.match(/^\\(?:footnotesize|scriptsize|small|large|Large|normalsize|tiny|centering|raggedright|raggedleft|begingroup|endgroup|noindent|protect)(?![A-Za-z@])\s*/);
      if(layout){i+=layout[0].length;continue;}
      const br=rest.match(/^\\(?:newline|linebreak)(?![A-Za-z@])\s*/);if(br){flush();parent.append(element('br'));i+=br[0].length;continue;}
      const bareMath=rest.match(/^\\(?:Delta\s*Q(?![A-Za-z@])|widehat\{[DP]\}|pi\s*\^\s*(?:\\star|\{\\star\})|(?:alpha|beta|gamma|delta|lambda|tau|rho|pi|sigma|ne|neq|leq?|geq?|approx|equiv|infty)(?![A-Za-z@]))/);
      if(bareMath){flush();const span=element('span','table-math locked-atom');parent.append(span);renderMathSpan(span,bareMath[0],bareMath[0]);i+=bareMath[0].length;continue;}
      const skip=rest.match(/^\\(?:hypersetup|captionsetup|setlength|addtolength|setcounter|addtocounter|vspace|hspace)\*?\s*/);
      if(skip){
        let j=i+skip[0].length;
        while(text[j]==='{'||text[j]==='['){
          const begin=text[j],end=begin==='{'?'}':']';let k=j+1,n=1;
          for(;k<text.length;k++){if(text[k]==='\\'){k++;continue;}if(text[k]===begin)n++;else if(text[k]===end&&!--n)break;}
          if(n)break;j=k+1;while(/\s/.test(text[j]||'')&&j<text.length)j++;
        }
        if(j>i+skip[0].length){i=j;continue;}
      }
      const command=rest.match(/^\\([A-Za-z]+)\{/);
      if(command&&(wrappers[command[1]]||command[1]==='label')){
        let end=i+command[0].length,level=1;
        for(;end<text.length;end++){
          if(text[end]==='\\'&&end+1<text.length){end++;continue;}
          if(text[end]==='{')level++;
          if(text[end]==='}'&&--level===0)break;
        }
        if(level===0){flush();if(command[1]!=='label'){
          const n=element(wrappers[command[1]],command[1]==='footnote'?'paper-footnote':'');parent.append(n);
          if(command[1]==='footnote')n.append(document.createTextNode('〔注：'));
          appendTex(n,text.slice(i+command[0].length,end),depth+1,references);
          if(command[1]==='footnote')n.append(document.createTextNode('〕'));
        }i=end+1;continue;}
      }
      const math=rest.match(/^\$\$[\s\S]*?\$\$|^\$(?:\\.|[^$\\])*?\$|^\\\([\s\S]*?\\\)|^\\\[[\s\S]*?\\\]/);
      if(math){flush();const span=element('span','table-math locked-atom');parent.append(span);renderMathSpan(span,math[0]);i+=math[0].length;continue;}
      if(rest.startsWith('\\\\')){flush();parent.append(document.createElement('br'));i+=2;continue;}
      if(/^\\[,; ]/.test(rest)){normal+=' ';i+=2;continue;}
      normal+=text[i++];
    }
    flush();
  }
  function safeFigureSrc(value){
    if(typeof value!=='string'||value.length>30*1024*1024)return null;
    
    try{
      const u=new URL(value);
      if(u.username||u.password)return null;
      if(u.protocol==='https:'&&(/^[a-z0-9+.-]+\.vscode-resource\.vscode-cdn\.net$/i.test(u.hostname)||u.origin===window.location.origin))return u.href;
      if(u.protocol==='http:'&&u.origin===window.location.origin&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))return u.href;
      if(u.protocol==='vscode-webview-resource:')return u.href;
    }catch{}
    return null;
  }
  function visualCaption(parent,tex,references){
    if(!tex)return;
    const caption=element('div','visual-caption');parent.append(caption);appendTex(caption,tex,0,references);
  }
  function cellDescriptor(entry,tableId,cellId){
    const table=entry.block.tables?.find(t=>t.id===tableId);
    const cell=table?.rows?.flatMap(r=>r.cells||[]).find(c=>c.id===cellId);
    return cell;
  }
  function canTableEdit(entry,tableId,cellId){
    const b=entry.block,cell=cellDescriptor(entry,tableId,cellId),d=tableDrafts.get(entry.key);
    return !!(!entry.foreign&&!integrityConflict(b)&&b?.kind==='table'&&cell?.editable&&stripTexComments(cell.tex)===cell.tex&&!entry.editing&&!entry.formulaOpen&&!entry.insertionOpen&&
      !drafts.has(entry.key)&&!formulaDrafts.has(entry.key)&&!insertionDrafts.has(entry.key)&&
      !['applying','conflict','stale'].includes(b.status)&&
      (b.draft===undefined||(b.draftKind==='table'&&b.draftTableId===tableId&&b.draftCellId===cellId))&&
      (!d||(d.tableId===tableId&&d.cellId===cellId)));
  }

  function renderAlgorithms(parent,algorithms,references){
    for(const alg of Array.isArray(algorithms)?algorithms:[]){
      const box=element('section','paper-algorithm');parent.append(box);
      if(alg.caption){const header=element('div','algorithm-caption');box.append(header);appendTex(header,alg.caption,0,references);}
      if(!Array.isArray(alg.lines)||!alg.lines.length){box.append(element('div','visual-placeholder figure-placeholder',alg.reason||'算法结构暂无法预览 · 可查看英文源码'));continue;}
      const lines=element('div','algorithm-lines');box.append(lines);
      for(const line of alg.lines){
        const row=element('div','algorithm-line');row.dataset.kind=['require','ensure','phase','state','control','raw'].includes(line.kind)?line.kind:'raw';
        const indent=Math.min(12,Math.max(0,Math.floor(Number(line.indent)||0)));row.dataset.indent=String(indent);row.style.paddingInlineStart=indent*1.1+'em';
        if(Number.isInteger(line.number)&&line.number>0){const n=element('span','algorithm-line-number',String(line.number));row.append(n);}
        const content=element('span','algorithm-line-text');row.append(content);lines.append(row);appendTex(content,line.text,0,references);
      }
      if(alg.reason)box.append(element('div','visual-note',alg.reason));
    }
  }

  function renderVisual(entry){
    const b=entry.block;
    const signature=JSON.stringify([b.kind,b.figures,b.figureCaption,b.figureDisplayCaption,b.figureReason,b.tables,b.algorithms,b.displayMacros,b.references,snapshot?.referenceVersion,b.status,b.draftKind,tableDrafts.has(entry.key),entry.tableOpen]);
    if(entry.visualSignature===signature)return;
    entry.visualSignature=signature;entry.visual.replaceChildren();
    if(b.kind==='figure'){
      const group=element('div','figure-group');entry.visual.append(group);
      for(const f of Array.isArray(b.figures)?b.figures:[]){
        const item=element('figure','paper-figure');group.append(item);
        const src=safeFigureSrc(f.src);
        if(src){
          const image=element('img','paper-image');image.alt='论文插图';if(f.alt)image.title=stripTexComments(f.alt);image.decoding='async';
          image.addEventListener('error',()=>{image.replaceWith(element('div','visual-placeholder figure-placeholder','图像无法预览 · 可查看英文源码'));},{once:true});
          if(Number.isFinite(f.width)&&f.width>0)item.style.width=Math.min(100,f.width)+'%';
          else if(Number.isFinite(f.widthPx)&&f.widthPx>0)item.style.width=Math.min(f.widthPx,1600)+'px';
          if(Number.isFinite(f.heightPx)&&f.heightPx>0)image.style.maxHeight=Math.min(f.heightPx,1200)+'px';
          const crop=f.crop;
          if(crop&&['left','top','right','bottom'].every(k=>Number.isFinite(crop[k])&&crop[k]>=0&&crop[k]<1)&&crop.left+crop.right<1&&crop.top+crop.bottom<1){
            image.style.clipPath='inset('+[crop.top,crop.right,crop.bottom,crop.left].map(x=>x*100+'%').join(' ')+')';
          }
          if(Number.isFinite(f.angle)&&f.angle!==0)image.style.transform='rotate('+Math.max(-360,Math.min(360,f.angle))+'deg)';
          item.append(image);image.src=src;
        }else {
          const label=({missing:'缺少图像文件',unsafe:'图像路径不安全，未读取',unsupported:'此图像格式暂不支持',invalid:'图像文件无效', 'render-failed':'图像预览转换失败'})[f.reasonCode]||f.reason||'正在加载论文插图…';
          const note=element('div','visual-placeholder figure-placeholder',label);if(f.reason)note.title=String(f.reason);item.append(note);
        }
        if(f.origin==='texlive-template')item.append(element('div','figure-origin','模板示例图 · TeX Live'));
        visualCaption(item,displayed(f.displayCaption,f.caption,b.displayMacros),b.references);
      }
      if(!group.children.length&&!b.algorithms?.length)group.append(element('div','visual-placeholder',b.figureReason||'插图尚未准备 · 可查看英文源码'));
      else if(b.figureReason)entry.visual.append(element('div','visual-note',b.figureReason));
      renderAlgorithms(entry.visual,b.algorithms,b.references);
      visualCaption(entry.visual,displayed(b.figureDisplayCaption,b.figureCaption,b.displayMacros),b.references);
      return;
    }
    if(b.kind==='algorithm'){renderAlgorithms(entry.visual,b.algorithms,b.references);if(!entry.visual.children.length)entry.visual.append(element('div','visual-placeholder','算法结构暂无法预览 · 可查看英文源码'));return;}
    for(const table of Array.isArray(b.tables)?b.tables:[]){
      const wrap=element('div','table-wrap');entry.visual.append(wrap);visualCaption(wrap,displayed(table.displayCaption,table.caption,b.displayMacros),b.references);
      if(!Array.isArray(table.rows)||!table.rows.length){wrap.append(element('div','visual-placeholder',table.reason||'此表格结构未能解析 · 可查看英文源码'));continue;}
      const scroll=element('div','table-scroll');wrap.append(scroll);
      const t=element('table','paper-table '+(['booktabs','grid','plain'].includes(table.style)?table.style:'plain'));scroll.append(t);
      const body=element('tbody');t.append(body);
      for(const [ri,row] of table.rows.entries()){
        const tr=element('tr');body.append(tr);
        for(const [ci,c] of (row.cells||[]).entries()){
          const td=element('td','paper-cell');tr.append(td);
          if(Number.isInteger(c.colspan)&&c.colspan>1)td.colSpan=Math.min(c.colspan,100);
          if(Number.isInteger(c.rowspan)&&c.rowspan>1)td.rowSpan=Math.min(c.rowspan,100);
          const col=table.columns?.[c.col??ci]||{};
          const align=c.align||col.align;
          if(['l','left','c','center','r','right'].includes(align))td.style.textAlign=({l:'left',c:'center',r:'right'})[align]||align;
          if(col.leftRule)td.classList.add('left-rule');
          if(col.rightRule)td.classList.add('right-rule');
          const applyRule=(rule,side)=>{
            if(rule===true||typeof rule==='string')td.classList.add('rule-'+side,['top','bottom','hline'].includes(rule)?'rule-heavy':'rule-light');
            else if(Array.isArray(rule)){
              const start=c.col??ci,end=start+(c.colspan||1)-1;
              if(rule.some(x=>typeof x==='string'||(x&&((x.from??x.start??0)<=end&&(x.to??x.end??-1)>=start))))td.classList.add('rule-'+side);
            }
          };
          applyRule(row.ruleBefore,'before');applyRule(row.ruleAfter,'after');
          const first=c.col??ci,last=first+(c.colspan||1)-1;
          if(row.partialRules?.some(r=>r.start<=last&&r.end>=first))td.classList.add('rule-before','rule-light');
          if(row.partialRulesAfter?.some(r=>r.start<=last&&r.end>=first))td.classList.add('rule-after','rule-light');
          appendTex(td,displayed(c.displayTex,c.tex,b.displayMacros),0,b.references);
          if(entry.tableOpen&&entry.tableTarget?.tableId===table.id&&entry.tableTarget?.cellId===c.id)td.classList.add('editing-cell');
          if(canTableEdit(entry,table.id,c.id)){
            td.classList.add('editable-cell');td.tabIndex=0;td.dataset.cellId=c.id;td.dataset.tableId=table.id;
            td.title='双击或 Enter 编辑此单元格';td.setAttribute('aria-label','编辑表格数据 '+String(c.tex||''));
            const open=e=>{e.preventDefault();e.stopPropagation();openTableCell(entry,table.id,c.id);};
            td.addEventListener('dblclick',open);td.addEventListener('keydown',e=>{if(e.key==='Enter')open(e);});
          }
        }
      }
      if(table.reason)wrap.append(element('div','visual-note',table.reason));
    }
    if(!entry.visual.children.length)entry.visual.append(element('div','visual-placeholder','表格结构尚未解析 · 可查看英文源码'));
  }
  function createTableEditor(entry){
    const panel=element('div','table-panel');panel.hidden=true;
    const title=element('h3','','表格数据编辑');
    const hint=element('p','proposal-summary','仅修改当前单元格的 LaTeX 内容，不调用翻译模型。');
    const area=element('textarea','table-editor');area.rows=2;area.spellcheck=false;area.setAttribute('aria-label','表格单元格 LaTeX');
    const preview=element('div','table-live-preview');
    const controls=element('div','proposal-controls');
    const submit=button('生成表格修改建议',()=>submitTableCell(entry),'本地安全校验，确认后写回',true);
    const cancel=button('取消表格编辑',()=>cancelTableCell(entry),'放弃未提交的单元格草稿');
    controls.append(submit,cancel);panel.append(title,hint,area,preview,controls);entry.root.insertBefore(panel,entry.proposal);
    Object.assign(entry,{tablePanel:panel,tableHint:hint,tableArea:area,tablePreview:preview,tableSubmit:submit,tableCancel:cancel,tableOpen:false,tableTarget:null,tableComposing:false});
    const changed=()=>{if(!entry.tableComposing){saveTableDraft(entry);renderTableEditor(entry);renderVisual(entry);renderProposal(entry);applyReadingMode(entry);}};
    area.addEventListener('compositionstart',()=>{entry.tableComposing=true;});
    area.addEventListener('compositionend',()=>{entry.tableComposing=false;changed();if(deferredSnapshot&&!anyComposing()){const q=deferredSnapshot;deferredSnapshot=null;renderSnapshot(q);}});
    area.addEventListener('input',changed);
  }
  function openTableCell(entry,tableId,cellId){
    if(!canTableEdit(entry,tableId,cellId))return;
    const d=tableDrafts.get(entry.key);
    entry.tableOpen=true;entry.tableTarget={tableId,cellId};
    entry.tableArea.value=d?.text??cellDescriptor(entry,tableId,cellId).tex;
    renderTableEditor(entry);renderVisual(entry);applyReadingMode(entry);
    entry.tableArea.focus();
  }
  function saveTableDraft(entry){
    if(!entry.tableTarget||!entry.tableOpen||entry.tableComposing)return;
    const {tableId,cellId}=entry.tableTarget,old=tableDrafts.get(entry.key), text=entry.tableArea.value;
    if(old?.text===text||(!old&&text===cellDescriptor(entry,tableId,cellId)?.tex))return;
    tableDrafts.set(entry.key,{documentUri:entry.documentUri,blockId:entry.block.id,tableId,cellId,baseHash:old?.baseHash??entry.block.currentHash??entry.block.baseHash,text,revision:++revisionClock,submitted:false});persist();
  }
  function submitTableCell(entry){
    if(entry.tableComposing||!entry.tableTarget)return;
    const {tableId,cellId}=entry.tableTarget;
    if(!canTableEdit(entry,tableId,cellId))return;
    saveTableDraft(entry);const d=tableDrafts.get(entry.key);
    if(!d||stripTexComments(d.text)!==d.text||!d.text.trim()||d.text===cellDescriptor(entry,tableId,cellId)?.tex||d.baseHash!==(entry.block.currentHash??entry.block.baseHash))return;
    d.submitted=true;entry.tableSubmit.disabled=true;persist();
    post('tableCellEdit',{documentUri:d.documentUri,blockId:d.blockId,baseHash:d.baseHash,tableId,cellId,text:d.text});
  }
  function cancelTableCell(entry){
    if(entry.tableComposing||entry.block.status==='applying')return;
    if(entry.block.draftKind==='table'){requestDiscard(entry);return;}
    tableDrafts.delete(entry.key);entry.tableOpen=false;entry.tableTarget=null;persist();renderTableEditor(entry);renderVisual(entry);applyReadingMode(entry);
  }
  function renderTableEditor(entry){
    const b=entry.block;let d=tableDrafts.get(entry.key);
    if(integrityConflict(b)){entry.tablePanel.hidden=true;entry.tableOpen=false;entry.tableTarget=null;return;}
    const active=b.draftKind==='table'&&typeof b.draft==='string';
    if(active&&typeof b.draftTableId==='string'&&typeof b.draftCellId==='string'){
      if(!d||d.submitted||d.text===b.draft){
        if(!d||d.text!==b.draft||d.revision!==b.revision||d.tableId!==b.draftTableId||d.cellId!==b.draftCellId){
          d={documentUri:entry.documentUri,blockId:b.id,tableId:b.draftTableId,cellId:b.draftCellId,baseHash:b.baseHash,text:b.draft,revision:b.revision||++revisionClock,submitted:true};tableDrafts.set(entry.key,d);persist();
        }
      }
      entry.tableOpen=true;entry.tableTarget={tableId:b.draftTableId,cellId:b.draftCellId};
    }else if(d&&!entry.tableOpen){
      entry.tableOpen=true;entry.tableTarget={tableId:d.tableId,cellId:d.cellId};
      if(!entry.tableInitialised&&d.submitted&&!Array.from(acknowledgements.values()).some(a=>a.key===entry.key&&a.kind==='table')){d.submitted=false;persist();}
    }
    entry.tableInitialised=true;
    entry.tablePanel.hidden=!entry.tableOpen;
    if(!entry.tableOpen||!entry.tableTarget)return;
    const {tableId,cellId}=entry.tableTarget,cell=cellDescriptor(entry,tableId,cellId),rawText=d?.text??cell?.tex??'',text=stripTexComments(rawText);
    if(!entry.tableComposing&&entry.tableArea.value!==text)entry.tableArea.value=text;
    const stale=!cell?.editable||rawText!==text||['conflict','stale'].includes(b.status)||(d&&d.baseHash!==(b.currentHash??b.baseHash));
    entry.tableArea.readOnly=!!stale||b.status==='applying';
    entry.tableSubmit.disabled=!!stale||!text.trim()||text===cell?.tex||!!d?.submitted||b.status==='applying';
    entry.tableCancel.disabled=b.status==='applying';entry.tableCancel.textContent=active?'放弃表格草稿':'取消表格编辑';
    entry.tableHint.textContent=stale?'表格源位置已变化，草稿保留供复制，不能写回。':'当前单元格：'+cellId+' · 仅修改其 LaTeX；无需模型，确认建议后写回。';
    const tablePreviewSig=JSON.stringify([text,cell?.displayTex,b.displayMacros]);if(entry.tablePreviewSignature!==tablePreviewSig){entry.tablePreviewSignature=tablePreviewSig;entry.tablePreview.replaceChildren();appendTex(entry.tablePreview,text===cell?.tex&&typeof cell.displayTex==='string'?cell.displayTex:projectDisplayTex(text,b.displayMacros,true),0,b.references);}
    resizeTextarea(entry.tableArea);
  }


  const metadataRoles=new Set(['author','affiliation','classification']);
  function presentationRole(b){
    const role=b?.presentation?.role;
    if(role)return role;
    if(metadataRoles.has(b?.kind)||b?.kind==='title')return b.kind;
    const m=String(b?.source||'').trim().match(/^\\(author|affiliation|address|institute|title|pacs|MSC|subjclass|classification)\b/);
    return m?({address:'affiliation',institute:'affiliation',pacs:'classification',MSC:'classification',subjclass:'classification'}[m[1]]||m[1]):'';
  }
  function metadataValue(raw){
    let source=stripTexComments(raw).trim();
    const m=source.match(/^\\(?:title|author|affiliation|address|institute|pacs|MSC|subjclass|classification|section\*?|subsection\*?|subsubsection\*?|paragraph\*?|subparagraph\*?|chapter\*?|part\*?|footnote)\s*(?:\[[^\]]*\]\s*)*\{/);
    if(!m)return source;
    let depth=1,i=m[0].length;
    for(;i<source.length;i++){
      if(source[i]==='\\'&&i+1<source.length){i++;continue;}
      if(source[i]==='{')depth++;
      else if(source[i]==='}'&&--depth===0)return source.slice(m[0].length,i).trim();
    }
    return source;
  }
  function metadataText(b){
    return typeof b?.presentation?.text==='string'?projectDisplayTex(b.presentation.text,b.displayMacros).trim():metadataValue(displayed(b.displaySource,b.source,b.displayMacros));
  }
  function meaningfulFormula(raw,explicitTex,blockKind){
    const inner=normalizeFormula(raw,explicitTex,true,blockKind).tex;
    return !!inner.replace(/\\(?:begin|end)\{(?:aligned|gathered|equation\*?|align\*?|eqnarray\*?)\}|\\(?:label|tag)\{[^{}]*\}|\\(?:nonumber|notag)\b|\\\\(?:\[[^\]]*\])?|[&\s{}]/g,'').trim();
  }
  function emptyReadingBlock(b){
    if(!b||isVisual(b))return false;
    const role=presentationRole(b);
    const visibleSource=stripTexComments(b.source).trim();
    if(/^\\(?:title|author|affiliation|address|institute|pacs|MSC|subjclass|classification)\s*(?:\[[^\]]*\]\s*)*\{\s*\}\s*$/.test(visibleSource))return true;
    if(role==='structure')return false; // real structure available on explicit source display
    if(b.presentation?.hidden)return true;
    if((metadataRoles.has(role)||role==='title')&&!metadataText(b))return true;
    if(b.kind==='math')return !meaningfulFormula(b.source,undefined,'math');
    const visible=stripTexComments(b.source).trim();
    if(!visible&&!String(b.chinese||'').replace(/\[\[LOCK_[^\]]+\]\]/g,'').trim())return true;
    if(/^(?:\\(?:label|index)\{[^{}]*\}\s*)+$/.test(visible))return true;
    if(/^\\(?:title|author|affiliation|address|institute|pacs|MSC|subjclass|classification)\s*(?:\[[^\]]*\]\s*)*\{\s*\}\s*$/.test(visible))return true;
    return false;
  }
  const sectionLabels={abstract:'摘要',highlight:'研究亮点',keywords:'关键词'};
  function updatePresentationLabels(){
    if(!snapshot)return;
    let lastRole='',seenAppendix=false;
    for(const b of snapshot.blocks){
      const entry=nodes.get(keyOf(snapshot.documentUri,b.id));
      if(!entry)continue;
      entry.presentationLabel.hidden=true;entry.presentationLabel.textContent='';
      if(entry.root.hidden||isStructuralBlock(b)||emptyReadingBlock(b))continue;
      const role=presentationRole(b),appendix=!!b.presentation?.appendix||role==='appendix';
      const label=sectionLabels[role];
      if(label&&role!==lastRole){
        const visible=String(entry.preview.textContent||'').trim().toLowerCase();
        if(!((role==='abstract'&&/^(?:摘要|abstract)$/.test(visible))||(role==='keywords'&&/^(?:关键词|keywords?)$/.test(visible))||(role==='highlight'&&/^(?:研究亮点|亮点|highlights?)$/.test(visible)))){
          entry.presentationLabel.textContent=label;entry.presentationLabel.hidden=false;
        }
      }else if(appendix&&!seenAppendix&&b.kind==='heading'){
        const visible=String(entry.preview.textContent||'').trim();
        if(!/^(?:附录|appendix)\b/i.test(visible)&&!visible.startsWith('附录')){
          entry.presentationLabel.textContent='附录';entry.presentationLabel.hidden=false;
        }
      }
      lastRole=role;if(appendix)seenAppendix=true;
    }
  }

  function appendReadingText(entry,text){
    if(presentationRole(entry.block)==='title'||entry.block.kind==='heading'){const parts=text.split(/\\\\(?:\[[^\]]*\])?/);parts.forEach((part,i)=>{if(i)entry.preview.append(element('br'));entry.preview.append(document.createTextNode(part));});}
    else entry.preview.append(document.createTextNode(text));
  }
  function renderPreview(entry, text) {
    const atoms = Array.isArray(entry.block.atoms) ? entry.block.atoms : [];
    const originalFallback=(!entry.block.translationReady&&translationFailed(entry)) || (entry.block.translationReady===false && !hasDraft(entry) && entry.block.editable);
    const previousTranslation=translationFailed(entry)&&entry.block.translationReady===true;
    const signature = JSON.stringify([text, atoms,entry.block.reason,entry.block.kind,entry.block.presentation,entry.block.displaySource,entry.block.displayMacros,entry.block.references,snapshot?.referenceVersion,entry.block.editable,originalFallback,previousTranslation,entry.block.source,entry.block.formulas,entry.block.draftKind,entry.block.status,entry.block.inlineTargets,integrityConflict(entry.block),activeAtomEdits(entry),!!formulaDrafts.has(entry.key),!!drafts.has(entry.key)]);
    if (entry.lastPreview === signature) return;
    entry.lastPreview = signature;
    const byId = new Map(atoms.map(a => [String(a.id), a]));
    entry.preview.replaceChildren();
    const role=presentationRole(entry.block);
    if(emptyReadingBlock(entry.block)&&!hasDraft(entry)){return;}
    if(integrityConflict(entry.block)){
      entry.preview.append(element('span','fallback-label',entry.block.historicalAuthorConflict?'英文原文（历史译文待核对）':'英文原文（保护范围待核对）'));
      const raw=element('span','fallback-source');entry.preview.append(raw);
      const shown=displayed(entry.block.displaySource,entry.block.source,entry.block.displayMacros,true);
      if(entry.block.kind==='math')renderMathSpan(raw,shown,undefined,true,'math');
      else appendTex(raw,metadataValue(shown),0,entry.block.references);
      return;
    }
    if(metadataRoles.has(role)){appendTex(entry.preview,metadataText(entry.block),0,entry.block.references);return;}
    if(originalFallback){
      if(failed(entry)){entry.preview.append(element('span','fallback-label','英文原文（中文译文尚未生成）'));const raw=element('span','fallback-source');entry.preview.append(raw);const shown=displayed(entry.block.displaySource,entry.block.source||text||'',entry.block.displayMacros);if(entry.block.displaySource!==undefined||entry.block.displayMacros||role==='title')appendTex(raw,metadataValue(shown),0,entry.block.references);else raw.textContent=shown;}
      else {const raw=element('span','pending-source');entry.preview.append(raw);appendTex(raw,metadataValue(displayed(entry.block.displaySource,entry.block.source||text||'',entry.block.displayMacros)),0,entry.block.references);}
      return;
    }
    if(previousTranslation)entry.preview.append(element('span','fallback-label','上一版中文译文（本次重译失败）'));
    if(role==='localPreview'){
      entry.preview.append(element('span','fallback-label','未知环境 · 本地只读'),document.createTextNode(entry.block.presentation.text));
      return;
    }
    if(entry.block.kind==='recovery'){
      entry.preview.append(element('span','fallback-label',entry.block.reason||'文档结构异常 · 本地只读'));
      entry.preview.append(element('span','fallback-source',entry.block.source));
      return;
    }
    if (entry.block.kind==='math') {
      entry.preview.append(formulaNode({id:'display',kind:'math',text:entry.block.source,displayText:entry.block.displaySource},'math',entry,'display'));
      return;
    }
    if (!entry.block.editable && ['readonly','environment','structure'].includes(entry.block.kind) && text===entry.block.source) {
      const hint=element('span','protected-preview','锁定源码结构 · 已省略显示');
      hint.title='展开「显示英文源码」查看完整内容';
      entry.preview.append(hint);
      return;
    }
    // Tokens are structured host placeholders, never markup.
    if(text===entry.block.source&&(!entry.block.editable||role==='title'||entry.block.kind==='heading')){const view=displayed(entry.block.displaySource,text,entry.block.displayMacros);if(role==='title'||entry.block.kind==='heading'){appendTex(entry.preview,metadataValue(view),0,entry.block.references);return;}text=view;}
    const pattern = /\[\[LOCK_([^\]]+)\]\]/g;
    let offset = 0;
    for (const match of String(text).matchAll(pattern)) {
      appendReadingText(entry,String(text).slice(offset,match.index));
      const atom = byId.get(match[1]) || byId.get('LOCK_'+match[1]);
      entry.preview.append(atom?readingAtom(atom,entry):element('span','visual-note','〔受保护内容未能显示〕'));
      offset = match.index + match[0].length;
    }
    appendReadingText(entry,String(text).slice(offset));
    if (!text) entry.preview.textContent = entry.block.status === 'translating' ? '正在翻译…' : '暂无中文译文';
  }
  function renderLocks(entry) {
    const atoms = Array.isArray(entry.block.atoms) ? entry.block.atoms : [];
    const signature = JSON.stringify([atoms,entry.editing,entry.rawMode,entry.block.kind]);
    if (entry.renderedLocks === signature) return;
    entry.renderedLocks = signature;
    entry.locks.replaceChildren();
    const visibleAtoms=atoms.filter(a=>a.kind!=='comment'&&(entry.editing || !['structure','whitespace','readonly'].includes(a.kind)));
    entry.locks.hidden = !entry.editing || !entry.rawMode || !visibleAtoms.length;
    if (entry.locks.hidden) return;
    entry.locks.append(element('span','lock-title',entry.editing ? '锁定标记（不可移除或重排）：' : '锁定元素：'));
    for (const atom of visibleAtoms) {
      const chip = formulaNode(atom);
      if (entry.editing) chip.title = '[[LOCK_' + atom.id + ']] · ' + chip.title;
      entry.locks.append(chip);
    }
  }
  function renderProposal(entry) {
    const p = integrityConflict(entry.block)?undefined:entry.block.proposal;
    const local=entry.block.draftKind==='table'?tableDrafts.get(entry.key):entry.block.draftKind==='formula'?formulaDrafts.get(entry.key):drafts.get(entry.key);
    const localChanged=!!(local && (local.text!==entry.block.draft||(!['formula','table'].includes(entry.block.draftKind)&&!sameAtomEdits(local.atomEdits,entry.block.draftAtomEdits))));
    const signature = JSON.stringify([p,entry.block.status,localChanged]);
    if (entry.renderedProposal === signature) return;
    entry.renderedProposal = signature;
    entry.proposal.replaceChildren();
    entry.proposal.hidden = !p||entry.foreign;
    if (!p||entry.foreign) return;
    const operationType=p.operationType || entry.block.draftKind || 'revise';
    const structural=['insert','delete','formula','table'].includes(operationType);
    entry.proposal.append(element('h3','',operationType==='insert'?'新增英文段落 · 必须确认':operationType==='delete'?'删除整个英文段落 · 必须确认':operationType==='table'?'表格数据修改 · 必须确认':operationType==='formula'?'公式修改 · 必须确认':p.uncertain?'英文改动建议 · 需要检查':'英文改动建议'));
    if (p.summary) entry.proposal.append(element('p','proposal-summary',p.summary));
    const grid = element('div','proposal-grid');
    const before = element('div','before');
    before.append(element('span','','修改前'),element('pre','',stripTexComments(p.englishBefore)));
    const after = element('div','after');
    after.append(element('span','','修改后'),element('pre','',stripTexComments(p.englishAfter)));
    grid.append(before,after);
    entry.proposal.append(grid);
    const controls = element('div','proposal-controls');
    const confirm = button(operationType==='insert'?'确认新增英文段落':operationType==='delete'?'确认删除英文段落':operationType==='table'?'确认修改表格数据':operationType==='formula'?'确认修改公式':'确认写回英文', () => {
      const local = drafts.get(entry.key);
      acknowledgements.set(p.operationId,{key:entry.key,documentUri:entry.documentUri,blockId:entry.block.id,revision:structural?(entry.block.revision||(operationType==='table'?tableDrafts.get(entry.key)?.revision:operationType==='formula'?formulaDrafts.get(entry.key)?.revision:insertionDrafts.get(entry.key)?.revision)||-1):(local?.revision??entry.block.revision??-1),baseHash:entry.block.baseHash,kind:operationType,applied:false});
      persist();
      confirm.disabled = true;
      post('confirm',{documentUri:entry.documentUri,blockId:entry.block.id,operationId:p.operationId});
    },'应用安全校验后的局部英文修改',true);
    confirm.disabled = entry.block.status !== 'review' || localChanged;
    controls.append(confirm,button('重试生成',()=>post('retry',{documentUri:entry.documentUri,blockId:entry.block.id})),button('放弃草稿',()=>requestDiscard(entry)));
    entry.proposal.append(controls);
  }
  const statusText = {synced:'已同步',translating:'正在英译中',draft:'中文草稿',revising:'正在生成英文修订',
    review:'待确认写回',applying:'正在写回',conflict:'英文已修改 · 需解决冲突',failed:'翻译或修订失败',
    readonly:'只读保护',idle:'等待翻译',stale:'版本已变化 · 草稿仍保留',error:'操作错误'};
  function updateEntry(entry, block) {
    entry.block = block;entry.sourceUri=block.sourceUri||entry.documentUri;entry.foreign=entry.sourceUri!==entry.documentUri;entry.root.dataset.foreign=String(entry.foreign);
    if (Number.isSafeInteger(block.revision)) revisionClock=Math.max(revisionClock,block.revision);
    if (Number.isSafeInteger(block.lastAppliedRevision)) revisionClock=Math.max(revisionClock,block.lastAppliedRevision);
    if (block.draft===undefined && block.lastAppliedOperationId && Number.isSafeInteger(block.lastAppliedRevision)) {
      const d=drafts.get(entry.key), ins=insertionDrafts.get(entry.key), fx=formulaDrafts.get(entry.key),tbl=tableDrafts.get(entry.key);
      if(d?.revision===block.lastAppliedRevision){drafts.delete(entry.key);clearTimer(entry.key);persist();}
      if(ins?.revision===block.lastAppliedRevision){insertionDrafts.delete(entry.key);entry.insertionOpen=false;persist();}
      if(fx?.revision===block.lastAppliedRevision){formulaDrafts.delete(entry.key);entry.formulaOpen=false;entry.formulaTarget=null;persist();}
      if(tbl?.revision===block.lastAppliedRevision){tableDrafts.delete(entry.key);entry.tableOpen=false;entry.tableTarget=null;persist();}
      const durable=acknowledgements.get(block.lastAppliedOperationId);
      if(durable&&durable.documentUri===entry.documentUri&&durable.revision===block.lastAppliedRevision){const collection=durable.kind==='table'?tableDrafts:durable.kind==='formula'?formulaDrafts:durable.kind==='insert'||durable.kind==='delete'?insertionDrafts:drafts;const old=collection.get(durable.key);if(old?.revision===durable.revision){collection.delete(durable.key);clearTimer(durable.key);persist();}}
      if(acknowledgements.delete(block.lastAppliedOperationId))persist();
    }
    const wasSelected=entry.root.classList.contains('selected');
    entry.root.className = 'mirror-block ' + (['title','heading','caption','math','list','figure','table','algorithm'].includes(block.kind) ? block.kind : '');
    if(wasSelected)entry.root.classList.add('selected');
    const role=presentationRole(block);entry.root.dataset.presentation=role;
    const level=Number(block.presentation?.headingLevel??block.presentation?.level);entry.root.dataset.headingLevel=Number.isInteger(level)&&level>0?String(Math.min(level,6)):'1';
    entry.root.dataset.status = String(block.status || 'idle');
    entry.state.textContent = failed(entry)?failureStatus(entry):(statusText[block.status] || '等待同步');
    entry.state.dataset.level = ['conflict','draft','readonly','stale'].includes(block.status) ? 'alert'
      : ['failed','error'].includes(block.status) ? 'error' : block.status==='synced' ? 'success' : '';
    const local = drafts.get(entry.key);
    const currentHash = block.currentHash ?? block.baseHash;
    // Apply acknowledgements do not clear a newer edit. A matching successful
    // operation must also appear in a fresh authoritative snapshot.
    for (const [op,ack] of acknowledgements) {
      if (ack.key !== entry.key || !ack.applied) continue;
      const collection=ack.kind==='insert'?insertionDrafts:ack.kind==='table'?tableDrafts:ack.kind==='formula'?formulaDrafts:drafts;
      const d=collection.get(entry.key);
      if ((currentHash !== ack.baseHash || block.status === 'synced') && block.draft === undefined && !entry.composing) {
        if (d && d.revision === ack.revision) { collection.delete(entry.key); persist(); }
        if(ack.kind==='insert') entry.insertionOpen=false;
        if(ack.kind==='formula'){entry.formulaOpen=false;entry.formulaTarget=null;}
        if(ack.kind==='table'){entry.tableOpen=false;entry.tableTarget=null;}
        acknowledgements.delete(op);
        persist();
      }
    }
    const unsafe=integrityConflict(block);
    if(unsafe){
      // Preserve local input in its persisted collections, but never keep a
      // live editor attached to an unverified current source anchor.
      clearTimer(entry.key);entry.editing=false;entry.rawToggle.hidden=true;entry.textarea.hidden=true;entry.segmentEditor.hidden=true;entry.preview.hidden=false;
      entry.inlineOpen=false;entry.inlineId=null;entry.inlinePanel.hidden=true;
      entry.insertionOpen=false;entry.formulaOpen=false;entry.tableOpen=false;
    }
    const structural=['insert','delete','formula','table'].includes(block.draftKind);
    const displayText = unsafe?block.source:drafts.get(entry.key)?.text ?? (structural||typeof block.draftExplicitRichSource==='string'?undefined:block.draft) ?? block.chinese ?? '';
    const copies=[];
    const preserve=value=>{if(typeof value==='string'&&value&&!copies.includes(value))copies.push(value);};
    preserve(block.retainedAuthorText);
    preserve(block.draftExplicitRichSource);
    if(block.unverifiedDraft||block.clientIntegrityConflict){preserve(block.draft);for(const value of block.retainedChanges||[])preserve(value);}
    if(unsafe){for(const collection of [drafts,formulaDrafts,tableDrafts,insertionDrafts,inlinePending]){const record=collection.get(entry.key);preserve(record?.text);for(const edit of record?.atomEdits||[])preserve(edit.text);}}
    const copyText=copies.join('\n');
    const retained=!entry.foreign&&typeof copyText==='string'&&copyText.length>0;
    entry.retainedRich.hidden=!retained;entry.retainedText.textContent=retained?copyText:'';
    entry.retainedSummary.textContent=block.historicalAuthorConflict?'历史中文译文 · 保留供复制（不对应当前结构）':unsafe?'目标未核实 · 保留草稿或历史译文供复制':block.status==='conflict'?'英文结构草稿 · 冲突，保留供复制':'保留的英文结构草稿';
    if(translationFailed(entry)&&entry.editing&&!entry.composing){entry.editing=false;entry.textarea.hidden=true;entry.segmentEditor.hidden=true;entry.rawToggle.hidden=true;entry.preview.hidden=false;entry.editButton.textContent='编辑中文';}
    // Host may replace snapshots during a provider call. Never write a composing
    // or actively locally edited textarea, even if the new snapshot is stale.
    if (!entry.composing && entry.textarea.value !== displayText) {
      if (!entry.editing || !drafts.has(entry.key)) {
        entry.textarea.value = displayText;
        if (entry.editing) showEditSurface(entry,false);
      }
    }
    if(entry.editing&&!entry.composing&&!entry.inlineComposing&&!entry.rawMode){
      entry.segmentEditor.contentEditable=canEdit(entry)?'true':'false';
      if(entry.segmentSignature!==richSignature(entry)&&!entry.inlineOpen)buildRich(entry,false);
    }
    if(entry.inlineOpen)renderInlineEditor(entry);
    entry.textarea.readOnly = !canEdit(entry);
    
    entry.editButton.disabled = !canEdit(entry) && !entry.editing;
    entry.editButton.hidden = entry.foreign||isVisual(block)||(!block.editable && !entry.editing);
    entry.openSourceButton.hidden=!entry.foreign;
    entry.retryButton.hidden = !['failed','error','conflict','stale'].includes(block.status)&&!(block.status==='draft'&&block.draft!==undefined);
    entry.retryButton.textContent=translationFailed(entry)&&!isVisual(block)?'重试翻译':block.draftKind==='insert'?'重试新增':block.draftKind==='delete'?'重试删除':block.draftKind==='table'?'重试表格校验':block.draftKind==='formula'?'重试公式校验':failed(entry)?'重试英文修订':block.status==='draft'?'生成英文建议':'重试';
    entry.failureSettings.hidden=entry.foreign||!failed(entry)||isVisual(block);
    if(unsafe||entry.foreign||isVisual(block)&&block.draftKind!=='table')entry.retryButton.hidden=true;
    entry.discardButton.hidden = entry.foreign||(!drafts.has(entry.key) && block.draft === undefined);
    entry.insertButton.hidden=entry.foreign||isVisual(block)||!block.canInsert; entry.deleteButton.hidden=entry.foreign||isVisual(block)||!block.canDelete;
    entry.retranslateButton.textContent=block.historicalAuthorConflict?'仅重译本段':'重译';
    entry.retranslateButton.hidden=block.historicalAuthorConflict?entry.foreign||!!block.unverifiedDraft:entry.foreign||unsafe||isVisual(block)||!block.editable||isStructuralBlock(block)||metadataRoles.has(presentationRole(block));
    if(unsafe){entry.insertButton.hidden=true;entry.deleteButton.hidden=true;entry.failureSettings.hidden=true;entry.editButton.hidden=true;if(block.historicalAuthorConflict&&!block.unverifiedDraft)entry.discardButton.hidden=true;}
    const blockBusy=block.draft!==undefined||drafts.has(entry.key)||formulaDrafts.has(entry.key)||entry.formulaOpen||!!block.proposal||block.translationReady===false||['applying','revising','translating','idle','conflict','failed','error'].includes(block.status);
    entry.insertButton.disabled=blockBusy||entry.editing; entry.deleteButton.disabled=blockBusy||entry.editing||entry.insertionOpen;
    if(!entry.foreign){updateInsertion(entry);renderFormulaEditor(entry);renderTableEditor(entry);}else{entry.insertion.hidden=true;entry.formulaPanel.hidden=true;entry.tablePanel.hidden=true;entry.inlinePanel.hidden=true;}
    entry.reason.hidden = !block.reason && !failed(entry);
    entry.reason.classList.toggle('failure-reason',failed(entry));
    entry.reason.textContent = failed(entry)?'失败原因：'+(block.reason||'请检查接口设置后重试；没有自动覆盖英文原文。'):(block.reason||'');
    entry.source.hidden = !sourceVisible;
    entry.source.textContent = stripTexComments(block.source);
    if(isVisual(block)){entry.preview.hidden=true;entry.visual.hidden=false;renderVisual(entry);}else{entry.visual.hidden=true;if(!entry.editing)entry.preview.hidden=false;renderPreview(entry,displayText);}
    refreshEnglish(entry);
    renderLocks(entry);
    renderProposal(entry);
    if(!entry.foreign&&!entry.inlineRestored&&inlinePending.has(entry.key)&&canEdit(entry)){entry.inlineRestored=true;queueMicrotask(()=>{const p=inlinePending.get(entry.key);if(p&&entry.root.isConnected&&inlineTarget(entry,p.id)){if(!entry.editing)setEditing(entry,true);openInlineEditor(entry,p.id);}});}
    updateLocalStatus(entry);
    applyReadingMode(entry);
  }
  function onlyLayoutCommands(value){
    let text=stripTexComments(value).trim();
    const controls=new Set(['hypersetup','setlength','addtolength','captionsetup','begingroup','endgroup','footnotesize','scriptsize','small','large','Large','normalsize','tiny','centering','raggedright','raggedleft','noindent','vspace','hspace','newpage','clearpage','onecolumn','twocolumn','appendix','maketitle','balance','FloatBarrier','setcounter','addtocounter','pagestyle','thispagestyle']);
    if(!text)return false;
    while(text){
      const match=text.match(/^\\([A-Za-z@]+)\*?\s*/);
      if(!match||!controls.has(match[1]))return false;
      text=text.slice(match[0].length).trimStart();
      while(text[0]==='{'||text[0]==='['){
        const open=text[0],close=open==='{'?'}':']';let n=1,i=1;
        for(;i<text.length;i++){if(text[i]==='\\'){i++;continue;}if(text[i]===open)n++;else if(text[i]===close&&!--n)break;}
        if(n!==0)return false;text=text.slice(i+1).trimStart();
      }
    }
    return true;
  }
  function isStructuralBlock(b) {
    if(isVisual(b))return false;
    const role=presentationRole(b);
    if(metadataRoles.has(role)||role==='title'||sectionLabels[role]||role==='appendix')return false;
    if(role==='localPreview')return false;
    if(role==='structure'||b.kind==='structure'||b.kind==='comment')return true;
    const source=stripTexComments(b.source).trim();
    if(onlyLayoutCommands(source))return true;
    if(/^(?:\\(?:label|index|bibliographystyle|bibliography|pagestyle|thispagestyle)\{[^}]*\}\s*|\\(?:appendix|onecolumn|twocolumn|clearpage|newpage|maketitle|tableofcontents|printbibliography)\*?\s*|\\(?:begin|end)\{(?:document|frontmatter|abstract|keyword|keywords|highlights)\}\s*)+$/.test(source))return true;
    if(b.editable||['math','caption','title','heading','list'].includes(b.kind))return false;
    if(['readonly','environment'].includes(b.kind))return true;
    return false;
  }
  function applyReadingMode(entry){
    const b=entry.block;
    if(!b)return;
    const draft=hasDraft(entry)||insertionDrafts.has(entry.key)||formulaDrafts.has(entry.key);
    const interacting=entry.editing||entry.insertionOpen||entry.formulaOpen||entry.tableOpen||entry.inlineOpen;
    const calm=['synced','readonly','idle','translating'].includes(b.status)&&!draft&&!interacting;
    entry.root.dataset.calm=String(calm);entry.root.dataset.interacting=String(!!interacting);
    entry.root.dataset.structure=String(isStructuralBlock(b));
    entry.root.dataset.recovery=String(b.kind==='recovery');
    entry.root.dataset.integrityConflict=String(integrityConflict(b));
    const pureComment=b.kind==='comment'||(!isVisual(b)&&!b.editable&&!stripTexComments(b.source).trim()&&(String(b.source||'').trim()!==''||(b.atoms||[]).some(a=>a.kind==='comment')||['readonly','environment'].includes(b.kind)));
    entry.root.hidden=!integrityConflict(b)&&((pureComment&&!draft&&!interacting)||(emptyReadingBlock(b)&&!draft&&!interacting&&!failed(entry))||isStructuralBlock(b)&&!diagnosticsVisible&&!sourceVisible&&!draft&&!failed(entry)&&!interacting);
    entry.state.hidden=!integrityConflict(b)&&(calm||(!draft&&!interacting&&['idle','translating'].includes(b.status)))&&!diagnosticsVisible;
    entry.reason.hidden=!((diagnosticsVisible&&b.reason)||failed(entry)||(['conflict','stale'].includes(b.status)&&b.reason));
    entry.source.hidden=!sourceVisible;
    if(!entry.editing)entry.editButton.disabled=!canEdit(entry);
    entry.insertButton.disabled=structuralBusy(entry)||entry.insertionOpen;
    entry.deleteButton.disabled=structuralBusy(entry)||entry.insertionOpen||insertionDrafts.has(entry.key);
    entry.retranslateButton.disabled=entry.block.historicalAuthorConflict?!canRetranslateHistorical(entry):!canRetranslate(entry);
    if(insertionDrafts.has(entry.key)&&b.draftKind!=='insert'&&!failed(entry)){entry.state.textContent='新增段落草稿 · 未写回';entry.state.dataset.level='alert';entry.state.hidden=false;}
    if(formulaDrafts.has(entry.key)&&b.draftKind!=='formula'&&!failed(entry)){entry.state.textContent='公式修改草稿 · 未写回';entry.state.dataset.level='alert';entry.state.hidden=false;}
    if(tableDrafts.has(entry.key)&&b.draftKind!=='table'&&!failed(entry)){entry.state.textContent='表格数据草稿 · 未写回';entry.state.dataset.level='alert';entry.state.hidden=false;}
    if(entry.formulaOpen||entry.tableOpen){entry.editButton.disabled=true;entry.insertButton.disabled=true;entry.deleteButton.disabled=true;}
  }
    function anyComposing() { return Array.from(nodes.values()).some(n=>n.composing||n.insertionComposing||n.formulaComposing||n.tableComposing||n.inlineComposing); }
  function renderOrphans(uri, knownIds) {
    const container = $('orphan-drafts');
    container.replaceChildren();
    const orphans = [...drafts.values(),...insertionDrafts.values(),...formulaDrafts.values(),...tableDrafts.values(),...Array.from(inlinePending.values(),d=>({...d,unstagedInline:true}))].filter(d=>d.documentUri===uri && !knownIds.has(d.blockId));
    container.hidden = !orphans.length;
    if (!orphans.length) return;
    container.append(element('h2','','未匹配的中文草稿'));
    container.append(element('p','','对应英文段落可能已移动或删除。草稿保留在本窗口，不能自动写入其他段落。'));
    for (const d of orphans) {
      const panel = element('div','orphan-draft');
      const visibleDraft=d.unstagedInline?d.text:d.tableId||d.formulaId?stripTexComments(d.text):String(d.text).replace(/\[\[LOCK_[^\]]+\]\]/g,'');
      if(d.unstagedInline)panel.append(element('p','proposal-summary','未暂存的原位修改 · '+d.id));
      panel.append(element('pre','',visibleDraft));
      panel.append(button('复制草稿',()=> copyText(visibleDraft)),button('放弃草稿',()=>{
        if(d.unstagedInline){inlinePending.delete(keyOf(d.documentUri,d.blockId));persist();renderOrphans(uri,knownIds);return;}
        if(d.tableId&&tableDrafts.get(keyOf(d.documentUri,d.blockId))?.revision===d.revision){tableDrafts.delete(keyOf(d.documentUri,d.blockId));persist();renderOrphans(uri,knownIds);}
        post('discard',{documentUri:d.documentUri,blockId:d.blockId});
      }));
      container.append(panel);
    }
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); showNotice('草稿已复制'); }
    catch { showNotice('无法自动复制，请选择草稿文字后按 Ctrl+C。'); }
  }
  function renderTranslationProgress(value){
    if(progressTimer!==null){clearTimeout(progressTimer);progressTimer=null;}
    const label=$('translation-progress');
    const count=x=>typeof x==='number'&&Number.isFinite(x)?Math.max(0,Math.floor(x)):null;
    if(!value||count(value.configured)===null||count(value.effective)===null||count(value.active)===null||count(value.queued)===null){
      label.hidden=true;label.textContent='';label.title='';return;
    }
    const configured=count(value.configured),effective=count(value.effective),active=count(value.active),queued=count(value.queued),globalActive=count(value.globalActive);
    const remaining=Number.isFinite(value.cooldownUntil)?Math.max(0,Math.ceil((value.cooldownUntil-Date.now())/1000)):0;
    const text='翻译 '+active+'/'+effective+' 路 · 等待 '+queued+(remaining?' · 限流冷却 '+remaining+'s':'');
    label.hidden=false;label.textContent=text;
    label.dataset.cooldown=String(remaining>0);
    label.title='全局配置上限 '+configured+' 路；当前有效上限 '+effective+' 路；当前镜像在途 '+active+'，排队 '+queued+(globalActive===null?'':'；所有窗口在途 '+globalActive)+'。缓存命中不占请求；降限不取消已发出的请求。';
    if(remaining)progressTimer=setTimeout(()=>renderTranslationProgress(value),Math.min(1000,Math.max(100,value.cooldownUntil-Date.now())));
  }
  function renderSnapshot(msg) {
    const uri = typeof msg.documentUri === 'string' ? msg.documentUri : typeof msg.uri === 'string' ? msg.uri : '';
    if (!uri || !Array.isArray(msg.blocks)) return;
    if (typeof msg.sessionEpoch==='string' && sessionEpoch!==msg.sessionEpoch) { versions.clear(); sessionEpoch=msg.sessionEpoch; }
    const lastVersion = versions.get(uri);
    if (Number.isFinite(msg.version) && Number.isFinite(lastVersion) && msg.version < lastVersion) return;
    // A source-side navigation could remove an active IME editor. Wait for its
    // committed draft before accepting the latest available snapshot.
    if (anyComposing()) {
      const d=deferredSnapshot; const same=d && (d.documentUri||d.uri)===uri;
      if (!same || !Number.isFinite(d.version) || !Number.isFinite(msg.version) || msg.version>=d.version) deferredSnapshot = msg;
      return;
    }
    if (Number.isFinite(msg.version)) versions.set(uri,msg.version);
    closeTranslationMenu();
    msg={...msg,blocks:msg.blocks.map(b=>verifyMirrorBlock(b,uri))};
    const oldUri=snapshot?.documentUri;
    snapshot = {...msg,documentUri:uri};
    if(oldUri!==uri){selectedResearchId='';outlineSignature='';lastViewport='';visibleKeys.clear();if(CSS.highlights)CSS.highlights.delete('research-source-match');}
    document.body.dataset.largeDocument=String(msg.blocks.length>100);
    renderTranslationProgress(msg.translationProgress);
    $('document-name').textContent = decodeFileName(uri);
    $('document-name').title = uri;
    $('mode').value = msg.mode === 'auto' ? 'auto' : 'confirm';
    $('provider-label').textContent = msg.providerMode === 'mock' ? 'Mock · 本地模拟' : msg.providerMode ? 'API · ' + msg.providerMode : '';
    const pendingCount=msg.blocks.filter(b=>b.status==='translating'||b.status==='idle').length;
    $('document-status').textContent = msg.dirty ? '英文缓冲区有未保存内容' : pendingCount?'正在同步译文 · '+pendingCount+' 段待处理':'英文与中文镜像已连接';
    const visibleCount=msg.blocks.filter(b=>!isStructuralBlock(b)&&!emptyReadingBlock(b)).length;
    $('block-count').textContent = diagnosticsVisible?msg.blocks.length+' 个内容块':visibleCount+' 个正文块';
    updateFiles(msg.projectFiles,uri);
    $('welcome').hidden = msg.blocks.length > 0;
    const container = $('blocks');
    const ids = new Set();
    const retain = new Set();
    let position = container.firstChild;
    for (const block of msg.blocks) {
      if (!block || typeof block.id !== 'string' || ids.has(block.id)) continue;
      ids.add(block.id);
      const key = keyOf(uri,block.id);
      retain.add(key);
      let entry = nodes.get(key);
      if (!entry) { entry = createEntry(uri,block.id); nodes.set(key,entry); visibleObserver?.observe(entry.root); }
      updateEntry(entry,block);
      // Move only when order really changes, so the focused native textarea
      // remains attached during routine updates and preserves IME/cursor.
      if (entry.root !== position) container.insertBefore(entry.root, position);
      position = entry.root.nextSibling;
    }
    for (const [key,node] of nodes) if (!retain.has(key)) {
      if (node.editing) capture(node,true);
      node.root.remove();
      nodes.delete(key);
    }
    for(const [id,ack] of acknowledgements){if(ack.applied&&ack.documentUri===uri&&!retain.has(ack.key)&&['revise','insert','delete','formula','table'].includes(ack.kind)){const collection=ack.kind==='revise'?drafts:ack.kind==='table'?tableDrafts:ack.kind==='formula'?formulaDrafts:insertionDrafts;const d=collection.get(ack.key);if(d?.revision===ack.revision)collection.delete(ack.key);acknowledgements.delete(id);persist();}}
    updatePresentationLabels();
    refreshResearchWorkspace();scheduleViewport();
    renderOrphans(uri,ids);
    if (msg.notice) showNotice(msg.notice);else showNotice('');
    const h=$('history-list'); if(h && Array.isArray(msg.history)) {h.replaceChildren(); if(!msg.history.length) h.append(element('li','','尚无写回记录')); for(const item of [...msg.history].reverse()) h.append(element('li','',new Date(item.at).toLocaleString()+' · '+(item.status || '')+' · '+(item.summary || decodeFileName(item.uri||''))));}
    if (msg.selectedBlockId) selectEntry(msg.selectedBlockId,false);
  }
  function decodeFileName(uri) {
    try { return decodeURIComponent(uri).split(/[\\/]/).pop() || uri; } catch { return uri; }
  }
  function updateFiles(files, uri) {
    const select = $('project-files');
    $('file-control').hidden = !Array.isArray(files) || files.length < 2;
    if (!Array.isArray(files)) return;
    const signature = JSON.stringify(files);
    if (select.dataset.signature !== signature) {
      select.replaceChildren();
      for (const file of files) {
        if (typeof file.uri !== 'string') continue;
        const option = element('option','',file.label || decodeFileName(file.uri));
        option.value = file.uri;
        select.append(option);
      }
      select.dataset.signature = signature;
    }
    select.value = uri;const index=Array.from(select.options).findIndex(o=>o.value===uri);$('previous-file').disabled=index<=0;$('next-file').disabled=index<0||index>=select.options.length-1;
  }
  function selectEntry(id, scroll) {
    if (!snapshot) return;
    for (const node of nodes.values()) node.root.classList.toggle('selected',node.block.id===id);
    const entry = nodes.get(keyOf(snapshot.documentUri,id));
    setResearchSelection(id);if(entry&&scroll)expandForEntry(entry);
    if (entry && scroll && !entry.root.hidden) {
      refreshEnglish(entry,true);
      if(snapshot.blocks.length>100){
        // Intrinsic offscreen block estimates shrink as content is realized.
        // An instant bounded correction keeps the selected chapter under the
        // sticky header rather than overshooting during a smooth animation.
        const place=()=>{if(!entry.root.isConnected||selectedResearchId!==id)return;const header=document.querySelector('.studio-header')?.getBoundingClientRect().bottom||0;const rect=entry.root.getBoundingClientRect();window.scrollTo({top:Math.max(0,scrollY+rect.top-header-12),behavior:'instant'});scheduleViewport();};
        place();requestAnimationFrame(()=>{place();requestAnimationFrame(place);});
        setTimeout(()=>{const r=entry.root.getBoundingClientRect(),h=document.querySelector('.studio-header')?.getBoundingClientRect().bottom||0;if(r.bottom<h||r.top>innerHeight)place();},220);
      }else entry.root.scrollIntoView({block:'nearest',behavior:'smooth'});
    }
  }
  function showNotice(text) {
    const value=String(text||'');
    const serious=/失败|冲突|拒绝|警告|无法|错误|未能|禁止|缺少|翻译暂停|磁盘文件已删除|磁盘文件不可读|HTTP\s+[45]\d\d/.test(value);
    $('notice').textContent=serious?value:'';
    $('notice').hidden=!serious;
    if(!serious&&value){$('document-status').textContent=/已安全回写|写回成功/.test(value)?'英文已修改 · Ctrl+S 保存':value.length>54?'状态已更新':value;$('document-status').title=value;}
  }
  function handleAck(msg) {
    const uri = msg.documentUri || snapshot?.documentUri;
    const key = msg.blockId && uri ? keyOf(uri,msg.blockId) : '';
    const node = nodes.get(key);
    if (msg.status === 'discarded' && key) {
      const collection=node?.discardKind==='insert'?insertionDrafts:node?.discardKind==='table'?tableDrafts:node?.discardKind==='formula'?formulaDrafts:drafts;
      const draft=collection.get(key);
      // Explicit discard applies to the requested draft, not subsequent typing.
      if (!node || !draft || node.discardRequest === draft.revision) {
        if(node?.discardKind==='insert'){insertionDrafts.delete(key);node.insertionOpen=false;}else if(node?.discardKind==='table'){tableDrafts.delete(key);node.tableOpen=false;node.tableTarget=null;node.tablePanel.hidden=true;}else if(node?.discardKind==='formula'){formulaDrafts.delete(key);node.formulaOpen=false;node.formulaTarget=null;node.formulaPanel.hidden=true;}else drafts.delete(key); clearTimer(key); persist();
        if (node) {
          node.textarea.value = node.block.chinese || '';
          node.discardRequest = undefined; node.discardKind=undefined;
          renderPreview(node,node.textarea.value);if(node.editing&&!node.rawMode)buildRich(node,false,true);
        }
      }
    } else if (msg.status === 'applied') {
      const ack = acknowledgements.get(msg.operationId);
      if (ack) { ack.applied=true; persist(); }
      else if (key) {
        // Automatic mode may apply a transaction without a confirm button.
        // If host snapshot already reflects it, cleanup only identical draft.
        const d=drafts.get(key);
        if (d && msg.revision === d.revision) { acknowledgements.set(msg.operationId,{key,documentUri:uri,blockId:msg.blockId,revision:d.revision,baseHash:d.baseHash,kind:'revise',applied:true}); persist(); }
      }
      if (node && node.block.status==='synced' && node.block.draft===undefined) updateEntry(node,node.block);
    } else if (msg.status === 'failed' || msg.status === 'conflict') {
      acknowledgements.delete(msg.operationId);
      persist();
      if (node) { node.renderedProposal=null; renderProposal(node); }
    }
    if (msg.text) showNotice(msg.text);
    if (snapshot) renderOrphans(snapshot.documentUri,new Set(snapshot.blocks.map(b=>b.id)));
  }

  // Only visible reading text participates in localized retranslation. A
  // selected range may include protected material; exclude those blocks rather
  // than treating its raw text as an instruction for the host/provider.
  function canRetranslate(entry) {
    const b=entry?.block;
    return !!(!entry?.foreign&&b?.editable && !integrityConflict(b) && !isVisual(b) && !isStructuralBlock(b) && !emptyReadingBlock(b) && b.kind!=='math' && b.kind!=='readonly' &&
      !entry.root.hidden && !entry.preview.hidden && !entry.editing && !entry.insertionOpen && !entry.formulaOpen &&
      !hasDraft(entry) && !insertionDrafts.has(entry.key) && !formulaDrafts.has(entry.key) &&
      !['readonly','conflict','stale','draft','review','applying','revising','translating'].includes(b.status) &&
      typeof (b.currentHash??b.baseHash)==='string');
  }
  function canRetranslateHistorical(entry){
    const b=entry?.block;
    return !!(!entry?.foreign&&b?.historicalAuthorConflict&&!b.unverifiedDraft&&!b.clientIntegrityConflict&&!isVisual(b)&&!hasDraft(entry)&&!insertionDrafts.has(entry.key)&&!inlinePending.has(entry.key)&&['conflict','failed','error'].includes(b.status)&&typeof (b.currentHash??b.baseHash)==='string');
  }
  function translationTargets(entries) {
    return entries.filter(canRetranslate).map(entry=>({blockId:entry.block.id,baseHash:entry.block.currentHash??entry.block.baseHash}));
  }
  function requestRetranslation(uri,targets) {
    if(!targets.length || snapshot?.documentUri!==uri)return;
    // Revalidate the complete request rather than silently retargeting a menu
    // after a snapshot/draft/selection change.
    if(targets.some(t=>{
      const entry=nodes.get(keyOf(uri,t.blockId));
      return !canRetranslate(entry)||(entry.block.currentHash??entry.block.baseHash)!==t.baseHash;
    })){showNotice('所选段落已变化或存在草稿，无法重新翻译。请重新选择。');return;}
    post('retranslateBlocks',{documentUri:uri,blocks:targets});
  }
  const translationMenu=element('div','translation-menu');
  translationMenu.id='translation-menu';
  translationMenu.setAttribute('role','menu');
  translationMenu.setAttribute('aria-label','正文操作');
  translationMenu.hidden=true;
  document.body.append(translationMenu);
  let menuAnchor=null;
  function closeTranslationMenu(restoreFocus=false){
    if(translationMenu.hidden)return;
    translationMenu.hidden=true;
    const anchor=menuAnchor;
    menuAnchor=null;
    if(restoreFocus&&anchor?.isConnected)anchor.focus({preventScroll:true});
  }
  function readingEntries(){
    if(!snapshot)return [];
    return snapshot.blocks.map(b=>nodes.get(keyOf(snapshot.documentUri,b.id)))
      .filter(e=>isEntryVisible(e)&&!e.preview.hidden);
  }

  function selectedNodePart(range,node,whole=false){
    try{
      if(!range.intersectsNode(node))return null;
      const bounds=document.createRange();
      if(whole&&node.parentNode)bounds.selectNode(node);else bounds.selectNodeContents(node);
      const part=range.cloneRange();
      if(part.compareBoundaryPoints(Range.START_TO_START,bounds)<0)part.setStart(bounds.startContainer,bounds.startOffset);
      if(part.compareBoundaryPoints(Range.END_TO_END,bounds)>0)part.setEnd(bounds.endContainer,bounds.endOffset);
      return part.collapsed?null:part;
    }catch{return null;}
  }
  function readableSelectionText(node,range){
    if(node.nodeType===Node.TEXT_NODE){
      const part=selectedNodePart(range,node);
      return part?part.toString():'';
    }
    if(node.nodeType!==Node.ELEMENT_NODE)return '';
    const el=node;
    if(el.hidden||el.matches('button,input,textarea,select,.block-meta,.block-tools,.source-text,.proposal,.formula-panel,.table-panel,.insertion-panel,.segment-editor,.figure-origin,.fallback-label,.visual-note')||!selectedNodePart(range,el,true))return '';
    // A rendered SVG holds paths rather than selectable characters. Treat the
    // outer formula as an atomic TeX text segment, never copy hidden SVG nodes.
    if(Object.hasOwn(el.dataset,'copyText'))return selectedNodePart(range,el)?el.dataset.copyText:'';
    if(el.tagName==='BR')return '\n';
    if(el.tagName==='IMG'||el.tagName==='SVG'||el.tagName==='MJX-CONTAINER')return '';
    if(el.classList.contains('algorithm-line-number')){const t=Array.from(el.childNodes,n=>readableSelectionText(n,range)).join('');return t?t+' ':'';}
    if(el.tagName==='TR'){
      const cells=Array.from(el.children).filter(c=>/^(TD|TH)$/.test(c.tagName)&&selectedNodePart(range,c,true));
      return cells.length?cells.map(c=>Array.from(c.childNodes,n=>readableSelectionText(n,range)).join('').trim()).join('\t')+'\n':'';
    }
    let text=Array.from(el.childNodes,n=>readableSelectionText(n,range)).join('');
    if(!text)return '';
    if(el.classList.contains('algorithm-line'))text='  '.repeat(Math.min(12,Number(el.dataset.indent)||0))+text;
    if(/^(DIV|SECTION|FIGURE|P|H[1-6]|LI|TABLE|TBODY|THEAD|TFOOT)$/.test(el.tagName)&&!text.endsWith('\n'))text+='\n';
    return text;
  }
  function readableSurfaces(){
    const surfaces=[];
    if(!snapshot)return surfaces;
    for(const block of snapshot.blocks){
      const entry=nodes.get(keyOf(snapshot.documentUri,block.id));
      if(!isEntryVisible(entry)||isStructuralBlock(block))continue;
      if(readingLayout!=='zh'&&!entry.englishPane.hidden&&!entry.englishSignature)refreshEnglish(entry,true);
      for(const node of [entry.presentationLabel,entry.preview,entry.englishPane,entry.visual])if(node&&!node.hidden)surfaces.push(node);
    }
    return surfaces;
  }
  function copyReadingRanges(ranges,surfaces=readableSurfaces()){
    const pieces=[];
    for(const node of surfaces){
      const text=ranges.map(r=>readableSelectionText(node,r)).join('').replace(/^\n+|\n+$/g,'');
      if(text.trim())pieces.push(text);
    }
    return pieces.join('\n\n');
  }
  document.addEventListener('copy',event=>{
    // Native input, textarea, formula/table edits and diagnostic-only selections
    // retain their ordinary clipboard behavior.
    const focused=document.activeElement;
    if(focused?.closest('textarea,input,[contenteditable]:not([contenteditable="false"])'))return;
    const selection=window.getSelection();
    if(!event.clipboardData||!selection||selection.isCollapsed)return;
    const ranges=Array.from({length:selection.rangeCount},(_,i)=>selection.getRangeAt(i).cloneRange());
    const text=copyReadingRanges(ranges);
    if(!text)return;
    event.clipboardData.setData('text/plain',text);event.preventDefault();
  });

  function readingIntersection(range,preview){
    if(!range.intersectsNode(preview))return null;
    const bounds=document.createRange();bounds.selectNodeContents(preview);
    const part=range.cloneRange();
    if(part.compareBoundaryPoints(Range.START_TO_START,bounds)<0)part.setStart(bounds.startContainer,bounds.startOffset);
    if(part.compareBoundaryPoints(Range.END_TO_END,bounds)>0)part.setEnd(bounds.endContainer,bounds.endOffset);
    return !part.collapsed?part:null;
  }
  function rangeHasReadingText(range,preview){const part=readingIntersection(range,preview);return !!part&&(!!part.toString().trim()||!!part.cloneContents().querySelector('svg'));}
  function openTranslationMenu(event){
    const target=event.target instanceof Element?event.target:null;
    if(!target||target.closest('textarea,input,select,button,[contenteditable]:not([contenteditable="false"]),.formula-panel,.table-panel,.segment-editor,.insertion-panel,.inline-atom-editor'))return;
    const preview=target.closest('.zh-text');
    const entries=readingEntries();
    const clicked=entries.find(e=>e.preview===preview);
    if(!clicked)return;
    const selection=window.getSelection();
    const ranges=selection&&!selection.isCollapsed?Array.from({length:selection.rangeCount},(_,i)=>selection.getRangeAt(i).cloneRange()):[];
    const selected=entries.filter(e=>ranges.some(r=>rangeHasReadingText(r,e.preview)));
    const useSelection=selected.includes(clicked);
    const chosen=useSelection?selected:[clicked];
    const targets=translationTargets(chosen), uri=snapshot.documentUri;
    const single=document.createRange();single.selectNodeContents(clicked.preview);
    const copyValue=useSelection?copyReadingRanges(ranges):copyReadingRanges([single],[clicked.preview]);
    if(!targets.length&&!copyValue)return;
    event.preventDefault();
    closeTranslationMenu();
    menuAnchor=clicked.preview;
    translationMenu.replaceChildren();
    const translate=button('重新翻译所选 '+targets.length+' 段',()=>{
      closeTranslationMenu(true);requestRetranslation(uri,targets);
    });
    translate.setAttribute('role','menuitem');translate.disabled=!targets.length;
    if(!targets.length)translate.title='公式、只读内容、草稿或冲突不能重新翻译';
    const copy=button('复制',async()=>{
      closeTranslationMenu(true);
      try {await navigator.clipboard.writeText(copyValue);}
      catch {
        // Clipboard API may be unavailable in a Webview. Select a temporary
        // local textarea for the ordinary native copy command, then restore.
        const field=element('textarea','clipboard-copy');field.value=copyValue;document.body.append(field);field.select();
        let copied=false;try{copied=document.execCommand('copy');}catch{}field.remove();
        clicked.preview.focus({preventScroll:true});
        if(useSelection&&selection){selection.removeAllRanges();for(const r of ranges)selection.addRange(r);}
        if(!copied)showNotice('无法自动复制，请选择文本后按 Ctrl+C。');
      }
    });
    copy.setAttribute('role','menuitem');copy.disabled=!copyValue;
    translationMenu.append(translate,copy);
    const mathTarget=target.closest('.math'),refTarget=target.closest('.reference-marker');
    if(mathTarget){const atomId=mathTarget.dataset.formulaId||target.closest('[data-inline-target]')?.dataset.inlineTarget||(clicked.block.kind==='math'?'display':undefined);const check=button('检查此公式',()=>{closeTranslationMenu(true);researchAction('formula',{blockId:clicked.block.id,...(atomId?{atomId}:{})},clicked);});check.setAttribute('role','menuitem');translationMenu.append(check);}
    if(refTarget){const key=refTarget.dataset.referenceKey;const ref=button('查找此引用',()=>{closeTranslationMenu(true);researchAction('references',{blockId:clicked.block.id,...(key?{key}:{})},clicked);});ref.setAttribute('role','menuitem');translationMenu.append(ref);}
    if(chosen.length>targets.length)translationMenu.append(element('div','translation-menu-note','已排除 '+(chosen.length-targets.length)+' 个受保护内容块'));
    translationMenu.hidden=false;
    const rect=clicked.preview.getBoundingClientRect();
    const x=event.type==='keydown'?rect.left:event.clientX;
    const y=event.type==='keydown'?rect.bottom:event.clientY;
    translationMenu.style.left=Math.max(4,Math.min(x,window.innerWidth-translationMenu.offsetWidth-4))+'px';
    translationMenu.style.top=Math.max(4,Math.min(y,window.innerHeight-translationMenu.offsetHeight-4))+'px';
    (targets.length?translate:copy).focus({preventScroll:true});
  }
  document.addEventListener('contextmenu',openTranslationMenu);
  document.addEventListener('pointerdown',e=>{if(!translationMenu.contains(e.target))closeTranslationMenu();});
  document.addEventListener('keydown',e=>{
    if(!translationMenu.hidden){
      if(e.key==='Escape'){e.preventDefault();closeTranslationMenu(true);return;}
      if(['ArrowUp','ArrowDown','Home','End'].includes(e.key)){
        e.preventDefault();const items=Array.from(translationMenu.querySelectorAll('button:not(:disabled)'));
        const i=items.indexOf(document.activeElement);
        const next=e.key==='Home'?0:e.key==='End'?items.length-1:(i+(e.key==='ArrowUp'?-1:1)+items.length)%items.length;
        items[next]?.focus();return;
      }
      if(e.key==='Tab'){closeTranslationMenu();return;}
    }
    if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10'))openTranslationMenu(e);
  });
  window.addEventListener('blur',()=>closeTranslationMenu());
  window.addEventListener('resize',()=>closeTranslationMenu());


  const actionNames={project:'项目阅读',annotate:'保存批注',annotationDelete:'删除批注',merge:'合并冲突',history:'写回历史',historyRestore:'恢复历史版本',polish:'学术润色',glossary:'保存术语',glossaryDelete:'删除术语',consistency:'一致性检查',latexCheck:'LaTeX 检查',references:'引用检查',formula:'公式检查',richEdit:'英文结构富编辑',versions:'版本',compareVersions:'版本对比',memoryExport:'导出翻译记忆',memoryImport:'导入翻译记忆',offline:'离线模式',export:'导出文档',usage:'用量统计',navigate:'定位结果',revealText:'精确定位'};
  const pendingActions=new Map();
  function isEntryVisible(entry){return !!(entry&&!entry.root.hidden&&entry.root.dataset.outlineCollapsed!=='true');}
  function researchAction(action,payload={},entry){
    if(!snapshot||!Object.hasOwn(actionNames,action))return;
    const context=entry?.sourceUri||snapshot.documentUri;
    const message={type:'researchAction',action,documentUri:context,...payload};
    // Only host-issued result IDs are sent for cross-file navigation. All other
    // writes carry the selected current source block and its current raw hash.
    pendingActions.set(action,{payload,selection:entry?.block?.id,documentUri:context});
    vscode.postMessage(message);
  }
  function selectedResearchEntry(){return snapshot&&selectedResearchId?nodes.get(keyOf(snapshot.documentUri,selectedResearchId)):null;}
  function shortLabel(b,entry){
    const raw=String(entry?.preview?.textContent||(b.editable&&b.chinese!==b.source?b.chinese:'')||stripTexComments(b.presentation?.text||b.displaySource||b.source||'')).replace(/\[\[LOCK_[^\]]+\]\]/g,'').replace(/\s+/g,' ').trim();
    const label=raw||({figure:'插图',table:'表格',algorithm:'算法',math:'公式'})[b.kind]||'正文';
    return label.length>75?label.slice(0,72)+'…':label;
  }
  function setResearchSelection(id){
    if(!snapshot||typeof id!=='string'||!nodes.has(keyOf(snapshot.documentUri,id)))return;
    const old=selectedResearchId;selectedResearchId=id;
    for(const e of nodes.values())e.root.classList.toggle('selected',e.block?.id===id);
    if(old!==id){const selected=selectedResearchEntry();$('annotation-text').value=selected?noteDrafts.get(keyOf(selected.sourceUri||selected.documentUri,id))||'':'';renderOutlineSelection();}
    renderResearchContext();
  }
  function renderOutlineSelection(){for(const n of $('outline-list').querySelectorAll('[data-outline-id]'))n.classList.toggle('outline-current',n.dataset.outlineId===selectedResearchId);}
  function readMode(layout){
    if(!['zh','side','stack'].includes(layout))return;
    readingLayout=layout;$('reading-layout').value=layout;document.body.dataset.readingLayout=layout;
    for(const entry of nodes.values())refreshEnglish(entry);
    persist();
  }
  function englishEligible(entry){const b=entry.block;return b&&!isVisual(b)&&b.kind!=='math'&&!isStructuralBlock(b)&&!emptyReadingBlock(b);}
  function refreshEnglish(entry,near=false){
    const pane=entry.englishPane,row=entry.bilingualRow,b=entry.block;
    if(!pane||!b)return;
    const show=readingLayout!=='zh'&&englishEligible(entry);
    pane.hidden=!show;row.dataset.english=String(show);row.hidden=isVisual(b);
    if(entry.exactButton)entry.exactButton.hidden=!show;
    if(!show)return;
    const signature=JSON.stringify([b.displaySource,b.source,b.presentation,b.displayMacros,snapshot?.referenceVersion]);
    if(entry.englishSignature===signature)return;
    if(snapshot?.blocks.length>100&&!near&&!visibleKeys.has(entry.key)&&!entry.editing){
      if(!entry.englishSignature&&!entry.englishPlaceholder){pane.replaceChildren(element('span','pending-source','英文对照即将显示…'));entry.englishPlaceholder=true;}
      return;
    }
    pane.replaceChildren();
    const role=presentationRole(b),raw=metadataRoles.has(role)?metadataText(b):metadataValue(displayed(b.displaySource,b.source,b.displayMacros));
    appendTex(pane,raw,0,b.references);entry.englishSignature=signature;entry.englishPlaceholder=false;
  }
  function selectedEnglishText(entry){
    const selection=window.getSelection();
    if(!selection||selection.isCollapsed||!entry.englishPane.contains(selection.anchorNode)||!entry.englishPane.contains(selection.focusNode))return '';
    return String(selection.toString()||'').trim().slice(0,2000);
  }
  function revealEnglish(entry){
    if(!entry?.block)return;
    const query=selectedEnglishText(entry);
    if(query)researchAction('revealText',{blockId:entry.block.id,baseHash:entry.block.currentHash??entry.block.baseHash,query},entry);
    else post('reveal',{documentUri:entry.sourceUri||entry.documentUri,blockId:entry.block.id});
  }
  function showSidebar(tab){
    if(!['outline','search','annotations','tools'].includes(tab))return;
    sidebarTab=tab;sidebarOpen=true;applySidebar();
    if(tab==='search')$('reading-search').focus({preventScroll:true});
    persist();
  }
  function applySidebar(){
    $('research-sidebar').hidden=!sidebarOpen;
    $('workspace-view').classList.toggle('with-sidebar',sidebarOpen);
    for(const tab of ['outline','search','annotations','tools'])$('sidebar-'+tab).hidden=sidebarTab!==tab;
    document.querySelectorAll('[data-sidebar-tab]').forEach(n=>{n.setAttribute('aria-pressed',String(n.dataset.sidebarTab===sidebarTab));});
    if(sidebarOpen){if(sidebarTab==='outline')renderOutline();if(sidebarTab==='search')runLocalSearch();if(sidebarTab==='annotations'||sidebarTab==='tools')renderResearchContext();}
  }
  function outlineRows(){
    const rows=[],stack=[];sectionMembership=new Map();
    if(!snapshot)return rows;
    for(const b of snapshot.blocks){
      const entry=nodes.get(keyOf(snapshot.documentUri,b.id));if(!entry||entry.root.hidden||isStructuralBlock(b)||emptyReadingBlock(b))continue;
      const heading=b.kind==='heading'||presentationRole(b)==='heading';
      const n=Number(b.presentation?.headingLevel??b.presentation?.level),level=Number.isInteger(n)&&n>0?Math.min(6,n):1;
      if(heading){while(stack.length&&stack.at(-1).level>=level)stack.pop();sectionMembership.set(b.id,stack.map(x=>x.id));rows.push({id:b.id,label:shortLabel(b,entry),kind:'heading',level,entry,collapsible:true});stack.push({id:b.id,level});}
      else{
        sectionMembership.set(b.id,stack.map(x=>x.id));
        if(b.kind==='title'||isVisual(b)){rows.push({id:b.id,label:isVisual(b)?({figure:'图 · ',table:'表 · ',algorithm:'算法 · '})[b.kind]+(stripTexComments(b.figureDisplayCaption||b.figureCaption||b.tables?.[0]?.displayCaption||b.tables?.[0]?.caption||b.algorithms?.[0]?.caption||'')||shortLabel(b,entry)):shortLabel(b,entry),kind:b.kind,level:b.kind==='title'?0:Math.min(6,(stack.at(-1)?.level||0)+1),entry,collapsible:isVisual(b)});}
      }
    }
    return rows;
  }
  function canCollapse(entry){const b=entry.block;return !entry.editing&&!entry.composing&&!entry.inlineOpen&&!entry.formulaOpen&&!entry.tableOpen&&!entry.insertionOpen&&!hasDraft(entry)&&!failed(entry)&&!['conflict','stale','applying','revising','review'].includes(b.status);}
  function applyOutlineCollapse(){
    if(!snapshot)return;
    for(const entry of nodes.values()){
      const b=entry.block;if(!b)continue;
      const own=isVisual(b)&&collapsedSections.has(keyOf(snapshot.documentUri,b.id));
      const parent=(sectionMembership.get(b.id)||[]).some(id=>collapsedSections.has(keyOf(snapshot.documentUri,id)));
      entry.root.dataset.outlineCollapsed=String((own||parent)&&canCollapse(entry));
    }
    scheduleViewport();
  }
  function expandForEntry(entry){
    if(!snapshot||!entry?.block)return;
    const ids=[entry.block.id,...(sectionMembership.get(entry.block.id)||[])];
    let changed=false;for(const id of ids)if(collapsedSections.delete(keyOf(snapshot.documentUri,id)))changed=true;
    if(changed){applyOutlineCollapse();outlineSignature='';renderOutline();persist();}
  }
  function renderOutline(){
    const list=$('outline-list'),rows=outlineRows();
    const sig=JSON.stringify([snapshot?.documentUri,rows.map(r=>[r.id,r.label,r.kind,r.level,r.entry.sourceUri]),Array.from(collapsedSections),snapshot?.research?.outline]);
    applyOutlineCollapse();
    if(sig===outlineSignature){renderOutlineSelection();return;}
    outlineSignature=sig;list.replaceChildren();
    if(!rows.length&&!snapshot?.research?.outline?.length){list.append(element('p','sidebar-muted','当前文档暂无章节或图表。'));return;}
    for(const item of rows){
      const row=element('div','outline-row');row.style.paddingInlineStart=Math.min(5,Math.max(0,item.level-1))*11+'px';row.dataset.outlineId=item.id;
      if(item.collapsible){
        const key=keyOf(snapshot.documentUri,item.id),collapsed=collapsedSections.has(key);
        const toggle=button(collapsed?'▸':'▾',()=>{
          if(collapsedSections.has(key))collapsedSections.delete(key);else collapsedSections.add(key);
          outlineSignature='';renderOutline();persist();
        },collapsed?'展开内容':'折叠内容');toggle.classList.add('outline-toggle');toggle.setAttribute('aria-label',(collapsed?'展开 ':'折叠 ')+item.label);toggle.setAttribute('aria-expanded',String(!collapsed));row.append(toggle);
      }else row.append(element('span','outline-spacer',''));
      const nav=button(item.label,()=>selectEntry(item.id,true),item.label);
      nav.classList.add('outline-link');row.append(nav);
      if(item.entry.foreign){const file=element('small','sidebar-muted',decodeFileName(item.entry.sourceUri));row.append(file);}
      list.append(row);
    }
    const known=new Set(rows.map(r=>r.id));
    for(const item of (Array.isArray(snapshot?.research?.outline)?snapshot.research.outline:[])){
      if(!item||typeof item.id!=='string'||known.has(item.blockId||item.id)||typeof item.title!=='string')continue;
      const row=element('div','outline-row');const nav=button(item.title,()=>researchAction('navigate',{id:item.id}));nav.classList.add('outline-link');row.append(nav);list.append(row);
    }
    renderOutlineSelection();
  }
  function localSearchText(b,entry,scope){
    if(scope==='zh')return String(entry?.preview?.textContent||b.chinese||'').replace(/\[\[LOCK_[^\]]+\]\]/g,'')+' '+(b.atoms||[]).filter(a=>a.kind!=='comment'&&a.kind!=='structure').map(a=>stripTexComments(a.displayText||a.text||'')).join(' ');
    return metadataValue(displayed(b.displaySource,b.source,b.displayMacros));
  }
  function runLocalSearch(){
    const input=$('reading-search'),q=input.value.trim(),scope=$('search-scope').value,results=$('search-results');results.replaceChildren();
    if(!q||!snapshot){$('search-summary').textContent=q?'未打开文档。':'输入关键词，查找当前镜像的双语内容。';return;}
    const needle=q.toLocaleLowerCase(),hits=[];
    for(const b of snapshot.blocks){
      const entry=nodes.get(keyOf(snapshot.documentUri,b.id));
      if(!entry||entry.root.hidden||isStructuralBlock(b)||emptyReadingBlock(b))continue;
      for(const lang of scope==='both'?['zh','en']:[scope]){
        const value=localSearchText(b,entry,lang).replace(/\s+/g,' '),i=value.toLocaleLowerCase().indexOf(needle);
        if(i>=0)hits.push({b,entry,lang,value,i});
      }
    }
    $('search-summary').textContent=hits.length+' 个匹配（按正文块计）';
    let shown=0;
    const appendBatch=()=>{
      for(const hit of hits.slice(shown,shown+100)){
        const card=element('div','search-hit'),header=button(shortLabel(hit.b,hit.entry)+' · '+(hit.lang==='zh'?'中文':'English'),()=>{if(hit.lang==='en'&&readingLayout==='zh')readMode('stack');selectEntry(hit.b.id,true);if(hit.lang==='en')highlightEnglish(hit.entry,q);});header.classList.add('search-link');card.append(header);
        const excerpt=element('p','search-excerpt'),start=Math.max(0,hit.i-45),end=Math.min(hit.value.length,hit.i+q.length+70);
        excerpt.append(document.createTextNode((start?'…':'')+hit.value.slice(start,hit.i)),element('mark','',hit.value.slice(hit.i,hit.i+q.length)),document.createTextNode(hit.value.slice(hit.i+q.length,end)+(end<hit.value.length?'…':'')));card.append(excerpt);results.append(card);
      }
      shown=Math.min(hits.length,shown+100);
      if(shown<hits.length){const more=button('显示更多 ('+(hits.length-shown)+')',()=>{more.remove();appendBatch();});results.append(more);}
    };
    appendBatch();
  }
  function highlightEnglish(entry,query){
    if(!entry||!query||readingLayout==='zh')return;
    refreshEnglish(entry,true);
    const pane=entry.englishPane,walker=document.createTreeWalker(pane,NodeFilter.SHOW_TEXT,{acceptNode(node){return node.parentElement?.closest('mjx-container,svg')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT;}});
    const parts=[];let text='',n;while(n=walker.nextNode()){parts.push({node:n,start:text.length,end:text.length+n.data.length});text+=n.data;}
    const low=text.toLocaleLowerCase(),q=String(query).toLocaleLowerCase(),i=low.indexOf(q);
    if(i<0)return;
    const a=parts.find(p=>i>=p.start&&i<p.end),z=parts.find(p=>i+q.length>p.start&&i+q.length<=p.end);
    if(!a||!z)return;
    const range=document.createRange();range.setStart(a.node,i-a.start);range.setEnd(z.node,i+q.length-z.start);
    if(window.Highlight&&CSS.highlights){CSS.highlights.set('research-source-match',new Highlight(range));}
    else if(!anyComposing()&&!Array.from(nodes.values()).some(e=>e.editing)){const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);}
  }
  function scheduleViewport(){
    if(viewportTimer!==undefined)return;
    viewportTimer=setTimeout(()=>{
      viewportTimer=undefined;if(!snapshot)return;
      const header=document.querySelector('.studio-header')?.getBoundingClientRect().bottom||0;
      const visible=[];
      for(const b of snapshot.blocks){
        const e=nodes.get(keyOf(snapshot.documentUri,b.id));if(!isEntryVisible(e))continue;
        if(visibleKeys.has(e.key)){const r=e.root.getBoundingClientRect();if(r.bottom>header-100&&r.top<window.innerHeight+200)visible.push(b.id);refreshEnglish(e,true);}
      }
      const payload={documentUri:snapshot.documentUri,visibleBlockIds:visible,version:snapshot.version};
      const sig=JSON.stringify(payload);if(sig!==lastViewport){lastViewport=sig;post('viewport',payload);}
    },160);
  }

  function selectedCurrentEntry(){const entry=selectedResearchEntry();return entry&&!entry.foreign?entry:null;}
  function currentResearch(){return snapshot?.research&&typeof snapshot.research==='object'?snapshot.research:null;}
  function refreshResearchWorkspace(){
    if(!snapshot)return;
    let prev='';
    for(const block of snapshot.blocks){
      const entry=nodes.get(keyOf(snapshot.documentUri,block.id));if(!entry)continue;
      if(entry.foreignLabel){
        const show=entry.foreign&&!entry.root.hidden&&entry.sourceUri!==prev;
        entry.foreignLabel.hidden=!show;if(show)entry.foreignLabel.textContent=decodeFileName(entry.sourceUri)+' · 只读预览 · 打开编辑';
      }
      if(!entry.root.hidden)prev=entry.sourceUri;
    }
    if(snapshot.selectedBlockId&&nodes.has(keyOf(snapshot.documentUri,snapshot.selectedBlockId)))setResearchSelection(snapshot.selectedBlockId);
    if(selectedResearchId&&!nodes.has(keyOf(snapshot.documentUri,selectedResearchId))){selectedResearchId='';$('annotation-text').value='';}
    if(!selectedResearchId){
      const first=snapshot.blocks.find(b=>{const e=nodes.get(keyOf(snapshot.documentUri,b.id));return e&&!e.foreign&&!e.root.hidden&&!isStructuralBlock(b)&&!emptyReadingBlock(b);});
      if(first)setResearchSelection(first.id);
    }
    renderOutline();renderResearchContext();
    if(sidebarOpen&&sidebarTab==='search'&&$('reading-search').value.trim())runLocalSearch();
  }
  function renderResearchContext(){
    const research=currentResearch(),entry=selectedResearchEntry(),selected=selectedCurrentEntry(),b=selected?.block;
    const label=entry?shortLabel(entry.block,entry):'请选择正文段落。';
    $('tool-context').textContent=entry?.foreign?'仅预览 · 请打开此文件后修改':label;
    $('annotation-context').textContent=entry?.foreign?'仅预览 · 打开该文件后添加批注':label;
    $('annotation-text').disabled=!selected||!research;
    $('save-annotation').disabled=!selected||!research;
    for(const node of document.querySelectorAll('[data-block-action]')){
      const action=node.dataset.blockAction;
      node.disabled=!research||!selected||(action==='richEdit'&&!canRichResearch(selected))||(action==='merge'&&b.status!=='conflict')||(action==='polish'&&(!b.editable||selected.editing||hasDraft(selected)||failed(selected)||['conflict','applying','revising','translating','idle','readonly'].includes(b.status)));
    }
    for(const node of document.querySelectorAll('[data-research-action]'))node.disabled=!research;
    $('toggle-offline').disabled=!research;
    $('toggle-offline').textContent=research?.offline?'离线：已开启':'离线：已关闭';
    $('toggle-offline').setAttribute('aria-pressed',String(!!research?.offline));
    const continuous=research?.projectContinuous;
    document.querySelectorAll('[data-research-action="project"][data-mode]').forEach(n=>{
      if(n.dataset.mode==='continuous'||n.dataset.mode==='single')n.setAttribute('aria-pressed',String(n.dataset.mode==='continuous'?continuous===true:continuous===false));
    });
    $('save-glossary').disabled=!research;$('glossary-key').disabled=!research;$('glossary-text').disabled=!research;
    renderAnnotations(research);renderGlossary(research);renderRichResearch();
  }
  function renderAnnotations(research){
    const annotations=Array.isArray(research?.annotations)?research.annotations:[];
    const signature=JSON.stringify([annotations,selectedResearchId,snapshot?.documentUri]);
    if(signature===annotationSignature)return;annotationSignature=signature;
    const list=$('annotation-list');list.replaceChildren();
    const filtered=annotations.filter(a=>a&&typeof a.id==='string'&&typeof a.text==='string');
    if(!filtered.length){list.append(element('p','sidebar-muted','暂无私人批注。'));return;}
    for(const note of filtered){
      const panel=element('div','research-item'),entry=nodes.get(keyOf(snapshot.documentUri,note.blockId));
      const title=entry?shortLabel(entry.block,entry):'未匹配的原段落';
      if(entry){const jump=button(title,()=>selectEntry(entry.block.id,true));jump.classList.add('outline-link');panel.append(jump);}else panel.append(element('strong','',title));
      panel.append(element('p','research-item-text',note.text));
      if(note.stale===true||(entry&&note.baseHash&&note.baseHash!==(entry.block.currentHash??entry.block.baseHash)))panel.append(element('p','sidebar-muted','源段落已变化，批注保留供核对。'));
      const remove=button('删除批注',()=>researchAction('annotationDelete',{id:note.id}));panel.append(remove);
      list.append(panel);
    }
  }
  function renderGlossary(research){
    const glossary=research?.glossary&&typeof research.glossary==='object'&&!Array.isArray(research.glossary)?research.glossary:{};
    const sig=JSON.stringify(glossary);if(sig===glossarySignature)return;glossarySignature=sig;
    const list=$('glossary-list');list.replaceChildren();
    for(const [key,text] of Object.entries(glossary).filter(k=>typeof k[1]==='string').sort((a,b)=>a[0].localeCompare(b[0]))){
      const row=element('div','glossary-row');row.append(element('span','glossary-pair',key+' → '+text));
      row.append(button('编辑',()=>{$('glossary-key').value=key;$('glossary-text').value=text;$('glossary-text').focus();}),button('删除',()=>researchAction('glossaryDelete',{key})));list.append(row);
    }
    if(!list.children.length)list.append(element('p','sidebar-muted','暂无项目术语。'));
  }
  function canRichResearch(entry){
    const b=entry?.block;
    return !!(entry&&!entry.foreign&&b?.kind==='paragraph'&&b.canRichEdit!==false&&b.editable&&b.translationReady!==false&&b.status==='synced'&&!hasDraft(entry)&&!entry.editing&&!entry.inlineOpen&&!entry.formulaOpen&&!entry.tableOpen&&!entry.insertionOpen&&!(b.atoms||[]).some(a=>a.kind==='comment')&&typeof b.source==='string');
  }
  function openRichResearch(entry){
    if(!canRichResearch(entry))return;
    if(richResearchDraft&&(richResearchDraft.blockId!==entry.block.id||richResearchDraft.documentUri!==entry.documentUri)){showNotice('已有独立英文编辑草稿，请先生成预览或取消。');return;}
    if(!richResearchDraft)richResearchDraft={documentUri:entry.documentUri,blockId:entry.block.id,baseHash:entry.block.currentHash??entry.block.baseHash,text:entry.block.source};
    renderRichResearch();persist();$('rich-edit-text').focus();
  }
  function renderRichResearch(){
    const panel=$('research-rich-edit'),draft=richResearchDraft;panel.hidden=!draft;
    if(!draft)return;
    const entry=nodes.get(keyOf(draft.documentUri,draft.blockId)),stale=!entry||!canRichResearch(entry)||(entry.block.currentHash??entry.block.baseHash)!==draft.baseHash;
    $('rich-edit-context').textContent=stale?'源位置或状态已变化；草稿保留供复制，不能提交。':shortLabel(entry.block,entry);
    const input=$('rich-edit-text');if(input.value!==draft.text)input.value=draft.text;
    input.readOnly=stale;$('submit-rich-edit').disabled=stale;
  }
  function initializeResearchActions(){
    $('annotation-text').addEventListener('input',()=>{const e=selectedCurrentEntry();if(!e)return;const k=keyOf(e.sourceUri||e.documentUri,e.block.id);const value=$('annotation-text').value;if(value)noteDrafts.set(k,value);else noteDrafts.delete(k);persist();});
    $('save-annotation').addEventListener('click',()=>{
      const entry=selectedCurrentEntry(),text=$('annotation-text').value.trim();
      if(!entry||!text)return;
      researchAction('annotate',{blockId:entry.block.id,baseHash:entry.block.currentHash??entry.block.baseHash,text},entry);
    });
    $('save-glossary').addEventListener('click',()=>{const key=$('glossary-key').value.trim(),text=$('glossary-text').value.trim();if(!key||!text){showNotice('缺少英文术语或中文译法。');return;}researchAction('glossary',{key,text});});
    $('toggle-offline').addEventListener('click',()=>researchAction('offline',{mode:currentResearch()?.offline?'off':'on'}));
    for(const node of document.querySelectorAll('[data-research-action]'))node.addEventListener('click',()=>{
      const action=node.dataset.researchAction,payload=node.dataset.mode?{mode:node.dataset.mode}:{};
      if(action==='history'&&node.dataset.scope!=='all'){const e=selectedCurrentEntry();if(e)payload.blockId=e.block.id;}
      researchAction(action,payload);
    });
    for(const node of document.querySelectorAll('[data-block-action]'))node.addEventListener('click',()=>{
      const entry=selectedCurrentEntry();if(!entry)return;if(node.dataset.blockAction==='richEdit')openRichResearch(entry);else researchAction(node.dataset.blockAction,{blockId:entry.block.id,baseHash:entry.block.currentHash??entry.block.baseHash},entry);
    });
    $('rich-edit-text').addEventListener('input',()=>{if(richResearchDraft){richResearchDraft.text=$('rich-edit-text').value;persist();}});
    $('cancel-rich-edit').addEventListener('click',()=>{richResearchDraft=null;renderRichResearch();persist();});
    $('submit-rich-edit').addEventListener('click',()=>{
      const draft=richResearchDraft,entry=draft&&nodes.get(keyOf(draft.documentUri,draft.blockId));
      if(!draft||!entry||!canRichResearch(entry)||(entry.block.currentHash??entry.block.baseHash)!==draft.baseHash)return;
      researchAction('richEdit',{blockId:draft.blockId,baseHash:draft.baseHash,text:draft.text},entry);
    });
    $('clear-research-results').addEventListener('click',()=>{$('research-results').hidden=true;researchResult=null;$('research-result-items').replaceChildren();});
  }
  function renderResearchResult(msg){
    if(!msg||!Object.hasOwn(actionNames,msg.action))return;
    const pending=pendingActions.get(msg.action);pendingActions.delete(msg.action);
    const message=typeof msg.message==='string'?msg.message:(msg.ok?'操作完成。':'操作失败。');
    if(msg.ok&&msg.action==='richEdit'&&pending&&richResearchDraft&&richResearchDraft.blockId===pending.payload.blockId&&richResearchDraft.baseHash===pending.payload.baseHash&&richResearchDraft.text===pending.payload.text){richResearchDraft=null;renderRichResearch();persist();}
    if(msg.ok&&msg.action==='annotate'&&pending){
      const k=keyOf(pending.documentUri,pending.selection);
      if((noteDrafts.get(k)||'').trim()===pending.payload.text){noteDrafts.delete(k);if(selectedResearchId===pending.selection)$('annotation-text').value='';persist();}
    }
    if(msg.ok&&msg.action==='glossary'&&pending&&$('glossary-key').value.trim()===pending.payload.key&&$('glossary-text').value.trim()===pending.payload.text){$('glossary-key').value='';$('glossary-text').value='';}
    if(['annotate','annotationDelete','glossary','glossaryDelete','offline','project'].includes(msg.action)&&!msg.items?.length&&!msg.text){showNotice(msg.ok?message:'操作失败：'+message);return;}
    if(msg.action==='revealText'||msg.action==='navigate'){if(!msg.ok)showNotice('定位失败：'+message);return;}
    researchResult=msg;resultCount=0;
    $('research-results').hidden=false;$('research-result-title').textContent=actionNames[msg.action];
    $('research-result-message').textContent=message;$('research-result-message').dataset.level=msg.ok?'success':'error';
    const text=$('research-result-text');text.textContent=typeof msg.text==='string'?msg.text:'';text.hidden=!text.textContent;
    $('research-result-items').replaceChildren();appendResearchItems();
    showSidebar('tools');
  }
  function appendResearchItems(){
    const result=researchResult,items=Array.isArray(result?.items)?result.items:[];
    const list=$('research-result-items');
    for(const item of items.slice(resultCount,resultCount+100)){
      if(!item||typeof item!=='object')continue;
      const card=element('div','research-item');card.dataset.severity=String(item.severity||'');
      const heading=element('strong','',String(item.title??item.kind??'结果'));card.append(heading);
      if(typeof item.text==='string')card.append(element('p','research-item-text',item.text));
      if(typeof item.before==='string'||typeof item.after==='string'){
        const comparison=element('div','research-comparison');
        for(const [label,value] of [['修改前',item.before],['修改后',item.after]]){const part=element('div','');part.append(element('small','',label),element('pre','',String(value??'')));comparison.append(part);}card.append(comparison);
      }
      if(typeof item.id==='string'&&item.id){
        const actions=element('div','research-item-actions');
        if(item.uri||item.start!==undefined||item.kind==='reference'||item.kind==='formula'||['consistency','latexCheck','references','formula','versions','compareVersions'].includes(result.action))actions.append(button('定位',()=>researchAction('navigate',{id:item.id})));
        if(result.action==='history'){const restore=button('恢复（预览确认）',()=>researchAction('historyRestore',{id:item.id}));restore.disabled=item.restorable===false;if(restore.disabled)restore.title='历史记录无法精确恢复';actions.append(restore);}
        card.append(actions);
      }
      list.append(card);
    }
    resultCount=Math.min(items.length,resultCount+100);
    if(resultCount<items.length){const more=button('显示更多 ('+(items.length-resultCount)+')',()=>{more.remove();appendResearchItems();});list.append(more);}
  }

  function initializeResearchWorkspace(){
    document.body.dataset.readingLayout=readingLayout;$('reading-layout').value=readingLayout;
    if(typeof IntersectionObserver==='function')visibleObserver=new IntersectionObserver(entries=>{
      for(const item of entries){const root=item.target,e=snapshot&&nodes.get(keyOf(snapshot.documentUri,root.dataset.blockId));if(!e)continue;if(item.isIntersecting){visibleKeys.add(e.key);refreshEnglish(e,true);}else visibleKeys.delete(e.key);}
      scheduleViewport();
    },{rootMargin:'250px 0px',threshold:0});
    window.addEventListener('scroll',scheduleViewport,{passive:true});window.addEventListener('resize',scheduleViewport);
    $('reading-layout').addEventListener('change',e=>readMode(e.target.value));
    $('open-outline').addEventListener('click',()=>showSidebar('outline'));
    $('open-search').addEventListener('click',()=>showSidebar('search'));
    $('open-annotations').addEventListener('click',()=>showSidebar('annotations'));
    $('open-research-tools').addEventListener('click',()=>showSidebar('tools'));
    $('close-sidebar').addEventListener('click',()=>{sidebarOpen=false;applySidebar();persist();});
    document.querySelectorAll('[data-sidebar-tab]').forEach(n=>n.addEventListener('click',()=>showSidebar(n.dataset.sidebarTab)));
    $('expand-outline').addEventListener('click',()=>{if(!snapshot)return;for(const key of Array.from(collapsedSections)){try{if(JSON.parse(key)[0]===snapshot.documentUri)collapsedSections.delete(key);}catch{}}outlineSignature='';renderOutline();persist();});
    $('reading-search').addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(runLocalSearch,100);});
    $('search-scope').addEventListener('change',runLocalSearch);
    function adjacent(delta){const select=$('project-files'),i=select.selectedIndex+delta;if(i>=0&&i<select.options.length)post('selectFile',{uri:select.options[i].value});}
    $('previous-file').addEventListener('click',()=>adjacent(-1));$('next-file').addEventListener('click',()=>adjacent(1));
    // Document-wide keyboard search never hijacks native editors.
    document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='f'&&!document.activeElement?.closest('textarea,input,[contenteditable="true"]')){e.preventDefault();showSidebar('search');}});
    initializeResearchActions();applySidebar();
  }

  window.addEventListener('message', event => {
    const msg=event.data;
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type || msg.command) {
      case 'snapshot': renderSnapshot(msg); break;
      case 'researchResult': renderResearchResult(msg); break;
      case 'focusBlock': if(snapshot&&(msg.documentUri===undefined||msg.documentUri===snapshot.documentUri||snapshot.blocks.some(b=>b.id===msg.blockId&&b.sourceUri===msg.documentUri))){selectEntry(msg.blockId,true);const e=nodes.get(keyOf(snapshot.documentUri,msg.blockId));if(e&&msg.query)highlightEnglish(e,msg.query);}break;
      case 'notice': showNotice(msg.text); break;
      case 'reveal': selectEntry(msg.blockId,true); break;
      case 'ack': case 'apply': handleAck(msg); break;
    }
  });
  $('show-source').addEventListener('change',e=>{
    sourceVisible=e.target.checked;
    document.body.classList.toggle('source-visible',sourceVisible);
    for (const entry of nodes.values()) applyReadingMode(entry);
    updatePresentationLabels();refreshResearchWorkspace();persist();
  });
  $('show-diagnostics').addEventListener('change',e=>{diagnosticsVisible=e.target.checked;document.body.classList.toggle('diagnostics-visible',diagnosticsVisible);for(const entry of nodes.values())applyReadingMode(entry);updatePresentationLabels();refreshResearchWorkspace();if(snapshot)$('block-count').textContent=diagnosticsVisible?snapshot.blocks.length+' 个内容块':snapshot.blocks.filter(b=>!isStructuralBlock(b)&&!emptyReadingBlock(b)).length+' 个正文块';persist();});
  $('mode').addEventListener('change',e=>post('setMode',{mode:e.target.value}));
  $('project-files').addEventListener('change',e=>post('selectFile',{uri:e.target.value}));
  for (const id of ['refresh','stop','settings']) $(id).addEventListener('click',()=>post(id,{documentUri:snapshot?.documentUri}));
  // VS Code's getState survives Webview moves/reloads. Host decides whether a
  // restored draft is still associated with an exact source version.
  initializeResearchWorkspace();
  post('ready',{pendingDrafts:Array.from(drafts.values()), pendingOperations:Array.from(acknowledgements,([operationId,ack])=>({operationId,...ack}))});
})();
