/* Reversible image obfuscation; this is not encryption or access control. */
(() => {
  if (window.DmatBinaryImages) return;
  const pending = new Map();
  // Share bundle downloads across slices; keep at most 16 MB of settled data.
  const bundles = new Map();
  let cachedBytes = 0;
  function fetchBundle(url, priority) {
    if (bundles.has(url)) {
      const hit = bundles.get(url); bundles.delete(url); bundles.set(url, hit); return hit.promise;
    }
    const entry = {size: 0};
    entry.promise = (async () => {
      const response = await fetch(url, {priority});
      if (!response.ok) throw new Error('Image asset request failed: ' + response.status);
      const bytes = new Uint8Array(await response.arrayBuffer());
      entry.size = bytes.byteLength; cachedBytes += entry.size;
      for (const [key, value] of bundles) {
        if (cachedBytes <= 16_000_000) break;
        if (!value.size) continue;
        bundles.delete(key); cachedBytes -= value.size;
      }
      return bytes;
    })();
    bundles.set(url, entry);
    entry.promise.catch(() => { if (bundles.get(url) === entry) bundles.delete(url); });
    return entry.promise;
  }
  async function decodeURL(src, {priority = 'high'} = {}) {
    const url = new URL(src, document.baseURI).href;
    if (!/\.bin(?:[?#]|$)/i.test(url)) return url;
    if (pending.has(url)) { const hit = pending.get(url); pending.delete(url); pending.set(url, hit); return hit; }
    const request = (async () => {
      const asset = new URL(url), fragment = asset.hash;
      asset.hash = '';
      const allBytes = await fetchBundle(asset.href, priority);
      let bytes;
      if (fragment) {
        const match = /^#(\d+):(\d+)$/.exec(fragment);
        if (!match) throw new Error('Invalid binary image range');
        const offset = Number(match[1]), length = Number(match[2]);
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || length < 16 || offset + length > allBytes.length) throw new Error('Invalid binary image range');
        bytes = allBytes.slice(offset, offset + length);
      } else bytes = allBytes.slice();
      if (bytes.length < 16 || String.fromCharCode(...bytes.subarray(0, 8)) !== 'DMATIMG1') throw new Error('Invalid binary image');
      const mime = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'][bytes[12]];
      if (!mime) throw new Error('Unsupported binary image type');
      let state = new DataView(bytes.buffer).getUint32(8, true);
      for (let i = 16; i < bytes.length; i++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; bytes[i] ^= state & 255; }
      return URL.createObjectURL(new Blob([bytes.subarray(16)], {type: mime}));
    })();
    pending.set(url, request);
    request.catch(() => { if (pending.get(url) === request) pending.delete(url); });
    // The dose viewer retains at most 128 decoded images. Keep a larger URL
    // neighborhood, but do not retain an entire collection of volumes.
    while (pending.size > 512) {
      const oldest = pending.keys().next().value, old = pending.get(oldest); pending.delete(oldest);
      old.then(value => URL.revokeObjectURL(value), () => {});
    }
    return request;
  }
  const generations = new WeakMap();
  function setImage(image, src) {
    const token = {}; generations.set(image, token);
    decodeURL(src).then(url => { if (generations.get(image) === token) { image.src = url; image.removeAttribute('data-binary-error'); } }, () => { if (generations.get(image) === token) image.dataset.binaryError = 'true'; });
  }
  window.DmatBinaryImages = {decodeURL, setImage};
  function start() {
    for (const image of document.querySelectorAll('img[data-binary-src]')) {
      if (image.matches('.dose-volume-image,.dose-sync-image')) continue;
      const load = () => decodeURL(image.dataset.binarySrc).then(url => { image.src = url; image.removeAttribute('data-binary-error'); }).catch(() => { image.dataset.binaryError = 'true'; image.alt ||= 'Image could not be loaded. Reload to retry.'; });
      if ('IntersectionObserver' in window) { const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) { observer.disconnect(); load(); } }, {rootMargin: '300px'}); observer.observe(image); }
      else load();
    }
    for (const link of document.querySelectorAll('a[data-binary-href]')) {
      link.addEventListener('click', async event => {
        event.preventDefault();
        try { const url = await decodeURL(link.dataset.binaryHref); const a = document.createElement('a'); a.href = url; a.target = link.target || '_blank'; a.rel = 'noopener'; if (link.hasAttribute('download')) a.download = link.getAttribute('download'); a.click(); }
        catch { link.title = 'Image could not be loaded. Click to retry.'; }
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

{function loadPublishedDose(viewer, initialize) {
  const status = viewer.querySelector('.published-dose-status');
  const button = status.querySelector('button');
  async function load() {
    observer.disconnect();
    button.disabled = true;
    try {
      const manifests = [...viewer.querySelectorAll('[data-frame-source]')];
      const frames = await Promise.all(manifests.map(async node => {
        const response = await fetch(node.dataset.frameSource);
        if (!response.ok) throw new Error(`Dose manifest returned HTTP ${response.status}`);
        return response.json();
      }));
      for (const card of viewer.querySelectorAll('.dose-volume-card')) {
        const planes = {};
        for (const node of card.querySelectorAll('[data-frame-source]')) {
          const view = node.dataset.publishedView;
          const data = frames[manifests.indexOf(node)];
          if (view === 'axial') {
            node.className = 'dose-volume-data';
            node.textContent = JSON.stringify(data);
          } else planes[view] = {initialIndex: Number(node.dataset.initialIndex), frames: data};
        }
        const node = card.querySelector('.dose-plane-data') ?? viewer.ownerDocument.createElement('script');
        node.type = 'application/json';
        node.className = 'dose-plane-data';
        node.textContent = JSON.stringify(planes);
        card.append(node);
        card.querySelector('.dose-volume-image').loading = 'eager';
      }
      delete viewer.dataset.initialized;
      initialize(viewer.parentNode);
      for (const control of viewer.querySelectorAll('[data-published-dose-control]')) control.disabled = false;
      status.hidden = true;
    } catch (error) {
      console.error('Could not load dose navigation.', error);
      status.firstChild.textContent = 'Dose navigation could not load. ';
      button.textContent = 'Retry';
      button.disabled = false;
    }
  }
  const observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) void load();
  }, {rootMargin: '300px'});
  observer.observe(viewer);
  button.addEventListener('click', load);
}
(function install(root){
  const labels={axial:'Axial',coronal:'Coronal',sagittal:'Sagittal'};
  function data(volume){return volume?.planes?`<script type="application/json" class="dose-plane-data">${JSON.stringify(volume.planes).replace(/</g,'\\u003c')}<\/script>`:'';}
  function bind(viewer,apply){
    const cards=[...viewer.querySelectorAll('.dose-volume-card')],sources=cards.map(card=>({axial:{frames:JSON.parse(card.querySelector('.dose-volume-data,.dose-sync-plan-data')?.textContent||'[]'),initialIndex:Number(viewer.dataset.initialIndex)||0},...JSON.parse(card.querySelector('.dose-plane-data')?.textContent||'{}')}));
    const available=Object.keys(labels).filter(view=>sources.every(source=>source[view]?.frames?.length));if(available.length<2)return;
    let control=viewer.querySelector('.dose-view-control');if(!control){control=viewer.ownerDocument.createElement('label');control.className='dose-view-control';control.style.cssText='display:flex;align-items:center;gap:8px;margin:10px 0;font-size:13px';control.innerHTML='View <select class="dose-view-select" aria-label="Dose view">'+available.map(view=>`<option value="${view}">${labels[view]}</option>`).join('')+'</select><span class="dose-view-orientation"></span>';viewer.prepend(control);}
    const select=control.querySelector('select'),orientation=control.querySelector('.dose-view-orientation'),savedView=viewer.dataset.doseView,savedIndex=Number(viewer.dataset.initialIndex)||0;
    function change(initial=false){const view=available.includes(select.value)?select.value:'axial',volumes=sources.map(source=>source[view]),reference=volumes.reduce((a,b)=>b.frames.length>a.frames.length?b:a),offsets=reference.frames.map(frame=>Number(frame.offsetMm)||0),frames=volumes.map(volume=>offsets.map(offset=>volume.frames.reduce((a,b)=>Math.abs(b.offsetMm-offset)<Math.abs(a.offsetMm-offset)?b:a)));
      viewer.dataset.doseView=view;select.querySelectorAll('option').forEach(option=>{if(option.value===view)option.setAttribute('selected','');else option.removeAttribute('selected');});orientation.textContent=view==='axial'?'':view==='coronal'?'R → L · superior ↑':'A → P · superior ↑';viewer._doseFrames=frames;apply(offsets,frames,Math.max(0,Math.min(offsets.length-1,initial&&savedView===view?savedIndex:reference.initialIndex||0)),labels[view]);viewer.dispatchEvent(new viewer.ownerDocument.defaultView.Event('doseviewchange'));}
    select.addEventListener('change',()=>change());select.value=available.includes(viewer.dataset.doseView)?viewer.dataset.doseView:'axial';change(true);
  }
  root.DmatDoseViews={data,bind,runtimeSource:()=>`(${install.toString()})(globalThis);`};
})(globalThis);(function installStructureDisplay(root){
  'use strict';
  const names=new Map();
  const wired=new WeakSet();
  const clean=value=>String(value??'').trim();
  const escape=value=>clean(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  function key(subject){
    return typeof subject==='string'?`structure:${clean(subject).toLowerCase()}`:
      String(subject?.MetricType).toLowerCase()==='calculated'?`combo:${clean(subject.structure)}:${clean(subject.Expression)}`:key(subject?.structure||subject?.constraintStructure||'');
  }
  function name(value){return names.get(key(value))||clean(value);}
  function endpoint(subject,fallback=''){
    const saved=names.get(key(subject));if(saved)return saved;
    if(String(subject?.MetricType).toLowerCase()==='calculated'){
      try{const terms=root.DmatCaseCore.dvhExpressionTerms(subject.Expression),structures=[...new Set(terms.map(term=>term.structure||subject.structure).filter(Boolean))];if(structures.length>1)return structures.map(name).join(' / ');}catch{}
    }
    return names.get(key(subject?.structure||''))||name(fallback||subject?.constraintStructure||subject?.structure||'');
  }
  function expression(value){return clean(value).replace(/"(?:[^"\\]|\\.)*"/g,token=>{try{return JSON.stringify(name(JSON.parse(token)));}catch{return token;}});}
  function title(subject,fallback,metric){
    if(String(subject?.MetricType).toLowerCase()==='calculated'){
      const chosen=names.get(key(subject))||clean(subject.CalculationName);
      if(chosen)return chosen;
    }
    return `${endpoint(subject,fallback)} — ${metric}`;
  }
  function button(subject){
    const descriptor=typeof subject==='string'?subject:{structure:subject.structure,MetricType:subject.MetricType,Expression:subject.Expression};
    return `<button type="button" class="structure-display-edit" data-structure-display-edit="${escape(JSON.stringify(descriptor))}" title="Change display name" aria-label="Rename ${escape(typeof subject==='string'?name(subject):endpoint(subject))}">R</button>`;
  }
  function set(subject,value){const next=clean(value).slice(0,120);if(next)names.set(key(subject),next);else names.delete(key(subject));}
  function capture(){return Object.fromEntries(names);}
  function restore(values){names.clear();for(const [id,value] of Object.entries(values||{}))if(typeof value==='string'&&clean(value))names.set(id,clean(value).slice(0,120));}
  function synchronizePlotTitles(container,endpoints,selection=[]){
    const byId=new Map(endpoints.map(endpoint=>[endpoint.id,endpoint])),ordered=selection.length?selection.map(id=>byId.get(id)).filter(Boolean):endpoints;
    for(const holder of container.querySelectorAll('.clinical-goal-comparison')){
      for(const [position,panel] of [...holder.querySelectorAll('.clinical-goal-panel')].entries()){
        const id=panel.dataset.clinicalEndpointId,index=panel.dataset.endpointIndex,subject=id?byId.get(id):index!=null?endpoints[Number(index)]:ordered[position];
        if(!subject)continue;
        const calculated=String(subject.MetricType).toLowerCase()==='calculated',chosen=names.get(key(subject))||(calculated?clean(subject.CalculationName):'');
        if(!chosen)continue;
        const tooltip=[...panel.children].find(node=>node.tagName.toLowerCase()==='title'),original=tooltip?.textContent||'',firstLine=original.split('\n')[0],separator=firstLine.indexOf(' — '),next=calculated?chosen:chosen+(separator>=0?firstLine.slice(separator):'');
        if(tooltip)tooltip.textContent=next+original.slice(firstLine.length);
        const card=panel.closest('.two-size-endpoint-grid > div'),heading=card?.querySelector(':scope > strong'),svg=panel.closest('svg');
        if(heading){heading.textContent=next;svg?.setAttribute('aria-label',next);}
        else{const heading=[...panel.children].find(node=>node.tagName.toLowerCase()==='text');if(heading)heading.textContent=next;}
      }
    }
  }
  function apply(container){
    for(const control of container?.querySelectorAll?.('[data-structure-display-edit]')||[]){
      const subject=JSON.parse(control.dataset.structureDisplayEdit),label=typeof subject==='string'?name(subject):endpoint(subject);
      control.setAttribute('aria-label',`Rename ${label}`);
      const cell=control.closest('td.constraint-structure');
      if(cell){
        const text=cell.querySelector('.constraint-structure-name')||cell.querySelector(':scope > span');
        if(text&&!text.classList.contains('endpoint-cell-actions'))text.textContent=label;
        const matched=cell.nextElementSibling;
        if(matched?.matches('.structure-match-cell,.scorecard-structure-match-cell')&&!matched.querySelector('select')){
          if(!matched.hasAttribute('data-display-original'))matched.dataset.displayOriginal=matched.textContent;
          matched.textContent=typeof subject==='string'?name(matched.dataset.displayOriginal):endpoint(subject,matched.dataset.displayOriginal);
        }
      }else{
        const text=control.closest('.dvh-structure-toggles label span');
        if(text){
          const node=[...text.childNodes].find(node=>node.nodeType===3);
          if(node)node.textContent=label;
        }
      }
    }
  }
  function wire(container,onChange){
    for(const control of container?.querySelectorAll?.('[data-structure-display-edit]')||[]){
      if(wired.has(control))continue;wired.add(control);
      control.addEventListener('dblclick',event=>{event.preventDefault();event.stopPropagation();});
      control.addEventListener('click',event=>{
        event.preventDefault();event.stopPropagation();
        const subject=JSON.parse(control.dataset.structureDisplayEdit),doc=control.ownerDocument,dialog=doc.createElement('dialog');
        dialog.className='structure-display-dialog';
        dialog.innerHTML='<form><h2>Change display name</h2><label>Display name<input name="displayName" maxlength="120" autocomplete="off"></label><p>Used across the DVH and endpoint views. Leave blank to restore the original name.</p><div class="structure-display-dialog-actions"><button type="button" data-cancel>Cancel</button><button type="submit">Save</button></div></form>';
        const input=dialog.querySelector('input');input.value=names.get(key(subject))||'';input.placeholder=typeof subject==='string'?name(subject):endpoint(subject);
        const close=()=>{dialog.close?.();dialog.remove();};
        dialog.querySelector('[data-cancel]').addEventListener('click',close);
        dialog.addEventListener('cancel',close);
        dialog.querySelector('form').addEventListener('submit',event=>{event.preventDefault();set(subject,input.value);close();apply(container);onChange?.();});
        doc.body.appendChild(dialog);dialog.showModal?.();input.focus();
      });
    }
  }
  root.DmatStructureDisplay={key,name,endpoint,expression,title,button,set,capture,restore,apply,wire,synchronizePlotTitles};
})(globalThis);(function install(global){
  'use strict';
  const css=":is(.web-report,.case-report){font-size:11pt!important;line-height:1.5!important}:is(.web-report,.case-report) :is(p,span,small,strong,b,em,a,label,legend,button,input,output,select,td,th,li,summary,figcaption,div){font-size:11pt!important;line-height:1.5!important}:is(.web-report,.case-report) :is(h1,h2,h3,h4,h5,h6),:is(.web-report,.case-report) :is(h1,h2,h3,h4,h5,h6) *{font-size:16pt!important;line-height:1.25!important}:is(.web-report,.case-report) .subtitle{font-size:11pt!important}:is(.web-report,.case-report) table{font-size:11pt!important;line-height:1.5!important}:is(.web-report,.case-report) :is(.table-scroll,.field-summary-scroll,.efficiency-table-wrap){max-width:100%;overflow-x:auto}:is(.web-report,.case-report) .dosimetric-table{width:max-content!important;min-width:100%!important;table-layout:auto!important}:is(.web-report,.case-report) .dosimetric-table :is(td,th){padding:8px 10px!important}:is(.web-report,.case-report) .dose-volume-overlay{max-width:75%}:is(.web-report,.case-report) .dose-volume-overlay :is(output,span){font-size:11pt!important}:is(.web-report,.case-report) .clinical-goal-comparison{overflow-x:auto}\n.two-size-endpoint-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px}.two-size-endpoint-grid>div{min-width:0}.two-size-endpoint-grid p{margin:6px 0 12px}.two-size-endpoint-grid svg{width:100%;height:auto}@media(max-width:1100px){.two-size-endpoint-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:700px){.two-size-endpoint-grid{grid-template-columns:1fr}}\n:is(.web-report,.case-report) .dvh-toggle-panel{display:grid;grid-template-columns:minmax(0,1fr);gap:20px}:is(.web-report,.case-report) .dvh-toggle-panel fieldset{min-width:0;max-width:100%}:is(.web-report,.case-report) .dvh-plan-toggles{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:10px 24px}:is(.web-report,.case-report) .dvh-plan-toggles label{display:flex;align-items:center;gap:6px;white-space:nowrap;min-width:0}:is(.web-report,.case-report) .dvh-plan-toggles label>span{white-space:nowrap;overflow-wrap:normal;word-break:normal}:is(.web-report,.case-report) .dvh-plan-toggles label>input,:is(.web-report,.case-report) .dvh-plan-toggles label>i{flex-shrink:0}:is(.web-report,.case-report) .dvh-plan-toggles label>i{display:inline-block;width:24px;min-width:24px}\n.two-size-endpoint-grid>div>strong{display:block;text-align:center}.two-size-endpoint-grid>div>p{text-align:center}\n:is(.web-report,.case-report) section[data-report-section=\"technical-details\"] table,:is(.web-report,.case-report) section[data-report-section=\"technical-details\"] table *{font-size:10pt!important;line-height:1.5!important}\n:is(.web-report,.case-report) .dvh-compact-layout{display:grid;grid-template-columns:270px minmax(0,1fr);gap:18px;align-items:start}:is(.web-report,.case-report) .dvh-compact-layout .dvh-toggle-panel{padding:10px;margin:0;gap:12px}:is(.web-report,.case-report) .dvh-compact-layout .dvh-plan-toggles,:is(.web-report,.case-report) .dvh-compact-layout .dvh-structure-toggles{display:grid;grid-template-columns:minmax(0,1fr);gap:5px}:is(.web-report,.case-report) .dvh-compact-layout .dvh-toggle-panel fieldset{padding:0;margin:0}:is(.web-report,.case-report) .dvh-compact-layout .dvh-toggle-panel legend{margin-bottom:5px}:is(.web-report,.case-report) .dvh-compact-layout .dvh-structure-actions{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 8px}:is(.web-report,.case-report) .dvh-compact-layout .dvh-structure-actions p{margin:0}:is(.web-report,.case-report) .dvh-compact-layout .dvh-structure-actions button{padding:3px 8px}:is(.web-report,.case-report) .dvh-compact-layout .unified-dvh-chart{width:100%;height:auto;margin:0}:is(.web-report,.case-report) .dvh-reading-help{margin:0 0 12px}:is(.web-report,.case-report) .dvh-reading-help>div{padding:8px 0}:is(.web-report,.case-report) .dvh-unified{padding:10px}@media(max-width:900px){:is(.web-report,.case-report) .dvh-compact-layout{grid-template-columns:minmax(0,1fr)}:is(.web-report,.case-report) .dvh-compact-layout .dvh-plan-toggles,:is(.web-report,.case-report) .dvh-compact-layout .dvh-structure-toggles{grid-template-columns:repeat(auto-fit,minmax(230px,1fr))}}\n:is(.web-report,.case-report) .dosimetric-table tbody td:nth-child(4),:is(.web-report,.case-report) .dosimetric-table tbody td:nth-child(5),:is(.web-report,.case-report) .dosimetric-table tbody td:nth-child(6){white-space:nowrap!important;overflow-wrap:normal!important;word-break:normal!important}:is(.web-report,.case-report) .dosimetric-table .plan-modulation-line{display:block}:is(.web-report,.case-report) .dosimetric-table .plan-result-heading{text-align:center;white-space:nowrap}:is(.web-report,.case-report) .dosimetric-table :is(th,td){padding:6px 8px!important}\n:is(.web-report,.case-report) .technical-goal-table{table-layout:auto!important;width:max-content!important;min-width:100%!important}:is(.web-report,.case-report) .technical-goal-table tbody td:nth-child(3),:is(.web-report,.case-report) .technical-goal-table tbody td:nth-child(4),:is(.web-report,.case-report) .scorecard-endpoint-table tbody td:nth-child(3),:is(.web-report,.case-report) .scorecard-endpoint-table tbody td:nth-child(4),:is(.web-report,.case-report) .scorecard-endpoint-table tbody td:nth-child(5),:is(.web-report,.case-report) .scorecard-endpoint-table tbody td:nth-child(6){white-space:nowrap!important;overflow-wrap:normal!important;word-break:normal!important}\n/* Final typography policy: 11 pt narrative, 10 pt tables/graphs, 16 pt section headings.\n   SVG text receives scale-compensated inline sizes from typography.js. */\n:is(.web-report,.case-report), :is(.web-report,.case-report) * { font-size: 11pt !important; }\n:is(.web-report,.case-report) :is(h1,h2,h3,h4,h5,h6),\n:is(.web-report,.case-report) :is(h1,h2,h3,h4,h5,h6) * { font-size: 16pt !important; }\n:is(.web-report,.case-report) table, :is(.web-report,.case-report) table * { font-size: 10pt !important; }\n\n/* Match table body emphasis to narrative; retain bold column headers. */\n:is(.web-report,.case-report) table tbody td, :is(.web-report,.case-report) table tbody td * { font-weight:400!important; font-family:\"Siemens Sans\",Arial,sans-serif!important; }\n\n/* Restore emphasis for scorecard results only. */\n:is(.web-report,.case-report) .dosimetric-table tbody td .endpoint-achieved-value, :is(.web-report,.case-report) .scorecard-endpoint-table tbody td .endpoint-achieved-value { font-weight:700!important; }\n\n:is(.web-report,.case-report) .endpoint-experiment-panel,:is(.web-report,.case-report) .endpoint-results-scroll{border:0!important;border-radius:0!important;box-shadow:none!important;background:transparent!important}.endpoint-experiment-panel{padding:0!important}.report-format-goal{white-space:nowrap!important}.report-format-scroll{max-width:100%;overflow-x:auto}.report-format-endpoint-grid{align-items:start}\n\n:is(.web-report,.case-report) :is(.two-size-endpoint-grid,.dvh-toggle-panel),:is(.web-report,.case-report) :is(.two-size-endpoint-grid,.dvh-toggle-panel) * {font-size:10pt!important}\n\n/* Shared endpoint presentation for protocol and imported/SRS scorecards. */\n:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table){table-layout:auto!important;width:max-content!important;min-width:100%!important}\n:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table) :is(th,td){padding:6px 8px!important;vertical-align:middle;overflow-wrap:normal!important;word-break:normal!important}\n:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table) .plan-modulation-line{display:block}\n:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table) .plan-result-heading{text-align:center;white-space:nowrap;min-width:70px}\n:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table) .endpoint-achieved-value{white-space:nowrap;font-variant-numeric:tabular-nums;font-weight:700!important}\n:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table) tbody td.attainment-green{background:#5c9f78!important;color:white!important}\n:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table) tbody td.attainment-yellow{background:#bd9138!important;color:white!important}\n:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table) tbody td.attainment-red{background:#d26770!important;color:white!important}\n:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table) tbody td.attainment-gray{background:#f1f3f5!important;color:#56616d!important}\n:is(.web-report,.case-report) .scorecard-endpoint-table tbody td:nth-child(7){white-space:nowrap}\n\n:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table) :is(.plan-result-heading,td[class*=\"attainment-\"]){width:100px!important;min-width:100px!important;max-width:100px!important;box-sizing:border-box;white-space:nowrap}\n\n:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table) .endpoint-plan-group-heading{white-space:normal!important;overflow-wrap:anywhere!important}\n\n:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table) tbody :is(td,th),:is(.web-report,.case-report) :is(.dosimetric-table,.scorecard-endpoint-table) tbody :is(td,th) *{white-space:nowrap!important}\n\n.two-size-endpoint-grid>div{display:grid;grid-template-rows:subgrid;grid-row:span 3;align-items:start}.two-size-endpoint-grid{row-gap:8px}.two-size-endpoint-grid>div>p{margin:0 0 4px}.two-size-endpoint-grid>div>svg{align-self:start}\n\n:is(.web-report,.case-report) nav.library-return{display:block;margin:0 0 16px;padding:0;border:0;background:none;text-align:left} :is(.web-report,.case-report) nav.library-return a{font-size:11pt!important;font-weight:400;line-height:1.5!important;color:#a94700;text-decoration:underline;text-underline-offset:3px}\n\n:is(.web-report,.case-report) header :is(.publication-use-note,.report-use-disclaimer){display:block;margin:12px 0!important;padding:9px 12px!important;border:2px solid #b4232f!important;border-left:6px solid #b4232f!important;background:#fff2f2!important;color:#7a1d28!important;font-size:11pt!important;line-height:1.5!important;font-weight:700!important;letter-spacing:.01em;-webkit-print-color-adjust:exact;print-color-adjust:exact}\n\n/* Use one CSS chevron; legacy open-state triangle glyphs must stay empty. */\n:is(.web-report,.case-report) details>summary{display:flex;align-items:center;gap:.7rem;list-style:none;cursor:pointer}\n:is(.web-report,.case-report) details>summary::-webkit-details-marker{display:none}\n:is(.web-report,.case-report) details>summary::marker{content:\"\"}\n:is(.web-report,.case-report) details>summary::before{content:\"\"!important;display:block;box-sizing:border-box;width:.45rem;height:.45rem;flex:0 0 .45rem;border-right:2px solid #ec6602;border-bottom:2px solid #ec6602;transform:rotate(-45deg);grid-column:auto;grid-row:auto}\n:is(.web-report,.case-report) details[open]>summary::before{content:\"\"!important;transform:rotate(45deg)}\n";
  const bodyPt=11,graphPt=10,headingPt=16,watched=new WeakSet(),observedRoots=new WeakSet();let pending=false;
  function normalizeTables(root){
    for(const note of root.querySelectorAll("p.report-callout"))if(note.textContent.trim().startsWith("Displayed scoring set:"))note.remove();
    for(const table of root.querySelectorAll('.native-goal-score-table')){const wrapper=table.closest('.table-scroll')||table;let previous=wrapper.previousElementSibling;if(previous?.tagName==='P'&&previous.textContent.trim().startsWith('Within-plan compliance only.')){const caption=previous;previous=caption.previousElementSibling;caption.remove();}if(previous&&/^Native (?:IOE|technical-report) goal compliance$/i.test(previous.textContent.trim()))previous.remove();wrapper.remove();}
    for(const heading of root.querySelectorAll('h3'))if(/^Native (?:IOE|technical-report) goal compliance$/i.test(heading.textContent.trim())){while(heading.nextElementSibling?.tagName==='P')heading.nextElementSibling.remove();heading.remove();}
    for(const grid of root.querySelectorAll('.summary-grid')){const cards=[...grid.querySelectorAll('.summary-card')];if(cards.length&&cards.every(card=>/·\s*\d+\s+structures\s*·/.test(card.textContent)))grid.remove();}
    for(const table of root.querySelectorAll('.off-template-comparison')){const wrapper=table.closest('.table-scroll')||table,heading=wrapper.previousElementSibling;if(heading?.textContent.trim()==='Off-template choices and reasons')heading.remove();wrapper.remove();}

    for(const table of root.querySelectorAll('.arc-comparison-table')){const staticFields=new Set();for(const row of table.querySelectorAll('tbody tr')){const match=row.children[0]?.textContent.match(/^Arc (\d+) · Gantry/);if(match&&[...row.children].slice(1).filter(c=>!/^Not present|^—$/.test(c.textContent.trim())).every(c=>/NONE|Static/.test(c.textContent)))staticFields.add(match[1]);}for(const row of table.querySelectorAll('tbody tr')){const h=row.children[0],m=h?.textContent.match(/^Arc (\d+) /);if(m&&staticFields.has(m[1]))h.textContent=h.textContent.replace(/^Arc /,'Field ');}}

    for(const heading of root.querySelectorAll('h2,h3,h4'))if(heading.textContent.trim()==='Scoring criteria and references')heading.textContent='References';
    for(const section of root.querySelectorAll('[data-report-fold="scoring-references"]'))if(root.querySelector('.scorecard-endpoint-table'))for(const fragment of section.querySelectorAll('[data-endpoint-results-fragment]')){const block=fragment.closest('.report-composable-subsection');(block&&section.contains(block)?block:fragment).remove();}
    for(const table of root.querySelectorAll('.field-summary-table'))for(const row of table.querySelectorAll('tbody tr')){const direction=row.querySelector('.field-direction')?.parentElement.textContent||'',number=row.querySelector('.field-number');if(number&&/Static/.test(direction)&&number.firstChild?.nodeType===3)number.firstChild.textContent=number.firstChild.textContent.replace(/^Arc /,'Field ');}

    for(const heading of root.querySelectorAll('h2,h3,h4'))if(heading.textContent.trim()==='Scorecard endpoint audit')heading.textContent='Scorecard details';

    for(const table of root.querySelectorAll('table')){
      if(table.matches('.dosimetric-table,.scorecard-endpoint-table')){
        for(const cell of table.querySelectorAll('tbody td[class*="attainment-"]')){
          if(cell.classList.contains('endpoint-result-missing')||cell.querySelector('.endpoint-achieved-value,.endpoint-missing-value'))continue;
          const value=table.ownerDocument.createElement('span');value.className='endpoint-achieved-value';while(cell.firstChild)value.append(cell.firstChild);cell.append(value);
        }
        if(table.matches('.scorecard-endpoint-table')){
          const row=table.querySelector('thead tr'),heads=[...(row?.children||[])],weight=heads.findIndex(e=>e.textContent.trim()==='Weight');
          if(weight>=0){heads[weight].remove();for(const row of table.querySelectorAll('tbody tr'))row.children[weight]?.remove();table.querySelector('colgroup')?.children[weight]?.remove();}
          for(const th of heads){const name=th.textContent.trim();if(name==='Goal')th.textContent='Primary goal';else if(name==='Acceptable')th.textContent='Secondary goal';else if(name==='Failure')th.textContent='Deviation';}
        }
        for(const th of table.querySelectorAll('thead th')){const label=th.textContent.replace(/\s+/g,' ').trim().replace(/^(Primary|Secondary)goal$/,'$1 goal');const lines={'Matched plan structure':['Matched','structure'],'Primary goal':['Primary','goal'],'Secondary goal':['Secondary','goal']}[label];if(lines&&th.innerHTML!==lines.join(' <br>'))th.innerHTML=lines.join(' <br>');}
        const first=table.querySelector('thead tr th');if(first&&first.textContent!=='Structure')first.textContent='Structure';
        for(const th of table.querySelectorAll('.plan-result-heading')){if(th.querySelector('.plan-modulation-line'))continue;const span=th.querySelector('span'),match=span?.textContent.match(/^(.*?)\s*·\s*([−+\-]?\d+)$/);if(match){span.textContent=match[1];const level=table.ownerDocument.createElement('span');level.className='plan-modulation-line';level.textContent=match[2];th.append(level);}}
        const start=table.matches('.dosimetric-table')?3:3,end=table.matches('.dosimetric-table')?6:6;
        for(const row of table.querySelectorAll('tbody tr'))for(let i=start;i<Math.min(end,row.children.length);i++)row.children[i].classList.add('report-format-goal');
        const fold=table.closest('details');if(fold&&!fold.dataset.formatDefaultApplied){fold.open=false;fold.removeAttribute('open');fold.dataset.formatDefaultApplied='true';}
      }
      if(table.matches('.technical-goal-table'))for(const row of table.querySelectorAll('tbody tr'))for(const i of [2,3])row.children[i]?.classList.add('report-format-goal');
    }
    for(const icon of root.querySelectorAll('.technical-goal-table .goal-row-info'))icon.remove();
    for(const table of root.querySelectorAll('.score-summary-table')){if(table.closest('.traffic-count-fold'))continue;const wrapper=table.parentElement?.classList.contains('table-scroll')?table.parentElement:table,fold=table.ownerDocument.createElement('details'),summary=table.ownerDocument.createElement('summary');fold.className='traffic-count-fold';summary.textContent='Traffic-light endpoint counts';wrapper.before(fold);fold.append(summary,wrapper);}
  }
  function organizeScorecards(root){
    for(const section of root.querySelectorAll('[data-scorecard-construction],[data-report-fold="scorecard-details"]')){
      if(section.dataset.scorecardOrganized){const method=section.querySelector('.scorecard-method');if(method&&!/score curves/i.test(method.textContent)){const p=section.ownerDocument.createElement('p');p.textContent='Saved score curves, weights and thresholds are retained. Missing or unmapped endpoints contribute zero points. Native technical-report compliance scores remain separate.';method.append(p);}if(!section.dataset.scorecardReady){section.setAttribute('open','');section.dataset.scorecardReady='true';}continue;}
      const content=section.querySelector(':scope > .report-fold-content'),endpoint=content?.querySelector('.scorecard-endpoint-table,.dosimetric-table');if(!content||!endpoint)continue;
      let endpointFold=endpoint.closest('details');const countFold=content.querySelector('.traffic-count-fold');
      if(!endpointFold||endpointFold===section){const wrapper=endpoint.closest('.endpoint-experiment-tables')||endpoint.parentElement,fold=section.ownerDocument.createElement('details'),summary=section.ownerDocument.createElement('summary');fold.setAttribute('data-report-fold','dosimetric-endpoints');summary.textContent=`Endpoint result table (${endpoint.querySelectorAll('tbody tr').length})`;wrapper.before(fold);fold.append(summary,wrapper);endpointFold=fold;}

      const doc=section.ownerDocument,intro=[...content.children].find(e=>e.tagName==='P'),name=intro?.querySelector('strong')?.textContent.trim()||'Scorecard',count=endpointFold.querySelector('summary')?.textContent.match(/\((\d+)\)/)?.[1]||endpoint.querySelectorAll('tbody tr').length;
      const direct=node=>{while(node?.parentElement!==content&&node?.parentElement)node=node.parentElement;return node;},endpointBlock=direct(endpointFold),countBlock=countFold?direct(countFold):null;
      section.dataset.scorecardOrganized='true';section.dataset.scorecardReady='true';section.setAttribute('open','');section.setAttribute('data-report-subsection-label','Dosimetric results');section.open=true;
      const heading=section.querySelector(':scope > summary h3');if(heading)heading.textContent='Dosimetric results';
      const caption=doc.createElement('p');caption.className='scorecard-caption';caption.textContent=`${name} · ${count} endpoints.`;
      endpointFold.querySelector('summary').textContent=`Endpoint result table (${count})`;endpointFold.open=false;endpointFold.removeAttribute('open');
      for(const h of endpointBlock.querySelectorAll('h3,h4'))if(['Scorecard details','Scorecard endpoint audit'].includes(h.textContent.trim()))h.remove();
      for(const p of endpointFold.querySelectorAll(':scope > p'))if(/^These rows/.test(p.textContent.trim()))p.remove();
      if(countFold){countFold.querySelector('summary').textContent='Endpoint count summary';countFold.open=false;}
      const method=doc.createElement('details'),summary=doc.createElement('summary');method.className='scorecard-method';summary.textContent='Scoring method';method.append(summary);
      if(intro){const text=intro.textContent,split=text.indexOf('Imported or selected');intro.textContent=split>=0?text.slice(split):'Saved score curves, weights and thresholds are retained. The endpoint count summary classifies results as goal, acceptable variation or deviation; missing or unmapped endpoints contribute zero points. Native technical-report compliance scores remain separate.';method.append(intro);}
      for(const footnote of endpointFold.querySelectorAll('.endpoint-table-footnote'))method.append(footnote);
      content.prepend(caption);content.append(endpointBlock);if(countBlock&&countBlock!==endpointBlock)content.append(countBlock);content.append(method);
    }
  }

  function cleanEndpointNotes(root){for(const note of root.querySelectorAll('.two-size-endpoint-grid>div>p')){const parts=note.textContent.split('·').map(s=>s.trim()),goal=parts.find(s=>/^goal\s/i.test(s)),acceptable=parts.find(s=>/^(?:acceptable|variation)\s/i.test(s));if(goal){const text=goal.replace(/^goal/i,'Goal')+(acceptable?' · '+acceptable.replace(/^(acceptable|variation)/i,'Acceptable'):'');if(text!==note.textContent)note.textContent=text;}}}
  function endpointPanels(root){
    for(const holder of root.querySelectorAll('.clinical-goal-comparison')){
      if(holder.querySelector('.two-size-endpoint-grid'))continue;const original=holder.querySelector('svg');if(!original)continue;const groups=[...original.querySelectorAll('.clinical-goal-panel')];if(!groups.length)continue;
      const doc=holder.ownerDocument,headingTexts=[...original.children].filter(e=>e.tagName.toLowerCase()==='text');
      const titles=groups.map(g=>[...g.children].filter(e=>e.tagName.toLowerCase()==='text')[0]);if(titles.some(t=>!t))continue;
      const centers=[...new Set(titles.map(t=>Number(t.getAttribute('x'))))].sort((a,b)=>a-b),ys=[...new Set(titles.map(t=>Number(t.getAttribute('y'))))].sort((a,b)=>a-b);
      const width=centers.length>1?centers[1]-centers[0]:original.viewBox?.baseVal?.width||Number(original.getAttribute('viewBox').split(/\s+/)[2]),pitch=ys.length>1?ys[1]-ys[0]:238;
      const grid=doc.createElement('div');grid.className='two-size-endpoint-grid';
      for(const group of groups){const texts=[...group.children].filter(e=>e.tagName.toLowerCase()==='text'),title=texts[0],description=texts[1];if(!description)continue;
        const center=Number(title.getAttribute('x')),top=Number(title.getAttribute('y')),card=doc.createElement('div'),heading=doc.createElement('strong'),note=doc.createElement('p'),svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');heading.textContent=title.textContent;note.textContent=description.textContent.replace(/^Goal\s+\d+\s*·\s*(?:lower|higher) is better\s*·\s*goal\s*/i,'Goal ').replace(/\s*·\s*variation\s*/i,' · Acceptable ');svg.setAttribute('viewBox',`${center-width/2} ${top+23} ${width} ${pitch-54}`);svg.setAttribute('role','img');svg.setAttribute('aria-label',title.textContent);title.remove();description.remove();svg.append(group);card.append(heading,note,svg);grid.append(card);
      }
      const nodes=[];if(headingTexts[1]){const p=doc.createElement('p');p.textContent=headingTexts[1].textContent;nodes.push(p);}nodes.push(grid);if(headingTexts.length>2){const p=doc.createElement('p');p.textContent=headingTexts.at(-1).textContent;nodes.push(p);}original.replaceWith(...nodes);
    }
  }
  function compactDvh(root){for(const card of root.querySelectorAll('.dvh-unified')){if(card.querySelector('.dvh-compact-layout'))continue;const controls=card.querySelector('.dvh-toggle-panel'),chart=card.querySelector('.unified-dvh-chart');if(!controls||!chart)continue;const doc=card.ownerDocument,caption=card.querySelector('figcaption');if(caption){const details=doc.createElement('details'),summary=doc.createElement('summary'),body=doc.createElement('div');details.className='dvh-reading-help';summary.textContent='Protocol and viewing instructions';body.innerHTML=caption.innerHTML;details.append(summary,body);caption.replaceWith(details);}for(const label of controls.querySelectorAll('.dvh-plan-toggles label')){const span=label.querySelector('span');if(span){label.title=span.textContent;span.textContent=span.textContent.replace(' · modulation ',' · ');}}const help=controls.querySelector('.dvh-structure-actions p');if(help)help.textContent='Double-click a plan or structure to hide the others.';const layout=doc.createElement('div');layout.className='dvh-compact-layout';controls.before(layout);layout.append(controls,chart);}}
  function sizeSvg(root){
    for(const table of root.querySelectorAll('.dosimetric-table,.scorecard-endpoint-table')){
      if(table.getAttribute('data-endpoint-widths')==='balanced')continue;
      const headers=[...table.querySelectorAll('.plan-result-heading')];if(!headers.length)continue;
      for(let pass=0;pass<3;pass++){
        const widths=headers.map(e=>e.getBoundingClientRect().width),max=Math.ceil(Math.max(...widths));if(!max||Math.max(...widths)-Math.min(...widths)<.5)break;
        const cells=[...headers,...table.querySelectorAll('tbody td[class*="attainment-"]')];
        for(const cell of cells)for(const property of ['width','min-width','max-width'])cell.style.setProperty(property,max+'px','important');
      }
    }
for(const svg of root.querySelectorAll('svg')){if(svg.classList.contains('field-icon'))continue;for(const text of svg.querySelectorAll('text')){const m=text.getScreenCTM?.();if(!m)continue;const scale=Math.hypot(m.a,m.b);if(!scale)continue;const size=(graphPt*96/72)/scale;text.style.setProperty('font-size',size+'px','important');for(const t of text.querySelectorAll('tspan'))t.style.setProperty('font-size',size+'px','important');}if(svg.closest('.two-size-endpoint-grid'))for(const text of svg.querySelectorAll('text')){if(text.hasAttribute('transform'))continue;if(!text.dataset.originalX)text.dataset.originalX=text.getAttribute('x');text.setAttribute('x',text.dataset.originalX);const box=svg.viewBox.baseVal,bounds=text.getBBox(),right=box.x+box.width-3;if(bounds.x+bounds.width>right)text.setAttribute('x',Number(text.dataset.originalX)-(bounds.x+bounds.width-right));}}}
  function normalizeLibraryNavigation(root){
    const header=root.querySelector('header');if(!header)return;
    const links=[...root.querySelectorAll('a')].filter(a=>/^(?:←\s*)?(?:Back to )?case library$/i.test(a.textContent.trim()));
    const href=root.body?.dataset.libraryUrl||root.dataset?.libraryUrl||links[0]?.getAttribute('href');if(!href)return;
    const doc=header.ownerDocument;let nav=root.querySelector('nav.library-return');
    if(!nav){nav=doc.createElement('nav');nav.className='library-return';}
    nav.setAttribute('aria-label','Case library');let link=nav.querySelector('a');if(!link){link=doc.createElement('a');nav.append(link);}
    if(link.getAttribute('href')!==href)link.setAttribute('href',href);
    if(link.textContent!=='← Back to case library')link.textContent='← Back to case library';
    link.removeAttribute('target');
    for(const old of links){if(old===link)continue;const parent=old.parentElement;old.remove();if(parent&&['P','NAV'].includes(parent.tagName)&&!parent.textContent.trim()&&!parent.children.length)parent.remove();}
    if(header.previousElementSibling!==nav)header.before(nav);
  }
  function normalizeUseBanner(root){
    const header=root.querySelector('header');if(!header)return;
    const panel=header.querySelector('.publication-panel');
    if(panel){for(const selector of ['.publication-use-note,.report-use-disclaimer','.publication-technology-note']){const item=header.querySelector(selector);if(item&&item.parentElement!==panel)panel.append(item);}return;}
    const note=header.querySelector('.publication-use-note,.report-use-disclaimer');if(!note)return;
    note.classList.add('publication-use-note','report-use-disclaimer');note.setAttribute('role','note');
    const eyebrow=header.querySelector('.eyebrow');
    if(eyebrow&&eyebrow.nextElementSibling!==note)eyebrow.after(note);
    const technology=header.querySelector('.publication-technology-note');
    if(technology&&note.nextElementSibling!==technology)note.after(technology);
  }
  function initialize(root){if(!root?.querySelectorAll)return;const foldStates=[...root.querySelectorAll('details')].map(n=>[n,n.hasAttribute('open')]);normalizeUseBanner(root);normalizeLibraryNavigation(root);normalizeTables(root);organizeScorecards(root);endpointPanels(root);cleanEndpointNotes(root);compactDvh(root);for(const [node,open]of foldStates)if(root.contains(node)){if(open)node.setAttribute('open','');else node.removeAttribute('open');}if(!global.document)return;
    const resize=()=>sizeSvg(root);if(global.ResizeObserver){const observer=new ResizeObserver(resize);for(const svg of root.querySelectorAll('svg'))if(!watched.has(svg)){watched.add(svg);observer.observe(svg);}}
    if(!observedRoots.has(root)){observedRoots.add(root);root.addEventListener?.('toggle',resize,true);if(global.MutationObserver)new MutationObserver(records=>{if(pending||!records.some(r=>r.addedNodes.length))return;pending=true;requestAnimationFrame(()=>{pending=false;initialize(root);});}).observe(root,{childList:true,subtree:true});}
    resize();
  }
  global.DmatReportFormat={initialize,bodyPt,graphPt,headingPt,css,runtimeSource:()=>`(${install.toString()})(globalThis);`};
  if(global.document){const run=()=>{const report=document.querySelector('.web-report,.case-report');if(report)initialize(report);};if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run,{once:true});else run();}
})(globalThis);(function install(global){
'use strict';
const css="html{scroll-behavior:smooth}\n:is(body.web-report,.case-report) header{padding-bottom:20px;border-bottom:0}\n:is(body.web-report,.case-report) header h1{font-size:28px!important;line-height:1.25!important;margin:12px 0 8px}\n:is(body.web-report,.case-report) header .subtitle{margin:0 0 22px;color:#59616a}\n:is(body.web-report,.case-report) header .publication-panel{margin:20px 0 0;border:1px solid #dce1e5;border-left:3px solid #ec6602;background:#f7f8f9;padding:16px 20px}\n:is(body.web-report,.case-report) header .publication-panel .report-use-disclaimer{border:0!important;background:transparent!important;padding:0!important;margin:0 0 10px!important;color:#424950!important;font-weight:400}\n:is(body.web-report,.case-report) header .publication-panel .publication-technology-note{margin:0!important}\n:is(body.web-report,.case-report) .report-section-nav{position:sticky;top:0;z-index:100;display:flex;gap:4px;overflow-x:auto;background:#fff;border-top:1px solid #dce1e5;border-bottom:1px solid #dce1e5;padding:8px 0;margin:8px 0 28px;scrollbar-width:thin}\n:is(body.web-report,.case-report) .report-section-nav a{display:block;flex:0 0 auto;padding:9px 12px;text-decoration:none;color:#4b535b;font-size:14px!important;line-height:1.4!important;border-bottom:2px solid transparent}\n:is(body.web-report,.case-report) .report-section-nav a:hover{background:#f4f5f6;color:#222}\n:is(body.web-report,.case-report) .report-section-nav a[aria-current]{color:#a44600;border-bottom-color:#ec6602;background:#fff7f0}\n:is(body.web-report,.case-report) .report-section-nav a:focus-visible,:is(body.web-report,.case-report) summary:focus-visible{outline:2px solid #a44600;outline-offset:3px}\n:is(body.web-report,.case-report)>section[data-report-section]{margin:0 0 36px;padding-top:18px;border-top:1px solid #e2e6e9;scroll-margin-top:90px}\n:is(body.web-report,.case-report)>section[data-report-section]>details>summary{padding:8px 0 14px}\n:is(body.web-report,.case-report) details>summary{cursor:pointer;padding-top:8px;padding-bottom:8px}\n:is(body.web-report,.case-report) details>summary:hover{background:#fafbfc}\n:is(body.web-report,.case-report) .report-fold-content{padding-top:14px;padding-bottom:8px}\n:is(body.web-report,.case-report) :is(.clinical-goal-comparison,.dvh-unified,.dvh-compact-layout,.dose-volume-card,.dose-sync-card,.spec-card){border-color:#dce1e5!important}\n:is(body.web-report,.case-report) .clinical-goal-comparison{padding:14px}\n:is(body.web-report,.case-report) .dvh-compact-layout{padding:16px}\n:is(body.web-report,.case-report) .dose-card-controls{padding:5px 6px}\n:is(body.web-report,.case-report) .publication-reference{border-top:1px solid #e2e6e9;padding-top:16px}\n@media(max-width:720px){:is(body.web-report,.case-report) header h1{font-size:24px!important}:is(body.web-report,.case-report) .report-section-nav{margin-bottom:20px}:is(body.web-report,.case-report) .report-section-nav a{padding:8px 10px}:is(body.web-report,.case-report) header .publication-panel{padding:14px}:is(body.web-report,.case-report) .dvh-compact-layout{padding:10px}}\n@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}\n/* Apply the same hierarchy when supporting sections are expanded. */\n:is(body.web-report,.case-report) .report-fold-content>details,\n:is(body.web-report,.case-report) .dvh-reading-help{margin:14px 0;border:1px solid #dce1e5;background:#fff}\n:is(body.web-report,.case-report) .report-fold-content>details>summary,\n:is(body.web-report,.case-report) .dvh-reading-help>summary{padding:12px 14px;background:#f7f8f9;border-bottom:1px solid transparent;min-height:44px}\n:is(body.web-report,.case-report) .report-fold-content>details[open]>summary,\n:is(body.web-report,.case-report) .dvh-reading-help[open]>summary{border-bottom-color:#dce1e5}\n:is(body.web-report,.case-report) .report-fold-content>details>summary:hover,\n:is(body.web-report,.case-report) .dvh-reading-help>summary:hover{background:#eef1f3}\n:is(body.web-report,.case-report) .report-fold-content>details>.report-fold-content{padding:16px}\n:is(body.web-report,.case-report) .report-fold-content>details>p,\n:is(body.web-report,.case-report) .report-fold-content>details>ul,\n:is(body.web-report,.case-report) .report-fold-content>details>ol{margin:14px 16px}\n:is(body.web-report,.case-report) .report-fold-content>details>.table-scroll{padding:12px}\n:is(body.web-report,.case-report) .report-table-scroll{max-width:100%;overflow-x:auto;margin:14px 0;-webkit-overflow-scrolling:touch}\n:is(body.web-report,.case-report) [data-report-section=\"technical-details\"] .report-table-scroll{border:1px solid #dce1e5}\n:is(body.web-report,.case-report) :is(.template-summary,.plan-comparison-table,.directive-table,.field-summary-table,.efficiency-table,.score-summary-table){border-color:#dce1e5!important;margin-top:12px;margin-bottom:18px}\n:is(body.web-report,.case-report) :is(.template-summary,.plan-comparison-table,.directive-table,.field-summary-table,.efficiency-table,.score-summary-table) :is(td,th){border-color:#dce1e5!important;padding:9px 12px!important;vertical-align:top}\n:is(body.web-report,.case-report) [data-report-section=\"technical-details\"] h3{margin-top:24px;margin-bottom:12px}\n:is(body.web-report,.case-report) [data-report-section=\"technical-details\"] summary h3{margin:0}\n:is(body.web-report,.case-report) [data-report-section=\"technical-details\"] :is(p,li){line-height:1.6!important}\n:is(body.web-report,.case-report) [data-report-section=\"technical-details\"] li+li{margin-top:8px}\n:is(body.web-report,.case-report) .bibliography{padding-left:24px}\n:is(body.web-report,.case-report) :is(.scorecard-method,.traffic-count-fold,.dvh-reading-help){border-color:#dce1e5!important}\n@media(max-width:720px){:is(body.web-report,.case-report) .report-fold-content>details>.report-fold-content{padding:12px}:is(body.web-report,.case-report) :is(.template-summary,.plan-comparison-table,.directive-table,.field-summary-table,.efficiency-table,.score-summary-table) :is(td,th){padding:8px!important}}\n/* Neutral table framing keeps the scientific result colors prominent. */\n:is(body.web-report,.case-report) table{border-color:#dce1e5!important;border-top:3px solid #ec6602!important}\n:is(body.web-report,.case-report) table th,:is(body.web-report,.case-report) table td{border-color:#dce1e5!important}\n:is(body.web-report,.case-report) table thead th{background:#e9eef2!important;color:#26323b!important;border-color:#cdd6dd!important;text-shadow:none!important;padding:13px 14px!important}\n:is(body.web-report,.case-report) table thead .endpoint-plan-group-heading{background:#dde5eb!important}\n:is(body.web-report,.case-report) table thead .endpoint-plan-group-heading:last-child{background:#edf1f4!important}\n:is(body.web-report,.case-report) table tbody th{background:#f3f5f6!important;color:#26323b!important}\n:is(body.web-report,.case-report) table tbody td:not(.attainment-green):not(.attainment-yellow):not(.attainment-red):not(.attainment-gray){background:#fff!important;color:#26323b!important}\n:is(body.web-report,.case-report) table tbody tr:nth-child(even) td:not(.attainment-green):not(.attainment-yellow):not(.attainment-red):not(.attainment-gray){background:#f4f6f7!important}\n:is(body.web-report,.case-report) table :is(td,th){padding:11px 14px!important}\n:is(body.web-report,.case-report) .dosimetric-table tbody tr.endpoint-data-row :is(td,th){border-bottom-color:#dce1e5!important}\n:is(body.web-report,.case-report) .dosimetric-table tbody tr.report-structure-start :is(td,th){border-top:2px solid #b9c2c9!important}\n/* Breathing room in both expanded content and collapsed-section headers. */\n:is(body.web-report,.case-report) header .publication-panel{padding:20px 24px}\n:is(body.web-report,.case-report) .report-fold-content>details>summary,\n:is(body.web-report,.case-report) .dvh-reading-help>summary{padding:14px 18px}\n:is(body.web-report,.case-report) .report-fold-content>details>.report-fold-content{padding:20px 24px}\n:is(body.web-report,.case-report) .report-fold-content>details>.table-scroll{padding:18px}\n:is(body.web-report,.case-report) .clinical-goal-comparison{padding:20px}\n:is(body.web-report,.case-report) .dvh-compact-layout{padding:20px;gap:22px}\n:is(body.web-report,.case-report) .spec-card{padding:18px}\n:is(body.web-report,.case-report) .report-table-scroll{padding:14px}\n:is(body.web-report,.case-report) .scorecard-method>p,\n:is(body.web-report,.case-report) .scorecard-method>ul,\n:is(body.web-report,.case-report) .dvh-reading-help>p,\n:is(body.web-report,.case-report) .dvh-reading-help>ul{margin:16px 20px}\n@media(max-width:720px){\n :is(body.web-report,.case-report) header .publication-panel{padding:16px}\n :is(body.web-report,.case-report) .report-fold-content>details>.report-fold-content{padding:16px}\n :is(body.web-report,.case-report) .report-fold-content>details>.table-scroll,:is(body.web-report,.case-report) .report-table-scroll{padding:12px}\n :is(body.web-report,.case-report) .clinical-goal-comparison,:is(body.web-report,.case-report) .dvh-compact-layout{padding:14px}\n :is(body.web-report,.case-report) table :is(td,th),:is(body.web-report,.case-report) table thead th{padding:10px 12px!important}\n}\n/* One section boundary; shared full-width table alignment inside it. */\n:is(body.web-report,.case-report) .spec-card{border:0!important;background:transparent;padding:0!important;margin:22px 0}\n:is(body.web-report,.case-report) .spec-card+.spec-card{border-top:1px solid #e2e6e9!important;padding-top:20px!important}\n:is(body.web-report,.case-report) .spec-card h3{margin-top:0}\n:is(body.web-report,.case-report) .report-table-scroll,\n:is(body.web-report,.case-report) [data-report-section=\"technical-details\"] .report-table-scroll{border:0!important;padding:0!important;margin:14px 0;width:100%;max-width:100%;box-sizing:border-box}\n:is(body.web-report,.case-report) :is(.table-scroll,.efficiency-table-wrap,.field-summary-scroll){width:100%;max-width:100%;box-sizing:border-box}\n:is(body.web-report,.case-report) table,\n:is(body.web-report,.case-report) table.score-summary-table,\n:is(body.web-report,.case-report) table.template-summary,\n:is(body.web-report,.case-report) table.efficiency-table,\n:is(body.web-report,.case-report) table.dosimetric-table{width:100%!important;min-width:100%!important;max-width:none!important;margin-left:0!important;margin-right:0!important;box-sizing:border-box}\n:is(body.web-report,.case-report) .report-fold-content>details>.table-scroll{padding:18px!important}\n:is(body.web-report,.case-report) .score-summary-table .score-summary-value{background:var(--report-row-background,#fff)!important}\n/* Remove redundant inner frames without removing scrolling or table gridlines. */\n:is(body.web-report,.case-report) [data-report-section=\"technical-details\"] :is(.table-scroll,.field-summary-scroll,.plan-comparison-scroll,.plan-specification-comparison,.reported-field-display,.spec-grid,.report-composable-subsection){border:0!important;box-shadow:none!important;background:transparent}\n:is(body.web-report,.case-report) [data-report-section=\"technical-details\"] :is(.table-scroll,.field-summary-scroll,.plan-comparison-scroll){padding:0!important}\n:is(body.web-report,.case-report) .spec-card{box-shadow:none!important}\n:is(body.web-report,.case-report) .report-fold-content>details .report-table-scroll{border:0!important;box-shadow:none!important}\n/* Text bodies inside disclosure boxes need their own inset, not just summary padding. */\n:is(body.web-report,.case-report) details.dvh-reading-help>div{padding:18px 20px!important;margin:0!important;line-height:1.6!important;box-sizing:border-box}\n:is(body.web-report,.case-report) details.dvh-reading-help>summary{padding:14px 20px!important}\n:is(body.web-report,.case-report) details.scorecard-method>div{padding:18px 20px!important;box-sizing:border-box}\n:is(body.web-report,.case-report) details.dvh-reading-help{overflow:hidden}\n@media(max-width:720px){:is(body.web-report,.case-report) details.dvh-reading-help>div,:is(body.web-report,.case-report) details.scorecard-method>div{padding:14px 16px!important}:is(body.web-report,.case-report) details.dvh-reading-help>summary{padding:12px 16px!important}}\n/* Native IOE goal status is encoded in text color; its row fills remain neutral. */\n:is(body.web-report,.case-report) table.technical-goal-table tbody td{background:var(--report-row-background,#fff)!important}\n/* References use neutral labels and notes, not orange status-like highlights. */\n:is(body.web-report,.case-report) .source-tag{display:inline-block;background:#edf1f4!important;color:#36434e!important;border:1px solid #dce1e5!important;padding:3px 7px;line-height:1.5}\n:is(body.web-report,.case-report) .privacy-note{background:#f6f8f9!important;color:#424950!important;border:1px solid #dce1e5!important;border-left:3px solid #b9c2c9!important;padding:14px 18px!important;margin-top:24px}\n:is(body.web-report,.case-report) [data-report-fold=\"scoring-references\"] table{border-top-color:#cbd4db!important}\n\n/* Reserve readable goal columns; let many-plan tables scroll instead of squeezing them. */\n:is(body.web-report,.case-report) table.dosimetric-table[data-endpoint-widths=\"balanced\"]{table-layout:fixed!important;width:100%!important;min-width:var(--endpoint-table-min-width)!important}\n:is(body.web-report,.case-report) table.dosimetric-table[data-endpoint-widths=\"balanced\"] :is(th,td){overflow-wrap:anywhere;white-space:normal}\n:is(body.web-report,.case-report) table.dosimetric-table[data-endpoint-widths=\"balanced\"] tbody td:nth-child(n+4):nth-child(-n+6){overflow-wrap:normal}\n\n:is(body.web-report,.case-report) .efficiency-footnotes{background:#f6f8f9!important;border:1px solid #dce1e5!important;border-left:3px solid #b9c2c9!important;padding:16px 20px!important;color:#424950}\n:is(body.web-report,.case-report) .dvh-toggle-panel{background:#f6f8f9!important;border:1px solid #dce1e5!important;padding:16px!important}\n\n:is(body.web-report,.case-report) :is(.dvh-plan-actions,.dvh-structure-actions){display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 12px}\n:is(body.web-report,.case-report) .dvh-structure-actions p{flex-basis:100%;margin:0 0 4px}\n:is(body.web-report,.case-report) :is(.dvh-plan-actions,.dvh-structure-actions) button{min-height:36px;padding:6px 12px;border:1px solid #b9c2c9;background:#fff;color:#36434e;cursor:pointer}\n:is(body.web-report,.case-report) :is(.dvh-plan-actions,.dvh-structure-actions) button:hover{background:#e9eef2}\n:is(body.web-report,.case-report) :is(.dvh-plan-actions,.dvh-structure-actions) button:focus-visible{outline:2px solid #a44600;outline-offset:2px}\n\n:is(body.web-report,.case-report) .dvh-fast-tooltip,body .dvh-fast-tooltip{position:fixed;z-index:10000;pointer-events:none;max-width:min(360px,calc(100vw - 16px));padding:8px 11px;border:1px solid #bbc5cd;border-radius:3px;background:#fff;color:#26323b;font:13px/1.4 Arial,sans-serif!important;white-space:pre-line;overflow-wrap:anywhere;box-shadow:0 2px 8px #0002}\n.dvh-fast-tooltip[hidden]{display:none!important}\n\n/* Identical action rows for plans and structures, regardless of legacy flex rules. */\n:is(body.web-report,.case-report) .dvh-toggle-panel :is(.dvh-plan-actions,.dvh-structure-actions){display:grid!important;grid-template-columns:68px 68px!important;justify-content:start!important;align-items:start!important;gap:8px!important;margin:8px 0 12px!important;width:100%!important}\n:is(body.web-report,.case-report) .dvh-toggle-panel .dvh-structure-actions p{grid-column:1 / -1!important;margin:0 0 4px!important;width:100%!important}\n:is(body.web-report,.case-report) .dvh-toggle-panel :is(.dvh-plan-actions,.dvh-structure-actions) button{width:68px!important;min-width:68px!important;max-width:68px!important;height:36px!important;min-height:36px!important;margin:0!important;padding:6px 8px!important;justify-self:start!important;box-sizing:border-box!important;white-space:nowrap!important;text-align:center!important}\n:is(body.web-report,.case-report) .dvh-toggle-panel :is(.dvh-plan-actions,.dvh-structure-actions) button[data-dvh-bulk-visible=\"true\"]{grid-column:1!important}\n:is(body.web-report,.case-report) .dvh-toggle-panel :is(.dvh-plan-actions,.dvh-structure-actions) button[data-dvh-bulk-visible=\"false\"]{grid-column:2!important}\n\n/* Subsection disclosure bars remain visually subordinate to numbered sections. */\n:is(body.web-report,.case-report) .report-fold-content details > summary{padding:8px 14px!important;min-height:40px!important;box-sizing:border-box;line-height:1.3!important}\n:is(body.web-report,.case-report) .report-fold-content details > summary :is(h3,h4,h5,h6){margin:0!important;font-size:14pt!important;line-height:1.3!important}\n:is(body.web-report,.case-report) .report-fold-content details > summary :is(h3,h4,h5,h6) *{font-size:inherit!important;line-height:inherit!important}\n";


 function balanceEndpointWidths(root){
  for(const table of root.querySelectorAll('.dosimetric-table')){
   const plans=table.querySelectorAll('.plan-result-heading').length;if(!plans)continue;
   let group=table.querySelector(':scope > colgroup');
   if(!group){group=table.ownerDocument.createElement('colgroup');table.prepend(group);}
   const widths=[132,132,100,112,112,88,...Array(plans).fill(96)];
   if(group.children.length!==widths.length){group.replaceChildren(...widths.map(()=>table.ownerDocument.createElement('col')));}
   [...group.children].forEach((col,i)=>col.style.setProperty('width',widths[i]+'px'));
   table.setAttribute('data-endpoint-widths','balanced');
   table.style.setProperty('--endpoint-table-min-width',widths.reduce((a,b)=>a+b,0)+'px');
   for(const cell of table.querySelectorAll('th,td'))for(const prop of ['width','min-width','max-width'])cell.style.removeProperty(prop);
  }
 }


 function bindDvhIsolation(root){
  for(const viewer of root.querySelectorAll('.dvh-unified')){
   if(viewer.__consistentIsolation)continue;viewer.__consistentIsolation=true;
   viewer.addEventListener('dblclick',event=>{
    const target=event.target;
    if(target.matches?.('[data-dvh-label-toggle]'))return;
    const label=target.closest?.('.dvh-plan-toggles label,.dvh-structure-toggles label');if(!label)return;
    const input=label.querySelector('[data-dvh-plan-toggle],[data-dvh-structure-toggle]');if(!input||input.disabled)return;
    event.preventDefault();event.stopImmediatePropagation();
    const isPlan=input.hasAttribute('data-dvh-plan-toggle'),key=isPlan?'data-dvh-plan-toggle':'data-dvh-structure-toggle';
    for(const candidate of viewer.querySelectorAll('['+key+']'))candidate.checked=candidate===input&&!candidate.disabled;
    if(!isPlan)for(const candidate of viewer.querySelectorAll('[data-dvh-label-toggle]'))candidate.checked=!candidate.disabled&&candidate.getAttribute('data-dvh-label-toggle')===input.getAttribute(key);
    delete viewer.dataset.dvhObjectiveFocus;
    input.dispatchEvent(new input.ownerDocument.defaultView.Event('change',{bubbles:true}));
   },true);
  }
 }
 function updateDvhInstructions(root){
  for(const note of root.querySelectorAll('.dvh-structure-actions p,.dvh-toggle-instructions')){
   const text='Double-click a plan or structure to hide the others.';if(note.textContent!==text)note.textContent=text;
   const panel=note.closest('.dvh-toggle-panel');if(panel){note.className='dvh-toggle-instructions';note.style.gridColumn='1 / -1';note.style.margin='0 0 8px';if(panel.firstElementChild!==note)panel.prepend(note);}
  }
  const replace=text=>text.replace(/double-clicking it (?:turns on all structures|isolates that structure and its first displayed objective)/g,'double-clicking a plan or structure name or checkbox hides the others in that group');
  const visit=node=>{if(node.nodeType===3){const text=replace(node.textContent);if(text!==node.textContent)node.textContent=text;}else for(const child of [...node.childNodes])visit(child);};
  for(const note of root.querySelectorAll('.dvh-reading-help,figure.dvh-unified>figcaption'))visit(note);
  for(const input of root.querySelectorAll('[data-dvh-plan-toggle],[data-dvh-structure-toggle]'))input.title='Toggle visibility; double-click to hide others in this group';
 }


 function installDvhBulkControls(root){
  for(const viewer of root.querySelectorAll('.dvh-unified')){
   for(const group of ['plan','structure']){
    const list=viewer.querySelector('.dvh-'+group+'-toggles');if(!list)continue;
    let actions=viewer.querySelector('.dvh-'+group+'-actions');
    if(!actions){actions=viewer.ownerDocument.createElement('div');actions.className='dvh-'+group+'-actions';list.before(actions);}
    for(const on of [true,false]){
     const legacy=group==='plan'?'data-dvh-plan-all-'+(on?'on':'off'):'data-dvh-all-'+(on?'on':'off');
     let button=actions.querySelector('['+legacy+']');
     if(!button){button=viewer.ownerDocument.createElement('button');button.type='button';button.setAttribute(legacy,'');if(on&&actions.querySelector('button'))actions.querySelector('button').before(button);else actions.append(button);}
     button.textContent=on?'All on':'All off';button.setAttribute('data-dvh-bulk-group',group);button.setAttribute('data-dvh-bulk-visible',String(on));
     button.setAttribute('aria-label','Turn '+(on?'on':'off')+' all DVH '+(group==='plan'?'plans':'structures and constraint labels'));
    }
   }
  }
 }
 function bindDvhBulkControls(root){
  for(const viewer of root.querySelectorAll('.dvh-unified')){
   if(viewer.__bulkControlsBound)continue;viewer.__bulkControlsBound=true;
   viewer.addEventListener('click',event=>{
    const button=event.target.closest?.('button[data-dvh-bulk-group]');if(!button||!viewer.contains(button))return;
    event.preventDefault();event.stopImmediatePropagation();
    const group=button.getAttribute('data-dvh-bulk-group'),on=button.getAttribute('data-dvh-bulk-visible')==='true';
    const inputs=[...viewer.querySelectorAll(group==='plan'?'[data-dvh-plan-toggle]':'[data-dvh-structure-toggle],[data-dvh-label-toggle]')];
    for(const input of inputs)input.checked=on&&!input.disabled;
    delete viewer.dataset.dvhObjectiveFocus;
    if(inputs[0])inputs[0].dispatchEvent(new inputs[0].ownerDocument.defaultView.Event('change',{bubbles:true}));
   },true);
  }
 }


 function dvhAxes(svg){
  const lines=[...svg.querySelectorAll(':scope > line')].map(n=>Object.fromEntries(['x1','x2','y1','y2'].map(k=>[k,Number(n.getAttribute(k))])));
  const h=lines.filter(n=>n.y1===n.y2&&n.x2>n.x1),v=lines.filter(n=>n.x1===n.x2&&n.y2>n.y1);if(h.length<2||v.length<2)return null;
  const left=Math.min(...h.map(n=>n.x1)),right=Math.max(...h.map(n=>n.x2)),top=Math.min(...v.map(n=>n.y1)),bottom=Math.max(...v.map(n=>n.y2));
  const ticks=[...svg.querySelectorAll(':scope > text')].filter(n=>/^\d+(\.\d+)?$/.test(n.textContent.trim()));
  const xt=ticks.filter(n=>Number(n.getAttribute('y'))>bottom&&Number(n.getAttribute('x'))>=left).sort((a,b)=>Number(a.getAttribute('x'))-Number(b.getAttribute('x')));
  if(xt.length<2)return null;return{left,right,top,bottom,min:Number(xt[0].textContent),max:Number(xt.at(-1).textContent),x0:Number(xt[0].getAttribute('x')),x1:Number(xt.at(-1).getAttribute('x'))};
 }
 function nearestDvhPoint(svg,x,y,preferred=null){
  let best=null;const seen=new Set(),viewer=svg.closest('.dvh-unified'),states=new Map([...viewer.querySelectorAll('[data-dvh-plan-toggle],[data-dvh-structure-toggle]')].map(n=>[n.hasAttribute('data-dvh-plan-toggle')?'plan:'+n.getAttribute('data-dvh-plan-toggle'):'structure:'+n.getAttribute('data-dvh-structure-toggle'),n.checked]));
  for(const curve of svg.querySelectorAll('path[data-dvh-plan][data-dvh-structure]')){
   const key=curve.getAttribute('data-dvh-plan')+'|'+curve.getAttribute('data-dvh-structure');if(seen.has(key))continue;
   if(states.get('plan:'+curve.getAttribute('data-dvh-plan'))===false||states.get('structure:'+curve.getAttribute('data-dvh-structure'))===false||curve.style.display==='none')continue;
   seen.add(key);const data=curve.getAttribute('d')||'';if(curve.__snapData!==data){curve.__snapData=data;curve.__snapPoints=[...data.matchAll(/[ML]\s*(-?\d*\.?\d+(?:e[-+]?\d+)?)[,\s]+(-?\d*\.?\d+(?:e[-+]?\d+)?)/gi)].map(m=>[Number(m[1]),Number(m[2])]);}
   const points=curve.__snapPoints;for(let i=1;i<points.length;i++){const [ax,ay]=points[i-1],[bx,by]=points[i];if(x<Math.min(ax,bx)||x>Math.max(ax,bx))continue;const cy=bx===ax?Math.max(Math.min(ay,by),Math.min(Math.max(ay,by),y)):ay+(by-ay)*(x-ax)/(bx-ax);const distance=Math.abs(cy-y),preferredKey=preferred&&preferred.getAttribute('data-dvh-plan')+'|'+preferred.getAttribute('data-dvh-structure');const priority=key===preferredKey?0:1;if(!best||priority<best.priority||(priority===best.priority&&distance<best.distance))best={x,y:cy,curve,distance,priority};}
  }return best;
 }
 function bindDvhTooltips(root){
  const doc=root.ownerDocument;
  for(const viewer of root.querySelectorAll('.dvh-unified')){
   if(viewer.__snappedTooltipBound)continue;viewer.__snappedTooltipBound=true;
   for(const title of viewer.querySelectorAll('svg title')){const target=title.parentElement,text=title.textContent.trim();if(text){target.setAttribute('data-dvh-fast-tooltip',text);if(!target.hasAttribute('aria-label'))target.setAttribute('aria-label',text);title.remove();}}
   const svg=viewer.querySelector('svg.unified-dvh-chart'),axes=svg&&dvhAxes(svg);
   const names=attr=>new Map([...viewer.querySelectorAll('['+attr+']')].map(n=>[n.getAttribute(attr),n.closest('label')?.querySelector('span:last-child')?.textContent.trim()||n.getAttribute('aria-label')||n.getAttribute(attr)]));
   const plans=names('data-dvh-plan-toggle'),structures=names('data-dvh-structure-toggle');
   let tip=null,overlay=null;
   const hide=()=>{if(tip)tip.hidden=true;if(overlay)overlay.setAttribute('display','none');};
   function cross(x,y){
    if(!overlay){overlay=doc.createElementNS('http://www.w3.org/2000/svg','g');overlay.setAttribute('class','dvh-crosshair');overlay.setAttribute('pointer-events','none');overlay.setAttribute('aria-hidden','true');const make=tag=>doc.createElementNS('http://www.w3.org/2000/svg',tag);overlay.append(make('line'),make('line'));for(let i=0;i<2;i++){const group=make('g');group.append(make('rect'),make('text'));overlay.append(group);}svg.append(overlay);}
    overlay.removeAttribute('display');const lines=overlay.querySelectorAll(':scope > line');
    for(const [line,coords]of [[lines[0],{x1:x,x2:x,y1:axes.top,y2:axes.bottom}],[lines[1],{x1:axes.left,x2:axes.right,y1:y,y2:y}]]){for(const[k,v]of Object.entries(coords))line.setAttribute(k,String(v));line.setAttribute('stroke','#52647a');line.setAttribute('stroke-dasharray','4 4');line.setAttribute('stroke-width','1');}
    const dose=axes.min+(x-axes.x0)/(axes.x1-axes.x0)*(axes.max-axes.min),volume=(axes.bottom-y)/(axes.bottom-axes.top)*100;
    const labels=[...overlay.querySelectorAll(':scope > g')];for(const [i,label]of labels.entries()){const text=label.querySelector('text'),rect=label.querySelector('rect'),lx=i?axes.left-36:Math.max(axes.left+36,Math.min(axes.right-36,x)),ly=i?Math.max(axes.top+12,Math.min(axes.bottom-12,y)):axes.bottom+25;rect.setAttribute('x',lx-35);rect.setAttribute('y',ly-12);rect.setAttribute('width','70');rect.setAttribute('height','24');rect.setAttribute('fill','#fff');rect.setAttribute('stroke','#52647a');text.setAttribute('x',lx);text.setAttribute('y',ly+5);text.setAttribute('text-anchor','middle');text.setAttribute('fill','#26323b');text.style.setProperty('font-size','13px','important');text.textContent=i?volume.toFixed(1)+' %':dose.toFixed(2)+' Gy';}
    return{dose,volume};
   }
   viewer.addEventListener('pointermove',event=>{
    if(event.pointerType==='touch'||event.buttons){hide();return;}
    // Supersede legacy hover handlers embedded in older published reports.
    event.stopImmediatePropagation();let reading=null,snapped=null;
    if(svg&&axes&&svg.contains(event.target)&&!event.target.closest?.('.goal-label-group')){const matrix=svg.getScreenCTM?.();if(matrix){const p=svg.createSVGPoint();p.x=event.clientX;p.y=event.clientY;const q=p.matrixTransform(matrix.inverse());if(q.x>=axes.left&&q.x<=axes.right&&q.y>=axes.top&&q.y<=axes.bottom){snapped=nearestDvhPoint(svg,q.x,q.y,event.target.closest?.('path[data-dvh-plan][data-dvh-structure]'));if(snapped)reading=cross(snapped.x,snapped.y);}}}
    if(!reading&&overlay)overlay.setAttribute('display','none');
    const target=snapped?.curve||event.target.closest?.('[data-dvh-fast-tooltip],[data-dvh-plan][data-dvh-structure]');if(!target||!viewer.contains(target)){if(tip)tip.hidden=true;return;}
    const plan=plans.get(target.getAttribute('data-dvh-plan')),structure=structures.get(target.getAttribute('data-dvh-structure'));
    const message=plan&&structure?'Plan: '+plan+'\nStructure: '+structure+(reading?'\nDose: '+reading.dose.toFixed(2)+' Gy\nVolume: '+reading.volume.toFixed(1)+' %':''):target.getAttribute('data-dvh-fast-tooltip');if(!message){if(tip)tip.hidden=true;return;}
    if(!tip){tip=doc.createElement('div');tip.className='dvh-fast-tooltip';tip.setAttribute('role','tooltip');doc.body.append(tip);}tip.textContent=message;tip.hidden=false;
    const win=doc.defaultView,width=win.innerWidth||doc.documentElement.clientWidth,height=win.innerHeight||doc.documentElement.clientHeight,box=tip.getBoundingClientRect();let x=event.clientX+14,y=event.clientY+16;if(x+box.width>width-8)x=event.clientX-box.width-14;if(y+box.height>height-8)y=event.clientY-box.height-12;tip.style.left=Math.max(8,x)+'px';tip.style.top=Math.max(8,y)+'px';
   },true);
   for(const name of ['pointerleave','pointerdown','change'])viewer.addEventListener(name,hide);
   doc.defaultView.addEventListener('scroll',hide,true);doc.defaultView.addEventListener('resize',hide);doc.addEventListener('keydown',event=>{if(event.key==='Escape')hide();});
  }
 }

 function apply(root){
  const document=root.ownerDocument;
  if(root.matches?.('body.web-report,body.case-report'))for(const button of root.querySelectorAll('.comparison-table-copy-button,.comparison-table-copy,[data-copy-comparison-table]'))button.remove();
  if(!root.querySelector('section[data-report-section]'))return;
  let style=document.getElementById('report-polish-style');
  if(!style){style=document.createElement('style');style.id='report-polish-style';document.head.append(style);}if(style.textContent!==css)style.textContent=css;
  const header=root.querySelector('header'),panel=header?.querySelector('.publication-panel');
  if(panel){for(const selector of ['.publication-use-note','.publication-technology-note']){const n=header.querySelector(selector);if(n&&n.parentElement!==panel)panel.append(n);}}
  // Reuse the existing fold and its state; move related content without regrouping plots.
  const score=[...root.querySelectorAll('details')].find(n=>/^(Scorecard results|Scorecard details|Dosimetric results)$/.test(n.querySelector(':scope > summary')?.textContent.trim()));
  if(score){
   const title=score.querySelector(':scope > summary h3')||score.querySelector(':scope > summary');
   if(title.textContent!=='Dosimetric results')title.textContent='Dosimetric results';
   score.setAttribute('data-report-subsection-label','Dosimetric results');
   const adjacent=score.nextElementSibling;
   if(adjacent?.matches('[data-report-subsection="clinical-goal-comparison"]')){
    const content=score.querySelector(':scope > .report-fold-content');if(content)content.insertBefore(adjacent,content.querySelector(':scope > details'));
   }
   const heading=score.nextElementSibling;
   if(heading?.tagName==='H3'&&heading.textContent==='Scored endpoint values versus delivery time'){
    const description=heading.nextElementSibling,plots=description?.nextElementSibling;
    if(description?.tagName==='P'&&plots?.querySelector('svg')){
     const content=score.querySelector(':scope > .report-fold-content');
     const firstFold=content?.querySelector(':scope > details');
     if(content)for(const node of [heading,description,plots])content.insertBefore(node,firstFold);
    }
   }
  }
  // Delivery demos are optional report sections, immediately before technical details.
  const demo=root.querySelector('#delivery-simulation');
  if(demo?.querySelector('#delivery-frame')){
   let section=demo.closest('section[data-report-section="delivery"]');
   if(!section){section=document.createElement('section');section.id='report-delivery';section.setAttribute('data-report-section','delivery');demo.before(section);section.append(demo);}
   const summary=demo.querySelector(':scope > summary');
   summary?.querySelector('.delivery-kicker')?.remove();
   let title=summary?.querySelector('h2');
   if(!title&&summary){title=document.createElement('h2');title.className='delivery-title';const old=summary.querySelector('.delivery-title');if(old)old.replaceWith(title);else summary.prepend(title);}
   if(title)title.textContent='5. Plan in motion';
   const technical=root.querySelector('section[data-report-section="technical-details"] h2');
   if(technical)technical.textContent='6. Technical details';
  }
  let nav=root.querySelector('.report-section-nav');
  if(!nav&&header){
   nav=document.createElement('nav');nav.className='report-section-nav';nav.setAttribute('aria-label','Report sections');
   for(const section of root.querySelectorAll(':scope > section[data-report-section]')){
    const title=section.querySelector('h2');if(!title)continue;
    if(!section.id)section.id='report-'+section.getAttribute('data-report-section');
    const link=document.createElement('a');link.href='#'+section.id;link.textContent=title.textContent;nav.append(link);
   }
   if(nav.children.length)header.after(nav);
  }
  if(demo?.querySelector('#delivery-frame')&&nav){
   const technicalLink=nav.querySelector('a[href="#report-technical-details"]');
   if(technicalLink)technicalLink.textContent='6. Technical details';
   let deliveryLink=nav.querySelector('a[href="#report-delivery"]');
   if(!deliveryLink){deliveryLink=document.createElement('a');deliveryLink.href='#report-delivery';if(technicalLink)technicalLink.before(deliveryLink);else nav.append(deliveryLink);}
   deliveryLink.textContent='5. Plan in motion';
  }
  for(const table of root.querySelectorAll('[data-report-section="technical-details"] table,[data-report-fold="delivery-efficiency"] table')){
   if(table.closest('.table-scroll,.report-table-scroll,.field-summary-scroll,.efficiency-table-wrap'))continue;
   const wrap=document.createElement('div');wrap.className='report-table-scroll';table.before(wrap);wrap.append(table);
  }
  for(const table of root.querySelectorAll('.dosimetric-table')){
   let previous='';for(const row of table.querySelectorAll('tbody tr.endpoint-data-row')){
    const structure=row.querySelector('th,td')?.textContent.trim()||'';
    if(previous&&structure!==previous)row.classList.add('report-structure-start');previous=structure;
   }
  }
  // Public references contain citations only; retain case caveats outside the list.
  for(const refs of root.querySelectorAll('[data-report-fold="scoring-references"]')){
   const body=refs.querySelector(':scope > .report-fold-content');
   const lists=[...refs.querySelectorAll('ol.bibliography')];
   if(!body||!lists.length)continue;
   for(const p of [...body.children].filter(n=>n.tagName==='P'&&!n.classList.contains('privacy-note')))refs.before(p);
   body.replaceChildren(...lists);
  }
  applyTablePalette(root);
  balanceEndpointWidths(root);
  updateDvhInstructions(root);
  installDvhBulkControls(root);
 }
 function applyTablePalette(root){
  for(const table of root.querySelectorAll('table')){
   table.style.setProperty('background','#fff','important');
   let bodyIndex=0;
   for(const row of table.querySelectorAll('tr')){
    if(row.closest('table')!==table)continue;
    const cells=[...row.children].filter(n=>n.matches('th,td'));
    const header=!!row.closest('thead')||(cells.length>0&&cells.every(n=>n.tagName==='TH'));
    const stripe=header?'#e9eef2':(++bodyIndex%2===0?'#f4f6f7':'#fff');
    row.style.setProperty('background',stripe,'important');
    row.style.setProperty('--report-row-background',stripe);
    for(const score of row.querySelectorAll('.score-summary-value,.technical-goal-table td'))score.style.setProperty('background',stripe,'important');
    for(const cell of cells){
     cell.style.setProperty('border-color','#dce1e5','important');
     if(cell.matches('.attainment-green,.attainment-yellow,.attainment-red,.attainment-gray,.attainment-distribution-cell'))continue;
     cell.style.setProperty('background',header&&cell.classList.contains('endpoint-plan-group-heading')?'#dde5eb':stripe,'important');
     cell.style.setProperty('color','#26323b','important');
     cell.style.setProperty('text-shadow','none','important');
    }
   }
  }
 }
function bindNavigation(root){
 const nav=root.querySelector('.report-section-nav');if(!nav)return;
 if(nav.dataset.navigationBound)return;nav.dataset.navigationBound='true';
 const document=root.ownerDocument;
 const links=[...nav.querySelectorAll('a')],sections=links.map(a=>document.getElementById(a.hash.slice(1))).filter(Boolean);
 const mark=id=>links.forEach(a=>{if(a.hash==='#'+id)a.setAttribute('aria-current','location');else a.removeAttribute('aria-current');});
 const threshold=section=>Math.max(nav.getBoundingClientRect().height+24,parseFloat(getComputedStyle(section).scrollMarginTop)||0)+3;
 let queued=false,pending=null;
 const update=()=>{
  queued=false;
  if(pending){
   mark(pending.id);
   if(Math.abs(pending.getBoundingClientRect().top-(threshold(pending)-3))<=4)pending=null;
   return;
  }
  let selected=sections[0];
  for(const section of sections)if(section.getBoundingClientRect().top<=threshold(section))selected=section;
  if(selected)mark(selected.id);
 };
 const schedule=()=>{if(!queued){queued=true;requestAnimationFrame(update);}};
 nav.addEventListener('click',e=>{
  const a=e.target.closest('a');if(!a)return;
  const section=document.getElementById(a.hash.slice(1));if(!section)return;
  const fold=section.querySelector(':scope > details');if(fold)fold.open=true;
  pending=section;mark(section.id);
 });
 const manual=()=>{pending=null;schedule();};
 addEventListener('wheel',manual,{passive:true});addEventListener('touchstart',manual,{passive:true});
 addEventListener('keydown',e=>{if(['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(e.key))manual();});
 addEventListener('pointerdown',e=>{if(!nav.contains(e.target))pending=null;},{passive:true});
 addEventListener('scroll',schedule,{passive:true});
 addEventListener('scrollend',()=>{pending=null;update();});
 addEventListener('resize',schedule);update();
}
 const exportDefaultRoots=new WeakSet();
 function applyExportDefaults(root){
  const plotSelector='[data-clinical-goal-figure-fragment],[data-report-subsection="clinical-goal-comparison"],.clinical-goal-comparison,.two-size-endpoint-grid,.report-format-endpoint-grid';
  const plots=[...root.querySelectorAll(plotSelector),...[...root.querySelectorAll('h3,h4')].filter(h=>/endpoint.*(?:versus|vs\.?).*(?:delivery )?time/i.test(h.textContent))];
  const set=(fold,open)=>{fold.open=open;if(open)fold.setAttribute('open','');else fold.removeAttribute('open');};
  for(const plot of plots)for(let fold=plot.closest('details');fold&&root.contains(fold);fold=fold.parentElement?.closest('details'))set(fold,true);
  for(const table of root.querySelectorAll('.dosimetric-table,.scorecard-endpoint-table'))for(let fold=table.closest('details');fold&&root.contains(fold);fold=fold.parentElement?.closest('details')){if(plots.some(plot=>fold.contains(plot)))break;set(fold,false);}
  return root;
 }
 function initialize(root){apply(root);if(root.matches?.('body.web-report,body.case-report')&&!exportDefaultRoots.has(root)){applyExportDefaults(root);exportDefaultRoots.add(root);}bindDvhIsolation(root);bindDvhBulkControls(root);bindDvhTooltips(root);if(global.addEventListener)bindNavigation(root);}
 global.DmatReportPolish={css,apply,applyExportDefaults,initialize,bindDvhIsolation,installDvhBulkControls,bindDvhBulkControls,bindDvhTooltips,dvhAxes,nearestDvhPoint,runtimeSource:()=>`(${install.toString()})(globalThis);`};
 if(global.document){const run=()=>{const root=document.querySelector('body.web-report,body.case-report');if(root)initialize(root);};if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run,{once:true});else run();}
})(globalThis);(function installDoseProfile(root){
  'use strict';
  const colors=['#0072b2','#d55e00','#009e73','#cc79a7','#6b4c9a','#a86c00','#222222'];
  const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0),sub=(a,b)=>a.map((x,i)=>x-b[i]),add=(a,b)=>a.map((x,i)=>x+b[i]),mul=(a,s)=>a.map(x=>x*s),cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],unit=a=>{const n=Math.hypot(...a);if(!(n>0))throw Error('Invalid direction.');return mul(a,1/n);};
  const point=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const json=value=>JSON.stringify(value).replace(/</g,'\\u003c');
  function supported(analysis){return ['sfrt','srs-single','srs-multi'].includes(analysis?.site?.id)||analysis?.scorecard?.kind==='srs';}
  function axes(iop){if(!Array.isArray(iop)||iop.length!==6||!iop.every(Number.isFinite))throw Error('Dose orientation is unavailable.');const r=unit(iop.slice(0,3)),raw=iop.slice(3),c=unit(sub(raw,mul(r,dot(raw,r))));return {r,c,n:unit(cross(r,c))};}
  function offsetsForGrid(grid){
    let offsets=Array.from(grid.gfov||[]);
    if(!offsets.length&&grid.frames===1)offsets=[0];
    if(offsets.length!==grid.frames||!offsets.every(Number.isFinite))throw Error('Dose slice positions are unavailable.');
    // DICOM permits axial absolute patient-z offsets as well as relative offsets.
    if(Math.abs(offsets[0])>1e-6&&Math.abs(offsets[0]-grid.ipp0[2])<1e-5&&grid.iop.every((x,i)=>Math.abs(x-[1,0,0,0,1,0][i])<1e-6))offsets=offsets.map(x=>x-grid.ipp0[2]);
    if(offsets.length>1){const direction=Math.sign(offsets[1]-offsets[0]);if(!direction||offsets.some((x,i)=>i&&Math.sign(x-offsets[i-1])!==direction))throw Error('Dose slice positions must be strictly monotonic.');}
    return offsets;
  }
  function sampler(grid,normalization=1){
    if(grid?.doseUnits&&String(grid.doseUnits).toUpperCase()!=='GY')throw Error('Profile dose must be expressed in Gy.');
    if(!grid||![grid.rows,grid.cols,grid.frames].every(n=>Number.isInteger(n)&&n>0)||grid.values?.length!==grid.rows*grid.cols*grid.frames||!point(grid.ipp0)||!Array.isArray(grid.pixelSpacing)||grid.pixelSpacing.length!==2||!grid.pixelSpacing.every(n=>Number.isFinite(n)&&n>0)||!(normalization>0&&Number.isFinite(normalization)))throw Error('Original dose grid is unavailable.');
    const {r,c,n}=axes(grid.iop),offsets=offsetsForGrid(grid),ascending=offsets.at(-1)>=offsets[0],minimum=Math.min(offsets[0],offsets.at(-1)),maximum=Math.max(offsets[0],offsets.at(-1)),size=grid.rows*grid.cols;
    const value=(f,y,x)=>grid.values[f*size+y*grid.cols+x];
    return p=>{
      if(!point(p))return null;const delta=sub(p,grid.ipp0),x=dot(delta,r)/grid.pixelSpacing[1],y=dot(delta,c)/grid.pixelSpacing[0],z=dot(delta,n),eps=1e-6;
      if(x<-eps||y<-eps||x>grid.cols-1+eps||y>grid.rows-1+eps||z<minimum-eps||z>maximum+eps)return null;
      const xx=Math.max(0,Math.min(grid.cols-1,x)),yy=Math.max(0,Math.min(grid.rows-1,y)),x0=Math.floor(xx),y0=Math.floor(yy),x1=Math.min(grid.cols-1,x0+1),y1=Math.min(grid.rows-1,y0+1),tx=xx-x0,ty=yy-y0;
      let f0=0,f1=0,tz=0;
      if(offsets.length>1){let lo=0,hi=offsets.length-1;while(hi-lo>1){const m=(lo+hi)>>1;if(ascending?offsets[m]<=z:offsets[m]>=z)lo=m;else hi=m;}f0=lo;f1=hi;tz=Math.max(0,Math.min(1,(z-offsets[f0])/(offsets[f1]-offsets[f0])));}
      const plane=f=>{const entries=[[value(f,y0,x0),(1-tx)*(1-ty)],[value(f,y0,x1),tx*(1-ty)],[value(f,y1,x0),(1-tx)*ty],[value(f,y1,x1),tx*ty]];let sum=0;for(const [v,w] of entries){if(w>1e-12){if(!Number.isFinite(v)||v<0)return null;sum+=v*w;}}return sum;};
      const v0=plane(f0),v1=f1===f0?v0:plane(f1);if((tz<1&&v0==null)||(tz>0&&v1==null))return null;return ((v0??0)*(1-tz)+(v1??0)*tz)*normalization;
    };
  }
  function sampleProfile(start,end,plans,spacingMm=.5){
    if(!point(start)||!point(end))throw Error('Choose both profile endpoints.');const delta=sub(end,start),lengthMm=Math.hypot(...delta);
    if(lengthMm<.01)throw Error('A and B must be different points.');if(!(spacingMm>=.1&&spacingMm<=10))throw Error('Sampling spacing must be between 0.1 and 10 mm.');
    const count=Math.max(1,Math.ceil(lengthMm/spacingMm));if(count>20000)throw Error('Profile is too long for the selected spacing.');
    const distances=Array.from({length:count+1},(_,i)=>i*lengthMm/count),positions=distances.map(d=>add(start,mul(delta,d/lengthMm)));
    const curves=plans.map(plan=>{try{if(plan.compatible===false)throw Error(plan.reason||'Different patient coordinate frame.');const sample=sampler(plan.grid,plan.normalization);return {id:plan.id,label:plan.label,rxGy:plan.rxGy,values:positions.map(sample),resolution:[...plan.grid.pixelSpacing,plan.grid.frames>1?Math.min(...offsetsForGrid(plan.grid).slice(1).map((x,i)=>Math.abs(x-offsetsForGrid(plan.grid)[i]))):null]};}catch(error){return {id:plan.id,label:plan.label,error:error.message,values:[]};}});
    return {lengthMm,spacingMm:lengthMm/count,distances,positions,curves};
  }
  function planeBasis(start,end,angleDegrees=0){
    if(!point(start)||!point(end)||!Number.isFinite(angleDegrees))throw Error('Choose a valid profile axis.');const u=unit(sub(end,start)),seed=Math.abs(u[2])<.9?[0,0,1]:[0,1,0],v0=unit(cross(seed,u)),w0=unit(cross(u,v0)),angle=angleDegrees*Math.PI/180,v=add(mul(v0,Math.cos(angle)),mul(w0,Math.sin(angle)));
    return {origin:mul(add(start,end),.5),u,v,normal:unit(cross(u,v)),lengthMm:Math.hypot(...sub(end,start))};
  }
  function planePoint(basis,alongMm,acrossMm){return add(basis.origin,add(mul(basis.u,alongMm),mul(basis.v,acrossMm)));}
  function imagePoint(geometry,fractionX,fractionY){
    if(!geometry||!point(geometry.origin)||!point(geometry.column)||!point(geometry.row)||![fractionX,fractionY].every(x=>Number.isFinite(x)&&x>=0&&x<=1))return null;
    const x=Math.max(0,Math.min(geometry.width-1,fractionX*geometry.width-.5)),y=Math.max(0,Math.min(geometry.height-1,fractionY*geometry.height-.5)),bounds=geometry.validBounds;
    if(bounds&&(x<bounds[0]||y<bounds[1]||x>bounds[2]||y>bounds[3]))return null;
    return add(geometry.origin,add(mul(geometry.column,x),mul(geometry.row,y)));
  }
  function projectPoint(geometry,p){if(!geometry||!point(p))return null;const d=sub(p,geometry.origin),r=unit(geometry.column),c=unit(geometry.row),n=unit(cross(r,c));return {x:dot(d,r)/Math.hypot(...geometry.column),y:dot(d,c)/Math.hypot(...geometry.row),distanceMm:dot(d,n)};}
  function intersection(geometry,start,end){const a=projectPoint(geometry,start),b=projectPoint(geometry,end);if(!a||!b)return null;if(Math.abs(a.distanceMm)<1e-5&&Math.abs(b.distanceMm)<1e-5)return {coplanar:true,a,b};const difference=b.distanceMm-a.distanceMm;if(Math.abs(difference)<1e-7)return null;const t=-a.distanceMm/difference;if(t<0||t>1)return null;return {coplanar:false,t,...projectPoint(geometry,add(start,mul(sub(end,start),t)))};}
  const encoded=new WeakMap();
  function encodeGrid(grid){
    if(encoded.has(grid))return encoded.get(grid);sampler(grid);
    const bytes=new Uint8Array(grid.values.length*4),view=new DataView(bytes.buffer);for(let i=0;i<grid.values.length;i++)view.setFloat32(i*4,grid.values[i],true);
    let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    const payload={version:1,rows:grid.rows,cols:grid.cols,frames:grid.frames,iop:Array.from(grid.iop),ipp0:Array.from(grid.ipp0),pixelSpacing:Array.from(grid.pixelSpacing),gfov:offsetsForGrid(grid),doseUnits:'GY',data:btoa(binary)};
    encoded.set(grid,payload);return payload;
  }
  function decodeGrid(payload){
    if(payload?.version!==1||![payload.rows,payload.cols,payload.frames].every(x=>Number.isInteger(x)&&x>0))throw Error('Invalid profile dose grid.');
    const count=payload.rows*payload.cols*payload.frames;if(!Number.isSafeInteger(count)||count>200000000)throw Error('Invalid profile dose grid size.');
    const binary=atob(payload.data||'');if(binary.length!==count*4)throw Error('Incomplete profile dose grid.');
    const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0)),view=new DataView(bytes.buffer),values=new Float32Array(count);for(let i=0;i<count;i++)values[i]=view.getFloat32(i*4,true);
    const grid={...payload,values};delete grid.data;sampler(grid);encoded.set(grid,payload);return grid;
  }
  async function compressGrid(grid){
    const cached=encoded.get(grid);if(cached?.version===2)return cached;sampler(grid);
    if(typeof CompressionStream!=='function')throw Error('This browser cannot compress profile dose grids.');
    const littleEndian=new Uint8Array(new Uint32Array([1]).buffer)[0]===1;let offset=0;
    const stream=new ReadableStream({pull(controller){if(offset>=grid.values.length){controller.close();return;}const count=Math.min(262144,grid.values.length-offset);let bytes;if(littleEndian)bytes=new Uint8Array(grid.values.buffer,grid.values.byteOffset+offset*4,count*4);else{bytes=new Uint8Array(count*4);const view=new DataView(bytes.buffer);for(let i=0;i<count;i++)view.setFloat32(i*4,grid.values[offset+i],true);}offset+=count;controller.enqueue(bytes);}}).pipeThrough(new CompressionStream('gzip'));
    const bytes=new Uint8Array(await new Response(stream).arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    const payload={version:2,compression:'gzip',rows:grid.rows,cols:grid.cols,frames:grid.frames,iop:Array.from(grid.iop),ipp0:Array.from(grid.ipp0),pixelSpacing:Array.from(grid.pixelSpacing),gfov:offsetsForGrid(grid),doseUnits:'GY',data:btoa(binary)};encoded.set(grid,payload);return payload;
  }
  async function decompressGrid(payload){
    if(payload?.version===1)return decodeGrid(payload);
    if(payload?.version!==2||payload.compression!=='gzip'||![payload.rows,payload.cols,payload.frames].every(x=>Number.isInteger(x)&&x>0))throw Error('Invalid compressed profile grid.');
    const count=payload.rows*payload.cols*payload.frames;if(!Number.isSafeInteger(count)||count>200000000)throw Error('Invalid profile grid size.');
    const bytes=Uint8Array.from(atob(payload.data||''),c=>c.charCodeAt(0)),reader=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader(),values=new Float32Array(count),destination=new Uint8Array(values.buffer);let offset=0;
    try{for(;;){const {value,done}=await reader.read();if(done)break;if(offset+value.length>destination.length)throw Error('Profile grid exceeds its declared size.');destination.set(value,offset);offset+=value.length;}}finally{await reader.cancel();reader.releaseLock();}
    if(offset!==destination.length)throw Error('Incomplete compressed profile grid.');
    if(new Uint8Array(new Uint32Array([1]).buffer)[0]!==1){const view=new DataView(values.buffer);for(let i=0;i<count;i++)values[i]=view.getFloat32(i*4,true);}
    const grid={...payload,values};delete grid.data;delete grid.compression;sampler(grid);encoded.set(grid,payload);return grid;
  }
  async function prepareExport(scope,analysis,onProgress){
    const source=scope?.querySelector?.('.dose-profile-data');if(!source||source.closest('[data-report-included="false"]'))return;
    const data=JSON.parse(source.textContent);for(const [i,saved] of data.plans.entries()){if(!saved.compatible)continue;const plan=analysis.plans.find(p=>String(p.id||p.label)===saved.id),grid=plan?.rt?.rd?.values?.length?plan.rt.rd:plan?.profileDoseGrid;if(!grid)throw Error(`Original profile dose grid is missing for ${saved.label}.`);onProgress?.(`Compressing profile dose grid ${i+1}/${data.plans.length}: ${saved.label}…`);saved.grid=await compressGrid(grid);}source.textContent=json(data);
  }
  async function hydrate(plans,onProgress){
    for(const plan of plans||[]){if(!plan.profileEncodedGrid)continue;if(!plan.rt?.rd?.values?.length){onProgress?.(`Restoring profile dose grid: ${plan.label}…`);plan.profileDoseGrid=await decompressGrid(plan.profileEncodedGrid);}else encoded.set(plan.rt.rd,plan.profileEncodedGrid);delete plan.profileEncodedGrid;}
  }
  function compatiblePlans(plans,reference){
    const referenceGrid=reference?.rt?.rd?.values?.length?reference.rt.rd:reference?.profileDoseGrid,uid=reference?.rt?.rd?.frameOfReferenceUID;
    return plans.map(plan=>{const grid=plan.rt?.rd?.values?.length?plan.rt.rd:plan.profileDoseGrid,other=plan.rt?.rd?.frameOfReferenceUID;let compatible=plan.id===reference?.id||(uid&&other&&uid===other)||plan.profileFrameCompatible===true;
      if(uid&&other&&uid!==other)compatible=false;
      if(!compatible&&!uid&&!other&&grid&&referenceGrid)compatible=JSON.stringify([grid.ipp0,grid.iop,grid.gfov,grid.pixelSpacing,grid.rows,grid.cols])===JSON.stringify([referenceGrid.ipp0,referenceGrid.iop,referenceGrid.gfov,referenceGrid.pixelSpacing,referenceGrid.rows,referenceGrid.cols]);
      let reason=compatible?'':'Patient coordinate frame is different or unconfirmed.';try{sampler(grid,Number(plan.normalization)||1);}catch(error){compatible=false;reason=error.message;}
      return {id:String(plan.id||plan.label),label:plan.label,grid,normalization:Number(plan.normalization)||1,rxGy:Number(plan.caseRxGy||plan.rt?.rp?.rxGy)||null,compatible:!!compatible,reason};});
  }
  function render(analysis){
    if(!supported(analysis))return '';
    const candidates=(analysis.plans||[]).filter(p=>p.doseVolume?.frames?.some(f=>f.pixelGeometry)),reference=candidates.find(p=>p.isReference)||candidates.find(p=>p.kind==='VMAT')||candidates[0];
    if(!reference)return '<div class="dose-profile-panel report-composable-subsection" data-report-subsection="dose-profile" data-report-subsection-label="3D dose profile comparison"><h3>3D dose profile comparison</h3><p>Load source dose and CT data to select profile points.</p></div>';
    const plans=compatiblePlans(analysis.plans,reference),payload=plans.map(p=>({...p,grid:p.compatible?(encoded.get(p.grid)||null):null}));
    if(!plans.some(p=>p.compatible))return '';
    return `<div class="dose-profile-panel report-composable-subsection" data-report-subsection="dose-profile" data-report-subsection-label="3D dose profile comparison" data-dose-profile><h3>3D dose profile comparison</h3><p>Click <strong>Set A</strong>, then click the CT image. Change slices and click a second point for B. Points may be on different slices.</p><div class="dose-profile-controls"><button type="button" data-profile-action="a">Set A</button><button type="button" data-profile-action="b">Set B / move B</button><button type="button" data-profile-action="clear">Clear</button><label>Selection image <select data-profile-image-plan>${candidates.map(p=>`<option value="${escape(p.id||p.label)}"${p===reference?' selected':''}>${escape(p.label)}</option>`).join('')}</select></label><label>Sampling (mm) <input type="number" data-profile-spacing min="0.1" max="10" step="0.1" value="0.5"></label><label>Dose <select data-profile-unit><option value="Gy">Gy</option><option value="%">% of each plan’s prescription</option></select></label></div><div class="dose-profile-workspace"><div><div class="dose-profile-viewport" tabindex="0" aria-label="Click to select profile points; scroll or use arrow keys to change CT slice"><div class="dose-profile-image-stage"><img data-profile-image alt="CT dose image for 3D profile selection" draggable="false"><svg data-profile-overlay aria-hidden="true"></svg></div></div><div class="dose-profile-controls"><label class="dose-profile-slice-label">CT slice <input type="range" data-profile-slice min="0" max="0" value="0" step="1"></label><output data-profile-slice-label></output><button type="button" data-profile-action="zoom-in" aria-label="Zoom profile selection image in">+</button><button type="button" data-profile-action="zoom-out" aria-label="Zoom profile selection image out">−</button><button type="button" data-profile-action="reset-zoom">Reset zoom</button></div></div><div><p data-profile-status role="status" aria-live="polite"></p><div data-profile-coordinates>${['A','B'].map((label,i)=>`<fieldset><legend>Point ${label} · patient coordinates (mm)</legend>${['X','Y','Z'].map((axis,j)=>`<label>${axis}<input type="number" step="0.1" data-profile-coordinate="${i}-${j}" aria-label="Point ${label} patient ${axis} coordinate"></label>`).join('')}</fieldset>`).join('')}</div><div class="dose-profile-plans">${plans.map((p,i)=>`<label><input type="checkbox" data-profile-plan="${escape(p.id)}"${p.compatible?' checked':' disabled'}><span style="color:${colors[i%colors.length]}">${escape(p.label)}</span>${!p.compatible?`<small>${escape(p.reason)}</small>`:''}</label>`).join('')}</div><p data-profile-resolution class="dose-profile-note"></p></div></div><div data-profile-chart class="dose-profile-chart"></div><output data-profile-readout></output><details class="dose-profile-oblique" open><summary>Rotate dose plane around the A–B profile axis</summary><div class="dose-profile-controls"><label>Rotation <input type="range" data-profile-angle min="0" max="360" step="1" value="0"></label><output data-profile-angle-label>0°</output><label>Transverse width (mm) <input type="number" data-profile-width min="10" max="500" step="10" value="100"></label></div><p class="dose-profile-note">The horizontal centerline is A–B. Rotate the plane around that line; all selected plans use the same patient-coordinate plane. Dose-only views use one shared Gy color scale. Black areas lie outside the dose grid.</p><div data-profile-oblique-plans></div></details><script type="application/json" class="dose-profile-state">${json(analysis.doseProfile||{imagePlanId:String(reference.id||reference.label)})}<\/script><script type="application/json" class="dose-profile-data">${json({version:1,referenceId:String(reference.id||reference.label),minGy:analysis.doseDisplay?.minGy||0,maxGy:analysis.doseDisplay?.maxGy||Math.max(...plans.filter(p=>p.compatible).map(p=>Number(p.grid.maxDoseGy)||1)),plans:payload})}<\/script></div>`;
  }
  function capture(scope){const source=scope?.querySelector?.('.dose-profile-state');if(!source)return null;try{return JSON.parse(source.textContent);}catch{return null;}}
  function restore(payload,documentValue){
    const source=documentValue.querySelector('.dose-profile-data'),state=capture(documentValue);if(state)payload.analysis.doseProfile=state;
    if(source){const data=JSON.parse(source.textContent||'{}');for(const plan of payload.analysis.plans||[]){const saved=data.plans?.find(p=>p.id===String(plan.id||plan.label));if(saved?.grid){plan.profileEncodedGrid=saved.grid;plan.profileFrameCompatible=saved.compatible===true;}}}return payload;
  }
  function profileChart(profile,unitName,selected){
    const curves=profile.curves.filter(c=>selected.has(c.id)&&!c.error),valid=curves.flatMap(c=>c.values.filter(Number.isFinite).map(v=>unitName==='%'&&c.rxGy>0?v/c.rxGy*100:unitName==='%'?null:v)).filter(Number.isFinite),max=valid.reduce((maximum,value)=>Math.max(maximum,value),1),width=900,height=300,left=65,right=20,top=20,bottom=45,x=d=>left+d/profile.lengthMm*(width-left-right),y=v=>height-bottom-v/max*(height-top-bottom);
    const paths=curves.map(c=>{let path='',pen=false;for(let i=0;i<c.values.length;i++){let v=c.values[i];if(unitName==='%')v=c.rxGy>0&&v!=null?v/c.rxGy*100:null;if(v==null||!Number.isFinite(v)){pen=false;continue;}path+=`${pen?'L':'M'}${x(profile.distances[i]).toFixed(2)},${y(v).toFixed(2)}`;pen=true;}return `<path d="${path}" fill="none" stroke="${colors[c.colorIndex%colors.length]}" stroke-width="2"/>`;}).join('');
    const ticks=Array.from({length:5},(_,i)=>{const fraction=i/4,d=fraction*profile.lengthMm,v=fraction*max;return `<path d="M${x(d)},${top}V${height-bottom} M${left},${y(v)}H${width-right}" stroke="#e2e6e9"/><text x="${x(d)}" y="${height-bottom+19}" text-anchor="middle">${d.toFixed(1)}</text><text x="${left-9}" y="${y(v)+4}" text-anchor="end">${v.toFixed(1)}</text>`;}).join('');
    return `<svg data-profile-plot viewBox="0 0 ${width} ${height}" role="img" aria-label="Dose along 3D profile from A to B" preserveAspectRatio="none">${ticks}<path d="M${left},${top}V${height-bottom}H${width-right}" fill="none" stroke="#333"/>${paths}<path data-profile-cursor d="" stroke="#555" stroke-dasharray="4 3"/><text x="${width/2}" y="${height-5}" text-anchor="middle">Distance from A (mm)</text><text transform="translate(15,${height/2}) rotate(-90)" text-anchor="middle">Dose (${escape(unitName)})</text></svg>`;
  }
  async function initialize(scope,analysis){
    const documentValue=scope.ownerDocument||scope;if(documentValue.head&&!documentValue.getElementById('dmat-dose-profile-style')){const style=documentValue.createElement('style');style.id='dmat-dose-profile-style';style.textContent=css;documentValue.head.append(style);}
    for(const panel of scope.querySelectorAll('[data-dose-profile]')){
      if(panel.__doseProfileInitialized)continue;panel.__doseProfileInitialized=true;
      let data,state;try{data=JSON.parse(panel.querySelector('.dose-profile-data').textContent);state=capture(panel)||{};}catch{continue;}
      const source=panel.querySelector('.dose-profile-state'),status=panel.querySelector('[data-profile-status]'),image=panel.querySelector('[data-profile-image]'),stage=panel.querySelector('.dose-profile-image-stage'),viewport=panel.querySelector('.dose-profile-viewport'),overlay=panel.querySelector('[data-profile-overlay]'),slider=panel.querySelector('[data-profile-slice]'),selector=panel.querySelector('[data-profile-image-plan]'),chart=panel.querySelector('[data-profile-chart]'),spacing=panel.querySelector('[data-profile-spacing]'),doseUnit=panel.querySelector('[data-profile-unit]'),angle=panel.querySelector('[data-profile-angle]'),widthInput=panel.querySelector('[data-profile-width]'),readout=panel.querySelector('[data-profile-readout]'),coordinates=[...panel.querySelectorAll('[data-profile-coordinate]')];
      const frameSources=new Map();for(const card of scope.querySelectorAll('[data-dose-plan-id]')){const frameSource=card.querySelector('.dose-volume-data,.dose-sync-plan-data');if(frameSource&&!frameSources.has(card.dataset.dosePlanId)){try{const frames=JSON.parse(frameSource.textContent);if(frames.some(f=>f.pixelGeometry))frameSources.set(card.dataset.dosePlanId,frames);}catch{}}}
      const plans=data.plans.map((p,i)=>({...p,colorIndex:i,grid:null,encodedGrid:p.grid}));
      for(const plan of plans){const native=analysis?.plans?.find(p=>String(p.id||p.label)===plan.id);plan.grid=native?.rt?.rd?.values?.length?native.rt.rd:native?.profileDoseGrid;if(!plan.grid&&plan.encodedGrid){status.textContent=`Restoring dose grid: ${plan.label}…`;try{plan.grid=await decompressGrid(plan.encodedGrid);}catch(error){plan.compatible=false;plan.reason=error.message;for(const control of panel.querySelectorAll('[data-profile-plan]'))if(control.dataset.profilePlan===plan.id)control.disabled=true;}}}

      let mode=null,zoom=1,frames=[],frame=null,profile=null,hoverPoint=null,scheduled=false;
      state.start=point(state.start)?state.start:null;state.end=point(state.end)?state.end:null;
      state.spacingMm=Number(state.spacingMm)>=.1&&Number(state.spacingMm)<=10?Number(state.spacingMm):.5;
      state.unit=state.unit==='%'?'%':'Gy';state.angle=Number.isFinite(state.angle)?state.angle:0;state.widthMm=state.widthMm>=10&&state.widthMm<=500?state.widthMm:100;
      state.selectedPlans=Array.isArray(state.selectedPlans)?state.selectedPlans:plans.filter(p=>p.compatible).map(p=>p.id);
      spacing.value=state.spacingMm;doseUnit.value=state.unit;angle.value=state.angle;widthInput.value=state.widthMm;
      for(const control of panel.querySelectorAll('[data-profile-plan]'))control.checked=state.selectedPlans.includes(control.dataset.profilePlan)&&!control.disabled;
      const persist=()=>{source.textContent=json(state);if(analysis)analysis.doseProfile=JSON.parse(JSON.stringify(state));};
      const activePlans=()=>plans.filter(p=>state.selectedPlans.includes(p.id)&&p.compatible).map(p=>{if(!p.grid){try{p.grid=decodeGrid(p.encodedGrid);}catch(error){p.reason=error.message;}}return p;});
      const coordinateText=p=>p?p.map(v=>v.toFixed(1)).join(', '):'not set';
      function markers(){
        const g=frame?.pixelGeometry;if(!g){overlay.innerHTML='';return;}overlay.setAttribute('viewBox',`-.5 -.5 ${g.width} ${g.height}`);const radius=Math.max(.5,Math.min(g.width,g.height)*.008),fontSize=Math.max(1,g.width*.022);
        const mark=(p,label,color)=>{const q=projectPoint(g,p);return q&&Math.abs(q.distanceMm)<.5?`<circle cx="${q.x}" cy="${q.y}" r="${radius}" fill="${color}" stroke="#000" stroke-width=".5" vector-effect="non-scaling-stroke"/><text x="${q.x+radius*1.5}" y="${q.y-radius*1.3}" font-size="${fontSize}" fill="${color}">${label}</text>`:'';};
        let line='';if(state.start&&state.end){const hit=intersection(g,state.start,state.end);if(hit)line=hit.coplanar?`<path d="M${hit.a.x},${hit.a.y}L${hit.b.x},${hit.b.y}" stroke="#fff" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`:`<circle cx="${hit.x}" cy="${hit.y}" r="${radius}" fill="none" stroke="#fff" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`;}
        overlay.innerHTML=line+mark(state.start,'A','#00ffff')+mark(state.end,'B','#ffff00')+mark(hoverPoint,'P','#fff');
      }
      function showFrame(next){
        state.sliceIndex=Math.max(0,Math.min(frames.length-1,Math.round(Number(next)||0)));frame=frames[state.sliceIndex];slider.value=state.sliceIndex;
        if(frame){image.src=frame.src;image.alt=`Profile selection CT slice ${state.sliceIndex+1} of ${frames.length}`;panel.querySelector('[data-profile-slice-label]').textContent=`${state.sliceIndex+1}/${frames.length} · ${Number(frame.offsetMm).toFixed(1)} mm from isocenter`;}
        markers();persist();
      }
      function chooseImage(){
        const wanted=state.imagePlanId||data.referenceId,referencePlan=plans.find(p=>p.id===data.referenceId),selectedPlan=plans.find(p=>p.id===wanted);
        // Image positions are meaningful only in the same verified coordinate frame.
        const allowed=selectedPlan?.compatible&&frameSources.has(wanted)?wanted:referencePlan?.id;
        state.imagePlanId=allowed;selector.value=allowed;frames=frameSources.get(allowed)||[];slider.max=Math.max(0,frames.length-1);showFrame(state.sliceIndex??Math.floor(frames.length/2));
        for(const option of selector.querySelectorAll('option'))option.disabled=!plans.find(p=>p.id===option.value)?.compatible;
      }
      function renderPlanes(){
        const container=panel.querySelector('[data-profile-oblique-plans]');panel.querySelector('[data-profile-angle-label]').textContent=`${state.angle}°`;container.replaceChildren();if(!profile)return;
        const basis=planeBasis(state.start,state.end,state.angle),along=profile.lengthMm+20,across=state.widthMm,min=Number(data.minGy)||0,max=Math.max(min+.001,Number(data.maxGy)||1);
        for(const plan of activePlans()){
          const figure=panel.ownerDocument.createElement('figure'),caption=panel.ownerDocument.createElement('figcaption'),canvas=panel.ownerDocument.createElement('canvas');caption.textContent=`${plan.label} · ${state.angle}° · ${along.toFixed(1)} × ${across.toFixed(1)} mm`;figure.append(caption,canvas);container.append(figure);const pixelsPerMm=Math.min(320/along,320/across);canvas.width=Math.max(2,Math.round(along*pixelsPerMm));canvas.height=Math.max(2,Math.round(across*pixelsPerMm));canvas.setAttribute('aria-label',`Oblique dose plane for ${plan.label}`);
          const ctx=canvas.getContext?.('2d');if(!ctx||!plan.grid)continue;const pixels=ctx.createImageData(canvas.width,canvas.height),sample=sampler(plan.grid,plan.normalization);
          for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){const v=sample(planePoint(basis,((x+.5)/canvas.width-.5)*along,((y+.5)/canvas.height-.5)*across)),i=(y*canvas.width+x)*4;pixels.data[i+3]=255;if(v==null)continue;const t=Math.max(0,Math.min(1,(v-min)/(max-min))),rgb=[1.5-Math.abs(4*t-3),1.5-Math.abs(4*t-2),1.5-Math.abs(4*t-1)];for(let c=0;c<3;c++)pixels.data[i+c]=Math.round(Math.max(0,Math.min(1,rgb[c]))*255);}
          ctx.putImageData(pixels,0,0);ctx.strokeStyle='#fff';ctx.lineWidth=1;ctx.setLineDash([4,3]);ctx.beginPath();ctx.moveTo(0,canvas.height/2);ctx.lineTo(canvas.width,canvas.height/2);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle='#fff';ctx.font='bold 13px sans-serif';for(const [label,x] of [['A',10/along*canvas.width],['B',(profile.lengthMm+10)/along*canvas.width]]){ctx.beginPath();ctx.arc(x,canvas.height/2,3,0,Math.PI*2);ctx.fill();ctx.fillText(label,x+5,canvas.height/2-7);}
        }
        const colorbar=panel.ownerDocument.createElement('div');colorbar.className='dose-profile-plane-colorbar';colorbar.setAttribute('aria-label','Shared oblique dose color scale');container.append(colorbar);const note=panel.ownerDocument.createElement('p');note.className='dose-profile-note';note.textContent=`Shared dose scale: ${min.toFixed(1)}–${max.toFixed(1)} Gy. Plane images are sampled from the original dose grids.`;container.append(note);
      }
      function update(){
        persist();for(const input of coordinates){const [i,j]=input.dataset.profileCoordinate.split('-').map(Number),p=i?state.end:state.start;input.value=p?p[j].toFixed(2):'';}
        status.textContent=`A: ${coordinateText(state.start)} · B: ${coordinateText(state.end)}${mode?` · Click image to set ${mode.toUpperCase()}.`:''}`;
        viewport.classList.toggle('dose-profile-picking',!!mode);for(const button of panel.querySelectorAll('[data-profile-action="a"],[data-profile-action="b"]'))button.setAttribute('aria-pressed',String(button.dataset.profileAction===mode));markers();profile=null;chart.replaceChildren();readout.textContent='';
        if(state.start&&state.end){try{profile=sampleProfile(state.start,state.end,activePlans(),state.spacingMm);profile.curves.forEach(c=>{c.colorIndex=plans.find(p=>p.id===c.id)?.colorIndex||0;});chart.innerHTML=profileChart(profile,state.unit,new Set(state.selectedPlans));const warnings=profile.curves.filter(c=>c.error||state.unit==='%'&&!(c.rxGy>0)).map(c=>`${c.label}: ${c.error||'prescription unavailable for percent dose'}`);status.textContent+=` · Length ${profile.lengthMm.toFixed(2)} mm.${warnings.length?' '+warnings.join('; '):''}`;
          panel.querySelector('[data-profile-resolution]').textContent=`Trilinear sampling every ${profile.spacingMm.toFixed(3)} mm. Dose-grid spacing (row × column × minimum slice gap): ${profile.curves.filter(c=>!c.error).map(c=>`${c.label}: ${c.resolution.map(v=>v==null?'single plane':v.toFixed(2)).join(' × ')} mm`).join('; ')}. Finer sampling does not improve source resolution; gaps indicate unavailable dose.`;
          chart.querySelector('svg')?.addEventListener('pointermove',event=>{const svg=event.currentTarget,rect=svg.getBoundingClientRect(),fraction=Math.max(0,Math.min(1,((event.clientX-rect.left)/rect.width*900-65)/815)),i=Math.round(fraction*(profile.positions.length-1));hoverPoint=profile.positions[i];const x=65+profile.distances[i]/profile.lengthMm*815;svg.querySelector('[data-profile-cursor]').setAttribute('d',`M${x},20V255`);readout.textContent=`${profile.distances[i].toFixed(2)} mm from A · (${coordinateText(hoverPoint)}) · ${profile.curves.filter(c=>!c.error).map(c=>{const v=c.values[i],shown=state.unit==='%'?(c.rxGy>0&&v!=null?v/c.rxGy*100:null):v;return `${c.label}: ${shown==null?'outside grid / unavailable':shown.toFixed(3)+' '+state.unit}`;}).join(' · ')}`;let nearest=state.sliceIndex,distance=Infinity;frames.forEach((f,index)=>{const p=projectPoint(f.pixelGeometry,hoverPoint);if(p&&Math.abs(p.distanceMm)<distance){distance=Math.abs(p.distanceMm);nearest=index;}});showFrame(nearest);});
        }catch(error){status.textContent+=' · '+error.message;}}
        else panel.querySelector('[data-profile-resolution]').textContent='Select A, then navigate to any slice and select B.';
        renderPlanes();
      }
      function schedulePlanes(){if(scheduled)return;scheduled=true;(root.requestAnimationFrame||((f)=>f()))(()=>{scheduled=false;renderPlanes();persist();});}
      for(const button of panel.querySelectorAll('[data-profile-action]'))button.addEventListener('click',()=>{const action=button.dataset.profileAction;if(action==='a'||action==='b'){mode=mode===action?null:action;update();viewport.focus();}else if(action==='clear'){state.start=null;state.end=null;hoverPoint=null;mode=null;update();}else{zoom=action==='reset-zoom'?1:Math.max(1,Math.min(4,zoom*(action==='zoom-in'?1.25:1/1.25)));stage.style.transform=`scale(${zoom})`;}});
      image.addEventListener('click',event=>{if(!mode)return;const rect=image.getBoundingClientRect(),p=imagePoint(frame?.pixelGeometry,(event.clientX-rect.left)/rect.width,(event.clientY-rect.top)/rect.height);if(!p){status.textContent='Choose a point inside the CT image with available patient coordinates.';return;}if(mode==='a'){state.start=p;mode=state.end?null:'b';}else{state.end=p;mode=null;}hoverPoint=null;update();});
      slider.addEventListener('input',()=>showFrame(slider.value));viewport.addEventListener('wheel',event=>{if(!event.deltaY||event.ctrlKey||event.metaKey)return;event.preventDefault();showFrame(state.sliceIndex+(event.deltaY>0?1:-1));},{passive:false});viewport.addEventListener('keydown',event=>{if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();showFrame(state.sliceIndex+(['ArrowUp','ArrowLeft'].includes(event.key)?-1:1));}else if(event.key==='Escape'){mode=null;update();}});
      selector.addEventListener('change',()=>{state.imagePlanId=selector.value;chooseImage();});
      for(const input of coordinates)input.addEventListener('change',()=>{const [i]=input.dataset.profileCoordinate.split('-').map(Number),values=coordinates.filter(n=>n.dataset.profileCoordinate.startsWith(i+'-')).map(n=>n.value===''?NaN:Number(n.value));if(!point(values)){status.textContent='Enter all three finite coordinates for this point.';return;}if(i)state.end=values;else state.start=values;hoverPoint=null;update();});
      spacing.addEventListener('change',()=>{const value=Number(spacing.value);if(value<.1||value>10||!Number.isFinite(value)){status.textContent='Sampling spacing must be 0.1–10 mm.';spacing.value=state.spacingMm;return;}state.spacingMm=value;update();});doseUnit.addEventListener('change',()=>{state.unit=doseUnit.value;update();});
      for(const control of panel.querySelectorAll('[data-profile-plan]'))control.addEventListener('change',()=>{state.selectedPlans=[...panel.querySelectorAll('[data-profile-plan]')].filter(c=>c.checked&&!c.disabled).map(c=>c.dataset.profilePlan);update();});
      angle.addEventListener('input',()=>{state.angle=Number(angle.value);schedulePlanes();});widthInput.addEventListener('change',()=>{const v=Number(widthInput.value);if(v<10||v>500||!Number.isFinite(v)){widthInput.value=state.widthMm;return;}state.widthMm=v;schedulePlanes();});
      chooseImage();update();
    }
  }
  const css=`.dose-profile-panel{margin:20px 0;padding:16px;border:1px solid #fda15d;background:#fff;color:#222}.dose-profile-panel h3{margin-top:0}.dose-profile-controls{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:10px 0}.dose-profile-controls label{display:flex;align-items:center;gap:6px;font-size:13px}.dose-profile-panel button,.dose-profile-panel select,.dose-profile-panel input{font:inherit}.dose-profile-panel button{padding:6px 12px;cursor:pointer;min-height:34px;background:#fff;border:1px solid #b96522;color:#222}.dose-profile-panel button[aria-pressed=true]{background:#ec6602;color:#fff}.dose-profile-controls input[type=number]{width:75px}.dose-profile-workspace{display:grid;grid-template-columns:minmax(0,1fr) minmax(220px,.7fr);gap:18px}.dose-profile-viewport{background:#000;overflow:hidden;min-height:80px;position:relative}.dose-profile-image-stage{position:relative;transform-origin:center;max-width:480px;margin:auto}.dose-profile-image-stage img{display:block;width:100%;height:auto}.dose-profile-image-stage svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}.dose-profile-picking img{cursor:crosshair}.dose-profile-slice-label{flex:1}.dose-profile-slice-label input{width:100%;min-width:80px}.dose-profile-plans{display:grid;gap:5px}.dose-profile-plans label{display:flex;gap:6px;flex-wrap:wrap;align-items:center}.dose-profile-plans small{font-size:11px;color:#666;width:100%}.dose-profile-panel fieldset{display:flex;gap:8px;margin:8px 0;border:1px solid #ddd;padding:8px}.dose-profile-panel fieldset label{display:flex;gap:4px;align-items:center}.dose-profile-panel fieldset input{width:80px;max-width:100%}.dose-profile-note{font-size:12px!important;line-height:1.4!important;color:#555}.dose-profile-chart svg{width:100%;height:300px;display:block;font:12px Arial,sans-serif;touch-action:pan-y}.dose-profile-chart{margin-top:12px}.dose-profile-oblique{margin-top:18px}.dose-profile-oblique>summary{cursor:pointer;font-weight:700}.dose-profile-oblique [data-profile-oblique-plans]{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}.dose-profile-oblique figure{margin:0}.dose-profile-oblique canvas{display:block;width:auto;height:auto;max-width:100%;max-height:360px;margin:auto;background:#000}.dose-profile-plane-colorbar{grid-column:1/-1;height:12px;background:linear-gradient(90deg,#000080,#0000ff,#00ffff,#80ff80,#ffff00,#ff0000,#800000)}.dose-profile-oblique figcaption{font-size:12px;line-height:1.4;margin:6px 0}.dose-profile-oblique [data-profile-oblique-plans]>p{grid-column:1/-1}.dose-profile-panel output{font-size:12px}.dose-profile-panel [data-profile-readout]{display:block;min-height:20px}@media(max-width:800px){.dose-profile-workspace{grid-template-columns:1fr}.dose-profile-panel fieldset input{width:65px}}@media print{.dose-profile-controls,.dose-profile-panel [data-profile-coordinates]{display:none}.dose-profile-panel{break-inside:auto}.dose-profile-chart,.dose-profile-oblique figure{break-inside:avoid}}`;
  root.DmatDoseProfile={supported,sampler,sampleProfile,planeBasis,planePoint,imagePoint,projectPoint,intersection,encodeGrid,decodeGrid,compressGrid,decompressGrid,prepareExport,hydrate,compatiblePlans,render,initialize,capture,restore,css,runtimeSource:()=>`(${installDoseProfile.toString()})(globalThis);`.replace(/<\/script/gi,'<\\/script')};
})(globalThis);(()=>{function targetDvhEnvelopePath(curves){
    if(curves.length<2)return'';
    const xs=[...new Set(curves.flatMap(curve=>curve.points.map(point=>point[0])))].sort((a,b)=>a-b);
    const at=(points,x)=>{if(x<=points[0][0])return points[0][1];for(let i=1;i<points.length;i++)if(x<=points[i][0]){const a=points[i-1],b=points[i];return a[1]+(b[1]-a[1])*(x-a[0])/(b[0]-a[0]||1);}return points.at(-1)[1];};
    const crossings=[];
    for(let i=1;i<xs.length;i++){const left=curves.map(curve=>at(curve.points,xs[i-1])),right=curves.map(curve=>at(curve.points,xs[i]));for(let a=0;a<curves.length;a++)for(let b=a+1;b<curves.length;b++){const d0=left[a]-left[b],d1=right[a]-right[b];if(d0*d1<0)crossings.push(xs[i-1]+(xs[i]-xs[i-1])*d0/(d0-d1));}}
    const limits=[...new Set([...xs,...crossings])].sort((a,b)=>a-b).map(x=>{const values=curves.map(curve=>at(curve.points,x));return[x,Math.min(...values),Math.max(...values)];});
    return limits.map(([x,lo],i)=>`${i?'L':'M'}${x.toFixed(2)},${lo.toFixed(2)}`).join(' ')+limits.slice().reverse().map(([x,,hi])=>`L${x.toFixed(2)},${hi.toFixed(2)}`).join(' ')+' Z';
  }const run=()=>{document.querySelectorAll('.dose-volume-viewer,.dose-sync-animation,.dvh-unified').forEach(function(element){delete element.dataset.initialized;});const initializers=[function(root){for(const viewer of root.querySelectorAll(".dose-volume-viewer")) loadPublishedDose(viewer, function initializeDoseViewers(root){
    globalThis.DmatReportFormat?.initialize(root);
    globalThis.DmatIsodose?.initialize(root);
    for(const viewer of root.querySelectorAll('.dose-volume-viewer')){if(viewer.dataset.initialized==='true')continue;viewer.dataset.initialized='true';let offsets=JSON.parse(viewer.querySelector('.dose-volume-offset-data')?.textContent||'[]');const cards=Array.from(viewer.querySelectorAll('.dose-volume-card')).map((card)=>({viewport:card.querySelector('.dose-volume-viewport'),stage:card.querySelector('.dose-volume-stage'),image:card.querySelector('.dose-volume-image'),frames:JSON.parse(card.querySelector('.dose-volume-data')?.textContent||'[]'),slider:card.querySelector('.dose-slice-slider'),sliceOverlay:card.querySelector('.dose-slice-overlay'),zoomLabel:card.querySelector('.dose-zoom-label')}));if(!offsets.length||!cards.length||!cards.some((card)=>card.slider))continue;let scale=1,translateX=0,translateY=0,index=Math.max(0,Math.min(offsets.length-1,Number(viewer.dataset.initialIndex)||0));const applyTransform=()=>{for(const card of cards){const transformTarget=card.stage||card.image;if(transformTarget)transformTarget.style.transform=`translate3d(${translateX}px,${translateY}px,0) scale(${scale})`;card.viewport?.classList.toggle('is-zoomed',scale>1.001);if(card.zoomLabel)card.zoomLabel.textContent=`${Math.round(scale*100)}%`;}},resetTransform=()=>{scale=1;translateX=0;translateY=0;applyTransform();},showFrame=(next)=>{index=Math.max(0,Math.min(offsets.length-1,Number(next)||0));viewer.dataset.initialIndex=String(index);for(const card of cards){if(card.slider)card.slider.value=String(index);const frame=card.frames[index];if(!frame||!card.image)continue;globalThis.DmatBinaryImages.setImage(card.image,frame.src);card.image.alt=`Dose colorwash slice ${index+1} of ${offsets.length}`;if(card.sliceOverlay)card.sliceOverlay.textContent=`Slice ${index+1}/${offsets.length}`;}applyTransform();},zoom=(factor)=>{scale=Math.max(1,Math.min(6,scale*factor));if(scale===1){translateX=0;translateY=0;}applyTransform();};for(const card of cards){for(const name of ['input','change','pointerup'])card.slider?.addEventListener(name,()=>showFrame(card.slider.value));card.slider?.addEventListener('pointerdown',event=>event.stopPropagation());}for(const button of viewer.querySelectorAll('[data-dose-action="zoom-out"]'))button.addEventListener('click',()=>zoom(1/1.25));for(const button of viewer.querySelectorAll('[data-dose-action="zoom-in"]'))button.addEventListener('click',()=>zoom(1.25));for(const button of viewer.querySelectorAll('[data-dose-action="reset"]'))button.addEventListener('click',resetTransform);for(const card of cards){const viewport=card.viewport;if(!viewport)continue;viewport.addEventListener('wheel',(event)=>{if(!event.deltaY)return;event.preventDefault();showFrame(index+(event.deltaY>0?1:-1));},{passive:false});viewport.addEventListener('keydown',(event)=>{if(['ArrowRight','ArrowDown','ArrowLeft','ArrowUp'].includes(event.key)){event.preventDefault();showFrame(index+(['ArrowRight','ArrowDown'].includes(event.key)?1:-1));}else if(event.key==='+'||event.key==='='){event.preventDefault();zoom(1.25);}else if(event.key==='-'){event.preventDefault();zoom(1/1.25);}else if(event.key==='0'){event.preventDefault();resetTransform();}});viewport.addEventListener('dblclick',resetTransform);}globalThis.DmatDoseViews?.bind(viewer,(nextOffsets,nextFrames,initial,view)=>{offsets=nextOffsets;cards.forEach((card,i)=>{card.frames=nextFrames[i];if(card.slider){card.slider.max=String(offsets.length-1);card.slider.setAttribute('max',String(offsets.length-1));card.slider.setAttribute('aria-label',view+' slice');}});resetTransform();showFrame(initial);});if(!viewer._doseFrames)showFrame(index);}
  });},function initializeDoseAnimations(root){
    globalThis.DmatIsodose?.initialize(root);
    for(const animation of root.querySelectorAll('.dose-sync-animation')){if(animation.dataset.initialized==='true')continue;animation.dataset.initialized='true';let offsets=JSON.parse(animation.querySelector('.dose-sync-offset-data')?.textContent||'[]');const cards=Array.from(animation.querySelectorAll('.dose-sync-card')).map((card)=>({image:card.querySelector('.dose-sync-image'),sliceOverlay:card.querySelector('.dose-slice-overlay'),frames:JSON.parse(card.querySelector('.dose-sync-plan-data')?.textContent||'[]')}));if(!offsets.length||!cards.length)continue;let index=Math.max(0,Math.min(offsets.length-1,Number(animation.dataset.initialIndex)||0));const show=()=>{animation.dataset.initialIndex=String(index);for(const card of cards){const frame=card.frames[index];if(!frame||!card.image)continue;globalThis.DmatBinaryImages.setImage(card.image,frame.src);card.image.alt=`Dose colorwash slice ${index+1} of ${offsets.length}`;if(card.sliceOverlay)card.sliceOverlay.textContent=`Slice ${index+1}/${offsets.length}`;}};globalThis.DmatDoseViews?.bind(animation,(nextOffsets,nextFrames,initial)=>{offsets=nextOffsets;cards.forEach((card,i)=>{card.frames=nextFrames[i];});index=initial;show();});if(!animation._doseFrames)show();const interval=Math.max(150,Number(animation.dataset.frameInterval)||450),timer=setInterval(()=>{if(!animation.isConnected){clearInterval(timer);return;}index=(index+1)%offsets.length;show();},interval);}
  },function initializeUnifiedDvh(root){
    globalThis.DmatStructureDisplay?.wire(root,()=>{if(state.analysis)refreshStructureDisplayNames(state.analysis);});
    if(root?.__dmatRetainedVisuals&&typeof restoreReportVisualState==='function'){const retained=root.__dmatRetainedVisuals;delete root.__dmatRetainedVisuals;restoreReportVisualState(root,retained);}
    for(const viewer of root.querySelectorAll('.dvh-unified')){if(viewer.dataset.initialized==='true')continue;viewer.dataset.initialized='true';const planToggles=Array.from(viewer.querySelectorAll('[data-dvh-plan-toggle]')),structureToggles=Array.from(viewer.querySelectorAll('[data-dvh-structure-toggle]')),labelToggles=Array.from(viewer.querySelectorAll('[data-dvh-label-toggle]')),allToggles=[...planToggles,...structureToggles,...labelToggles],enabled=(controls,key)=>controls.find((input)=>Object.values(input.dataset).includes(key))?.checked!==false,update=()=>{for(const input of allToggles){if(input.checked)input.setAttribute('checked','');else input.removeAttribute('checked');}for(const curve of viewer.querySelectorAll('.dvh-curve'))curve.style.display=enabled(planToggles,curve.dataset.dvhPlan)&&enabled(structureToggles,curve.dataset.dvhStructure)?'':'none';for(const envelope of viewer.querySelectorAll('.dvh-target-envelope')){const curves=JSON.parse(envelope.dataset.targetCurves||'[]').filter(curve=>enabled(structureToggles,curve.structure));envelope.setAttribute('d',targetDvhEnvelopePath(curves));envelope.style.display=enabled(planToggles,envelope.dataset.dvhPlan)&&curves.length>1?'':'none';}const objectiveFocus=viewer.dataset.dvhObjectiveFocus||'';for(const annotation of viewer.querySelectorAll('.dvh-goal-annotation')){annotation.style.display=enabled(structureToggles,annotation.dataset.dvhStructure)&&enabled(labelToggles,annotation.dataset.dvhStructure)?'':'none';for(const objective of annotation.querySelectorAll('.dvh-goal-objective'))objective.style.display=!objectiveFocus||objectiveFocus===`${annotation.dataset.dvhStructure}:${objective.dataset.dvhObjective}`?'':'none';}},positionGroup=(group,rawX,rawY)=>{const svg=group.ownerSVGElement,viewBox=svg?.viewBox?.baseVal,baseX=Number(group.dataset.labelX)||0,baseY=Number(group.dataset.labelY)||0,width=Number(group.dataset.labelWidth)||0,height=Number(group.dataset.labelHeight)||0,minX=(viewBox?.x||0)+4-baseX,maxX=(viewBox?.x||0)+(viewBox?.width||1120)-width-4-baseX,minY=(viewBox?.y||0)+4-baseY,maxY=(viewBox?.y||0)+(viewBox?.height||650)-height-4-baseY,x=Math.max(minX,Math.min(maxX,Number(rawX)||0)),y=Math.max(minY,Math.min(maxY,Number(rawY)||0));group.dataset.goalLabelOffsetX=String(x);group.dataset.goalLabelOffsetY=String(y);group.setAttribute('transform',`translate(${x} ${y})`);const anchorX=Number(group.dataset.anchorX)||0,anchorY=Number(group.dataset.anchorY)||0,boxX=baseX+x,boxY=baseY+y,leaderX=Math.max(boxX,Math.min(boxX+width,anchorX)),leaderY=Math.max(boxY,Math.min(boxY+height,anchorY)),leader=group.previousElementSibling;if(leader?.classList?.contains('goal-label-leader'))leader.setAttribute('d',`M${anchorX},${anchorY} L${leaderX},${leaderY}`);return{x,y};},svgPoint=(event,svg)=>{const matrix=svg?.getScreenCTM?.();if(matrix&&svg?.createSVGPoint){const point=svg.createSVGPoint();point.x=event.clientX;point.y=event.clientY;return point.matrixTransform(matrix.inverse());}const rect=svg?.getBoundingClientRect?.(),viewBox=svg?.viewBox?.baseVal;return{x:(event.clientX-(rect?.left||0))/(rect?.width||1)*(viewBox?.width||1120)+(viewBox?.x||0),y:(event.clientY-(rect?.top||0))/(rect?.height||1)*(viewBox?.height||650)+(viewBox?.y||0)};};for(const input of allToggles){input.addEventListener('change',()=>{delete viewer.dataset.dvhObjectiveFocus;update();});if('dvhStructureToggle' in input.dataset||'dvhPlanToggle' in input.dataset)input.addEventListener('dblclick',(event)=>{event.preventDefault();if(input.disabled)return;const isPlan='dvhPlanToggle' in input.dataset;for(const candidate of (isPlan?planToggles:structureToggles))candidate.checked=candidate===input&&!candidate.disabled;if(!isPlan)for(const candidate of labelToggles)candidate.checked=!candidate.disabled&&candidate.dataset.dvhLabelToggle===input.dataset.dvhStructureToggle;delete viewer.dataset.dvhObjectiveFocus;update();});}for(const [selector,controls,on] of [['[data-dvh-plan-all-on]',planToggles,true],['[data-dvh-plan-all-off]',planToggles,false],['[data-dvh-all-on]',[...structureToggles,...labelToggles],true]])for(const button of viewer.querySelectorAll(selector))button.addEventListener('click',()=>{for(const candidate of controls)candidate.checked=on&&!candidate.disabled;delete viewer.dataset.dvhObjectiveFocus;update();});for(const button of viewer.querySelectorAll('[data-dvh-all-off]'))button.addEventListener('click',()=>{for(const candidate of [...structureToggles,...labelToggles])candidate.checked=false;delete viewer.dataset.dvhObjectiveFocus;update();});for(const name of viewer.querySelectorAll('.dvh-plan-toggles label span,.dvh-structure-toggles label span'))name.addEventListener('dblclick',event=>{event.preventDefault();const input=name.closest('label')?.querySelector('[data-dvh-plan-toggle],[data-dvh-structure-toggle]');if(input)input.dispatchEvent(new input.ownerDocument.defaultView.Event('dblclick',{bubbles:true,cancelable:true}));});for(const [index,group] of Array.from(viewer.querySelectorAll('.goal-label-group')).entries()){if(!group.dataset.goalLabelKey)group.dataset.goalLabelKey=`label-${index}`;positionGroup(group,group.dataset.goalLabelOffsetX,group.dataset.goalLabelOffsetY);let drag=null;group.addEventListener('pointerdown',(event)=>{if(event.button!==0)return;event.preventDefault();event.stopPropagation();const point=svgPoint(event,group.ownerSVGElement);drag={pointerId:event.pointerId,startX:point.x,startY:point.y,offsetX:Number(group.dataset.goalLabelOffsetX)||0,offsetY:Number(group.dataset.goalLabelOffsetY)||0};group.classList.add('is-dragging');group.setPointerCapture?.(event.pointerId);});group.addEventListener('pointermove',(event)=>{if(!drag||event.pointerId!==drag.pointerId)return;event.preventDefault();const point=svgPoint(event,group.ownerSVGElement);positionGroup(group,drag.offsetX+point.x-drag.startX,drag.offsetY+point.y-drag.startY);});const end=(event)=>{if(!drag||event.pointerId!==drag.pointerId)return;group.releasePointerCapture?.(event.pointerId);group.classList.remove('is-dragging');drag=null;};group.addEventListener('pointerup',end);group.addEventListener('pointercancel',end);group.addEventListener('dblclick',(event)=>{event.preventDefault();event.stopPropagation();positionGroup(group,0,0);});}update();}
  }];globalThis.DmatDoseProfile?.initialize(document);for(const initialize of initializers){try{initialize(document)}catch(error){console.error('Standalone report control initialization failed.',error)}}};if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run,{once:true});else run();})();

(function guard(){const prevent=e=>e.preventDefault();for(const name of ['contextmenu','copy','cut','selectstart','dragstart'])document.addEventListener(name,prevent);document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&['a','c','x','p','s'].includes(e.key.toLowerCase()))e.preventDefault();});})();
}