'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname,'..');
const formal = fs.existsSync(path.join(root,'server','category-blueprint.cjs')) && fs.existsSync(path.join(root,'category-profiles','us-lingerie.json')) ? root : path.resolve(root,'..');
const appJs=fs.readFileSync(path.join(root,'web','app.js'),'utf8');
const html=fs.readFileSync(path.join(root,'web','index.html'),'utf8');
const profile=JSON.parse(fs.readFileSync(path.join(formal,'category-profiles','us-lingerie.json'),'utf8'));
const {buildBuiltinBlueprints}=require(path.join(formal,'server','category-blueprint.cjs'));
const blueprints=buildBuiltinBlueprints(profile);
function harness(){
  const nodes=new Map();
  function node(id){
    if(!nodes.has(id)){
      const classes=new Set(['hidden']);
      const attrs=new Map();
      const listeners=new Map();
      nodes.set(id,{id,value:'',innerHTML:'',textContent:'',dataset:{},style:{},classList:{add:k=>classes.add(k),remove:k=>classes.delete(k),contains:k=>classes.has(k),toggle(k,v){if(v===undefined)v=!classes.has(k);if(v)classes.add(k);else classes.delete(k);return v;}},setAttribute(k,v){attrs.set(k,String(v));},getAttribute(k){return attrs.has(k)?attrs.get(k):null;},hasAttribute(k){return attrs.has(k);},closest(){return null;},querySelectorAll(){return[];},addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(fn);},emit(type,evt){(listeners.get(type)||[]).forEach(fn=>fn(evt));},focus(){},scrollIntoView(){}});
    }
    return nodes.get(id);
  }
  const context=vm.createContext({document:{title:'Test',getElementById:node,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}},window:{addEventListener(){}},structuredClone,TextEncoder,console,confirm:()=>true,alert:()=>{},localStorage:{getItem:()=>null,setItem(){}},sessionStorage:{getItem:()=>null},setTimeout:()=>0,clearTimeout:()=>{},blueprints,profile});
  const run=code=>vm.runInContext(code,context);
  new vm.Script(appJs.replace(/initUiThemeToggle\(\);\s*bindEvents\(\);\s*checkLicenseAndBoot\(\);\s*$/,'')).runInContext(context);
  run("state.blueprints=structuredClone(blueprints);state.subCategories=state.blueprints;state.colorMapDictionary=profile.colorMapDictionary||{};updateCardSummaryDom=()=>{};syncToggleAllBtnLabel=()=>{};syncBuilderSelectionUi=()=>{};initBuilderStepScrollspy=()=>{};renderBuilderImageColorAssist=()=>{};inspectBuilderProductImages=async()=>null;");
  return {run,node,context};
}



test('模板中心：采集时间最新优先、历史创建时间标注、无记录不伪造、筛选不改变倒序',()=>{
  const {run,node}=harness();
  run("state.blueprints.push({...state.blueprints[5],id:'older_scan',isBuiltin:false,scannedAt:'2026-11-01T01:02:03Z'},{...state.blueprints[5],id:'latest_scan',isBuiltin:false,userEdited:true,scanInfo:{exportedAt:'2026-12-12T03:04:05Z'}},{...state.blueprints[5],id:'unknown_scan',isBuiltin:false,scanInfo:{exportedAt:'bad-date'}});state.subCategories=[...state.subCategories,{id:'legacy_dated',label:'旧版节点',isCustom:true,createdAt:Date.parse('2026-12-13T00:00:00Z')}];renderBlueprintCenter()");
  const cards=()=>[...node('blueprintTemplatesList').innerHTML.matchAll(/<article class="blueprint-template" data-center-id="([^"]+)">([\s\S]*?)<\/article>/g)];
  assert.deepEqual(cards().slice(0,3).map(c=>c[1]),['latest_scan','older_scan','legacy_dated']);
  assert.match(cards()[0][2],/采集时间：2026-12-1[12] \d{2}:04:05/);
  assert.match(cards()[1][2],/采集时间：2026-(?:10-31|11-01) \d{2}:02:03/);
  assert.match(cards()[2][2],/创建时间：/);
  assert.match(cards().find(c=>c[1]==='unknown_scan')[2],/采集时间未记录/);
  assert.match(cards().find(c=>c[1]==='everyday_bras')[2],/系统内置 · 无采集时间/);
  run("blueprintCenterFilter='custom';renderBlueprintCenter()");
  assert.deepEqual(cards().map(c=>c[1]),['latest_scan','older_scan','unknown_scan']);
  assert.equal(run("state.blueprints.at(-3).id"),'older_scan');
  run("state.pendingScannedBlueprints=[{...state.blueprints.at(-3),label:'Old pending'},{...state.blueprints.at(-2),label:'New pending'}];renderBlueprintCenter()");
  const pending=node('pendingBlueprintsBanner').innerHTML;
  assert.ok(pending.indexOf('New pending')<pending.indexOf('Old pending'));
});
test('合并中心：六栏导航、默认折叠、统一卡片去重与四类实时筛选',()=>{
  const nav=html.match(/<nav class="tabs">([\s\S]*?)<\/nav>/)[1];
  const tabs=[...nav.matchAll(/<button class="tab(?: active)?" data-tab="([^"]+)"/g)].map(x=>x[1]);
  assert.equal(tabs.length,6);assert.equal(tabs.at(-1),'blueprints');assert.ok(!tabs.includes('categories'));
  assert.match(nav,/data-tab="blueprints">⑥ 类目与必填模板中心 \(<span id="navBlueprintCountBadge">0<\/span>\)/);
  assert.doesNotMatch(html,/id="tab-categories"|data-tab="categories"/);
  const details=html.match(/<details\b[^>]*id="legacyCategoryToolsDetails"[^>]*>/)[0];
  assert.doesNotMatch(details,/\sopen(?:\s|=|>)/);
  for(const id of ['legacyCategoryToolsDetails','subCatSelectedHint','blueprintCenterSearch','blueprintCenterSearchClear','blueprintCenterFilterBar','remoteScanCard','pendingBlueprintsBanner','subCatCompetitorAsin','subCatOpenBrowserBtn','subCatCnName','subCatEnName','subCatPathEn','subCatPathZh','subCatBrowseNodeId','subCatSizeMode','subCatIsExotic','subCatModalMsg','subCatSaveBtn'])assert.equal([...html.matchAll(new RegExp('id="'+id+'"','g'))].length,1,id);
  assert.ok(html.indexOf('id="remoteScanCard"')<html.indexOf('id="pendingBlueprintsBanner"'));
  assert.ok(html.indexOf('id="pendingBlueprintsBanner"')<html.indexOf('id="blueprintTemplatesCard"'));
  assert.ok(html.indexOf('id="blueprintTemplatesCard"')<html.indexOf('id="legacyCategoryToolsDetails"'));
  const {run,node,context}=harness();
  run("state.blueprints.push({...state.blueprints[5],id:'scan_test',isBuiltin:false,label:'扫描家具',cnName:'家具测试',enName:'Scanned Fixture',categoryPath:['Home','Fixture'],categoryPathZh:['家居','配件'],browseNodeId:'881234'});state.subCategories=[...state.subCategories,{id:'scan_test',label:'重复旧节点',isCustom:true},{id:'legacy_test',label:'旧版睡衣',cnName:'旧版睡衣',enName:'Legacy Sleepwear',categoryPath:['Clothing','Sleepwear'],categoryPathZh:['服饰','睡衣'],browseNodeId:'771234',defaultSizeMode:'ALPHA',isCustom:true}];state.builderProducts=[{selected:true},{selected:false}];bindSubCatModalEvents();bindSubCatModalEvents();");
  const ids=()=>[...node('blueprintTemplatesList').innerHTML.matchAll(/data-center-id="([^"]+)"/g)].map(x=>x[1]);
  assert.equal(ids().length,9);assert.equal(new Set(ids()).size,9);assert.equal(ids().filter(x=>x==='scan_test').length,1);
  assert.match(node('blueprintTemplatesList').innerHTML,/旧版纯节点 · 沿用服饰表单/);
  assert.equal(node('subCatSelectedHint').textContent,'当前已勾选 1 款在线产品');
  const filter=value=>node('blueprintCenterFilterBar').emit('click',{target:{closest:()=>({dataset:{bpFilter:value}})}});
  filter('custom');assert.deepEqual(ids(),['scan_test']);
  filter('builtin');assert.equal(ids().length,7);assert.ok(!ids().includes('scan_test'));
  filter('legacy');assert.deepEqual(ids(),['legacy_test']);
  filter('all');assert.equal(ids().length,9);
  const search=node('blueprintCenterSearch');
  for(const [q,id] of [['家具测试','scan_test'],['Scanned Fixture','scan_test'],['配件','scan_test'],['881234','scan_test'],['Legacy Sleepwear','legacy_test'],['771234','legacy_test']]){
    search.value=q;search.emit('input',{target:search});assert.deepEqual(ids(),[id],q);
  }
  node('blueprintCenterSearchClear').emit('click',{});assert.equal(search.value,'');assert.equal(ids().length,9);
  let tab='';context.document.querySelector=sel=>({click(){tab=sel;}});
  run('window.openSubCatModal(0)');assert.equal(tab,'.tab[data-tab="blueprints"]');
  const clickLegacy=cls=>node('blueprintTemplatesList').emit('click',{target:{closest:s=>s===cls?{dataset:{id:'legacy_test'}}:null}});
  clickLegacy('.subcat-edit-btn');
  assert.equal(node('legacyCategoryToolsDetails').open,true);
  assert.equal(node('subCatCnName').value,'旧版睡衣');assert.equal(node('subCatBrowseNodeId').value,'771234');
});
test('统一蓝图编辑器：尺码制式及成人受限标志正确保存为字符串和布尔值',async()=>{
  const {run,node}=harness();
  run("openBlueprintEditor({...state.blueprints[5],defaultSizeMode:'GENERIC',isExotic:false});globalThis.calls=[];api=async(url,opts)=>{calls.push({url,opts});return{blueprints:state.blueprints,pendingScannedBlueprints:[]}};");
  assert.match(node('blueprintEditorBody').innerHTML,/data-bp-key="defaultSizeMode"/);
  for(const mode of ['AUTO','ALPHA','GENERIC'])assert.match(node('blueprintEditorBody').innerHTML,new RegExp('value="'+mode+'"'));
  assert.match(node('blueprintEditorBody').innerHTML,/data-bp-key="isExotic"/);
  run("applyBlueprintEditorInput({dataset:{bpKey:'defaultSizeMode'},value:'AUTO'});applyBlueprintEditorInput({dataset:{bpKey:'isExotic'},checked:true});");
  assert.equal(run('editingBlueprint.defaultSizeMode'),'AUTO');assert.equal(run('editingBlueprint.isExotic'),true);
  run("applyBlueprintEditorInput({dataset:{bpKey:'isExotic'},checked:false});");assert.equal(run('editingBlueprint.isExotic'),false);
  run("applyBlueprintEditorInput({dataset:{bpKey:'isExotic'},checked:true});");
  await run('saveEditingBlueprint()');assert.equal(run('calls[0].opts.body.blueprint.defaultSizeMode'),'AUTO');assert.equal(run('calls[0].opts.body.blueprint.isExotic'),true);
});
test('动态模板 Section 03：标题按钮固定在变体主题后，0/1/2/3/4 轴布局及填充行为',()=>{
  const {run}=harness();
  run("state.builderProducts=[{...createEmptyBuilderProduct(),subCategoryId:'us_furniture_legs',enTitle:'Furniture Legs',gtinExempt:true,variants:[{axisValues:{size:'6 Inch',color:'Black',style:'Modern',itemPackageQuantity:'4'},variantTitle:'Old title',priceUsd:25}]}];");
  run("state.blueprints.find(b=>b.id==='us_furniture_legs').variationThemes.push({key:'TEST_3',label:'Test three axes',enabled:true,axes:[{key:'size',label:'尺寸'},{key:'color',label:'颜色'},{key:'style',label:'样式'}]},{key:'TEST_4',label:'Test four axes',enabled:true,axes:[{key:'size',label:'尺寸'},{key:'color',label:'颜色'},{key:'style',label:'样式'},{key:'itemPackageQuantity',label:'包装数量'}]});");
  for(const [theme,axisCount,expectedTitle] of [
    ['NONE',0,'Furniture Legs'],
    ['颜色',1,'Furniture Legs, Black'],
    ['尺寸 + 颜色',2,'Furniture Legs, 6 Inch, Black'],
    ['TEST_3',3,'Furniture Legs, 6 Inch, Black, Modern'],
    ['TEST_4',4,'Furniture Legs, 6 Inch, Black, Modern, 4']
  ]){
    run("Object.assign(state.builderProducts[0],{variationTheme:"+JSON.stringify(theme)+"});state.builderProducts[0].variants[0].variantTitle='Old title';");
    assert.equal(run('getSelectedBlueprintTheme(state.builderProducts[0]).axes.length'),axisCount,theme);
    const markup=run('renderDynamicVariation(state.builderProducts[0],0)');
    const toolbar=markup.slice(0,markup.indexOf(axisCount?'<div class="variant-quick-gen':'<div class="blueprint-axis-table"'));
    const left=toolbar.match(/<div class="inline-row variant-toolbar-left"[^>]*>([\s\S]*?)<\/div>/)?.[1]||'';
    assert.match(left,/<select id="b-0-variationTheme"[\s\S]*?<\/select><\/label><button type="button" class="btn bp-fill-titles"\s+data-pidx="0"\s+style="white-space:nowrap;">✨ 按父标题自动填充变体标题<\/button>/,theme);
    assert.match(toolbar,/<\/div><label class="inline-row"><input type="checkbox" class="builder-product-exempt-cb"[^>]*>整款免UPC<\/label><\/div>$/,theme);
    assert.equal([...markup.matchAll(/class="btn bp-fill-titles"/g)].length,1,theme);
    const quick=markup.match(/<div class="(variant-quick-gen[^"]*)"[^>]*>([\s\S]*?)<\/div>/);
    if(axisCount){
      assert.ok(quick,theme);
      assert.equal(quick[1],axisCount===1?'variant-quick-gen bp-axes-1':axisCount>=3?'variant-quick-gen bp-axes-3':'variant-quick-gen',theme);
      assert.doesNotMatch(quick[2],/bp-fill-titles/,theme);
      assert.equal([...quick[2].matchAll(/data-quick-axis=/g)].length,axisCount,theme);
    }else assert.equal(quick,null);
    assert.equal(run("handleDynamicBuilderClick(state.builderProducts[0],{classList:{contains:k=>k==='bp-fill-titles'}})"),true,theme);
    assert.equal(run('state.builderProducts[0].variants[0].variantTitle'),expectedTitle,theme);
    assert.ok(run('renderDynamicVariation(state.builderProducts[0],0)').includes('value="'+expectedTitle+'"'),theme);
  }
  const css=fs.readFileSync(path.join(root,'web','styles.css'),'utf8');
  assert.match(css,/\.variant-quick-gen\.bp-axes-1\s*\{\s*grid-template-columns:\s*1\.4fr 0\.8fr auto auto;\s*\}/);
  assert.match(css,/\.variant-quick-gen\.bp-axes-3\s*\{\s*grid-template-columns:\s*1\.1fr 1\.1fr 1\.1fr 0\.8fr auto auto;\s*\}/);
  assert.match(css,/@media \(max-width: 1100px\)\s*\{[^}]*\}[\s\S]*?\.variant-quick-gen,\s*\.variant-quick-gen\.bp-axes-1,\s*\.variant-quick-gen\.bp-axes-3\s*\{\s*grid-template-columns:\s*1fr 1fr;\s*\}/);
});
test('语法、模板中心 DOM ID 唯一及必要闭合',()=>{
  assert.doesNotThrow(()=>new vm.Script(appJs));
  for(const id of ['navBlueprintCountBadge','builderAddTemplateSelect','builderSelectedTemplateMeta','builderGotoBlueprintsBtn','sampleXlsxDownloadLink','pendingBlueprintsBanner','blueprintTemplatesCard','blueprintTemplatesList','blueprintEditorModal','blueprintEditorBody','blueprintEditorMsg','saveBlueprintBtn','closeBlueprintEditorBtn','scanJsonModal','scanJsonText','scanJsonFile','compileScanJsonBtn','importScanJsonBtn','editEnTitleLabel','editEnHighlightsWrap']){
    assert.equal([...html.matchAll(new RegExp('id="'+id+'"','g'))].length,1,id);
    assert.ok(appJs.includes(id),id);
  }
  assert.equal([...html.matchAll(/id="tab-blueprints"/g)].length,1);
  assert.match(html,/<button class="tab" data-tab="blueprints">/);
  for(const tag of ['section','fieldset','div','form','textarea','label','details'])assert.equal([...html.matchAll(new RegExp('<'+tag+'(?:\\s|>)','gi'))].length,[...html.matchAll(new RegExp('</'+tag+'>','gi'))].length,tag);
});
test('内置文胸、内裤及硬百货按各自蓝图判定必填',()=>{
  const {run}=harness();
  const keys=id=>JSON.parse(run("JSON.stringify(getProductMissingFields({...createEmptyBuilderProduct(),subCategoryId:"+JSON.stringify(id)+"}).map(x=>x.key))"));
  assert.ok(keys('everyday_bras').includes('braDesign'));
  assert.ok(!keys('womens_panties').includes('braDesign'));
  assert.ok(!keys('womens_panties').includes('underwireType'));
  assert.ok(keys('womens_panties').includes('riseStyle'));
  assert.ok(keys('us_furniture_legs').includes('custom-itemHeight'));
  assert.ok(!keys('us_furniture_legs').includes('fabric'));
  assert.ok(keys('us_water_filter').includes('custom-compatibleDevices'));
});
test('75/200 标题与亮点显隐，切换不清空草稿',()=>{
  const {run,node}=harness();
  run("state.builderProducts=[{...createEmptyBuilderProduct(),subCategoryId:'everyday_bras',enTitle:'A'.repeat(180),enHighlights:'saved',customAttributes:{material:'Wood'}}];renderBuilderProducts()");
  assert.match(node('builderProductsList').innerHTML,/180 \/ 75/);
  assert.match(node('builderProductsList').innerHTML,/id="b-0-enHighlights"/);
  run("state.builderProducts[0].subCategoryId='us_furniture_legs';renderBuilderProducts()");
  assert.match(node('builderProductsList').innerHTML,/180 \/ 200/);
  assert.doesNotMatch(node('builderProductsList').innerHTML,/id="b-0-enHighlights"/);
  assert.equal(run("state.builderProducts[0].enHighlights"),'saved');
  assert.equal(run("state.builderProducts[0].customAttributes.material"),'Wood');
});
test('家具腿双轴和净水滤芯包装轴，渲染、收集、生成及数值单位',()=>{
  const {run,node}=harness();
  run("state.builderProducts=[{...createEmptyBuilderProduct(),subCategoryId:'us_furniture_legs',styleNo:'LEG-1',enTitle:'Furniture Legs',enBullet1:'Wood',enDescription:'Replacement legs',pkgLengthCm:10,pkgWidthCm:10,pkgHeightCm:10,pkgWeightKg:1,variationTheme:'尺寸 + 颜色',customAttributes:{material:'Wood',finishType:'Unfinished',mountingType:'Screw-In',itemHeight:{value:'6',unit:'Inches'},numberOfPieces:'4'},variants:[{axisValues:{size:'6 Inch',color:'Black'},priceUsd:24.99,gtinExempt:true}]}];renderBuilderProducts()");
  assert.match(node('builderProductsList').innerHTML,/data-axis-key="size"/);
  assert.match(node('builderProductsList').innerHTML,/data-axis-key="color"/);
  assert.match(node('builderProductsList').innerHTML,/data-custom-key="itemHeight"/);
  let payload=JSON.parse(run('JSON.stringify(validateAndCollectBuilderProducts())'));
  assert.equal(payload[0].variants[0].axisValues.size,'6 Inch');
  assert.equal(payload[0].variants[0].imageGroupKey,'Black');
  assert.equal(payload[0].customAttributes.itemHeight.unit,'Inches');
  run("Object.assign(state.builderProducts[0],{subCategoryId:'us_water_filter',variationTheme:'包装内数量',customAttributes:{compatibleDevices:'Model A',material:'Carbon',externalTestingCertification:'Example',productBenefits:'Replacement',unitCount:{value:'1',unit:'Count'}},variants:[{axisValues:{itemPackageQuantity:'2'},priceUsd:19.99}]});renderBuilderProducts()");
  assert.match(node('builderProductsList').innerHTML,/data-axis-key="itemPackageQuantity"/);
  assert.match(node('builderProductsList').innerHTML,/data-custom-key="compatibleDevices"/);
  payload=JSON.parse(run('JSON.stringify(validateAndCollectBuilderProducts())'));
  assert.equal(payload[0].variants[0].imageGroupKey,'2');
  run("state.builderProducts[0].quickAxisValues={itemPackageQuantity:'1,2,4'};state.builderProducts[0].quickPrice='19.99';handleDynamicBuilderClick(state.builderProducts[0],{classList:{contains:k=>k==='bp-gen-vars'}})");
  assert.equal(run("state.builderProducts[0].variants.length"),3);
  run("updateDynamicInput(state.builderProducts[0],{dataset:{customKey:'unitCount',customPart:'value',defaultUnit:'Count'},value:'0'})");
  assert.ok(run("getProductMissingFields(state.builderProducts[0]).some(x=>x.key==='custom-unitCount')"));
});
test('无变体、固定轴必填及动态样表链接',()=>{
  const {run,node}=harness();
  run("state.builderProducts=[{...createEmptyBuilderProduct(),subCategoryId:'us_water_filter',variationTheme:'NONE',variants:[{priceUsd:20}]}];state.blueprints.find(x=>x.id==='us_water_filter').axisFields[0].required=true;renderBuilderProducts()");
  assert.match(node('builderProductsList').innerHTML,/当前未作变体的必填规格/);
  assert.ok(run("getProductMissingFields(state.builderProducts[0]).some(x=>x.key==='fixed-itemPackageQuantity')"));
  assert.equal(run("collectDynamicProduct(state.builderProducts[0],state.builderProducts[0].variants).variants[0].imageGroupKey"),'__DEFAULT__');
  node('importSubCatSelect').value='us_water_filter';run('syncSampleXlsxLink()');
  assert.match(node('sampleXlsxDownloadLink').href,/blueprintId=us_water_filter/);
  node('importSubCatSelect').value='everyday_bras';run('syncSampleXlsxLink()');
  assert.equal(node('sampleXlsxDownloadLink').href,'/api/import/sample.xlsx');
});
test('扫描横幅 XSS 转义、编辑保存、删除和忽略 API',async()=>{
  const {run,node}=harness();
  run("state.pendingScannedBlueprints=[{...state.blueprints[5],label:'<img src=x onerror=alert(1)>',sourceStoreName:'<script>',scannedAt:'2026-12-12',scanInfo:{complete:true}}];renderBlueprintCenter()");
  assert.match(node('pendingBlueprintsBanner').innerHTML,/&lt;script&gt;/);
  assert.doesNotMatch(node('pendingBlueprintsBanner').innerHTML,/<img src=x/);
  run("openBlueprintEditor(state.pendingScannedBlueprints[0]);applyBlueprintEditorInput({dataset:{bpKey:'label'},value:'Edited'});applyBlueprintEditorInput({dataset:{bpTheme:'0'},checked:false});globalThis.calls=[];api=async(url,opts)=>{calls.push({url,opts});return{blueprints:state.blueprints,pendingScannedBlueprints:[]}}");
  assert.match(node('blueprintEditorBody').innerHTML,/整类固定默认项/);
  await run('saveEditingBlueprint()');
  assert.equal(run('calls[0].opts.body.blueprint.label'),'Edited');
  assert.equal(run('calls[0].opts.body.blueprint.userEdited'),true);
  assert.equal(run('calls[0].opts.body.blueprint.variationThemes[0].enabled'),false);
  await run("dispatchBlueprintAction('delete','us_furniture_legs')");
  assert.equal(run('calls[1].opts.method'),'DELETE');
  await run("dispatchBlueprintAction('dismiss','us_furniture_legs')");
  assert.equal(run('calls[2].url'),'/api/blueprints/pending/dismiss');
});
test('半成品扫描横幅告警、第6栏计数徽章与动态字段输入清空报错状态',()=>{
  const {run,node}=harness();
  run("state.pendingScannedBlueprints=[{...state.blueprints[5],id:'partial_bp',label:'Partial',scanInfo:{complete:false,missingTabs:['报价','安全与合规']}}];renderBlueprintCenter()");
  assert.match(node('navBlueprintCountBadge').textContent,/7\s*·\s*1待核对/);
  assert.match(node('pendingBlueprintsBanner').innerHTML,/仅扫部分 Tab（缺 报价、安全与合规）/);
  assert.doesNotThrow(()=>run("openBlueprintEditor({id:'minimal',label:'Minimal'})"));
  run("bindOnlineBuilderEvents();state.builderProducts=[{...createEmptyBuilderProduct(),subCategoryId:'us_furniture_legs',styleNo:'LEG1',enTitle:'Leg',enDescription:'Desc',enBullet1:'B1',pkgLengthCm:10,pkgWidthCm:5,pkgHeightCm:5,pkgWeightKg:0.5,variants:[{axisValues:{size:'8 Inch'},priceUsd:20}]}];renderBuilderProducts()");
  assert.equal(run("validateAndCollectBuilderProducts()"),null);
  const inp=node('b-0-custom-material');
  const errEl=node('err-0-custom-material');
  assert.equal(inp.getAttribute('aria-invalid'),'true');
  assert.equal(errEl.classList.contains('hidden'),false);
  inp.dataset={pidx:'0',customKey:'material',error:'err-0-custom-material'};
  inp.value='Solid Oak';
  node('builderProductsList').emit('input',{target:inp});
  assert.equal(run("state.builderProducts[0].customAttributes.material"),'Solid Oak');
  assert.equal(inp.getAttribute('aria-invalid'),'false');
  assert.equal(errEl.classList.contains('hidden'),true);
});
test('需要电池默认否预选校验与收集及人工切换为是',()=>{
  const {run,node}=harness();
  run("state.blueprints.push({id:'sg_bp',label:'Outdoor',domainType:'HARDLINES',titlePolicy:{maxChars:200,hasHighlights:false},supportsVariations:false,variationThemes:[{key:'NONE',label:'无变体',axes:[],enabled:true}],fixedDefaults:[{key:'isExpirationDatedProduct',labelZh:'产品是否过期',controlType:'radio',value:'否',options:['是','否']}],perProductRequiredFields:[{key:'batteriesRequired',labelZh:'需要电池吗？',controlType:'radio',required:true,defaultValue:'否',options:['是','否']}]});state.subCategories=state.blueprints;");
  run("state.builderProducts=[{...createEmptyBuilderProduct(),subCategoryId:'sg_bp',styleNo:'SG1',enTitle:'Cover',enDescription:'Desc',enBullet1:'B1',pkgLengthCm:10,pkgWidthCm:5,pkgHeightCm:5,pkgWeightKg:0.5,variants:[{priceUsd:20}]}];renderBuilderProducts()");
  assert.match(node('builderProductsList').innerHTML,/<option value="否" selected>/);
  assert.equal(run("getProductMissingFields(state.builderProducts[0]).length"),0);
  let payload=JSON.parse(run('JSON.stringify(validateAndCollectBuilderProducts())'));
  assert.equal(payload[0].customAttributes.batteriesRequired,'否');
  run("state.builderProducts[0].customAttributes.batteriesRequired='是'");
  payload=JSON.parse(run('JSON.stringify(validateAndCollectBuilderProducts())'));
  assert.equal(payload[0].customAttributes.batteriesRequired,'是');
});
test('内衣与内置硬百货类目在 04 区域均显示 需要电池吗？(默认 否)',()=>{
  const {run,node}=harness();
  run("state.builderProducts=[{...createEmptyBuilderProduct(),subCategoryId:'womens_panties',styleNo:'UW-1',enTitle:'Panties',enBullet1:'Soft',enDescription:'Desc',fabric:'85% Nylon',styleName:'日常',itemStyle:'Bikini',specialSize:'标准',unitCount:'1',riseStyle:'中腰',pkgLengthCm:20,pkgWidthCm:15,pkgHeightCm:3,pkgWeightKg:0.15,variants:[{color:'Black',size:'S',priceUsd:18}]}];renderBuilderProducts()");
  assert.match(node('builderProductsList').innerHTML,/id="b-0-batteriesRequired"/);
  assert.match(node('builderProductsList').innerHTML,/需要电池吗？/);
  let payload=JSON.parse(run('JSON.stringify(validateAndCollectBuilderProducts())'));
  assert.equal(payload[0].batteriesRequired,'否');
  run("state.builderProducts[0].batteriesRequired='是'");
  payload=JSON.parse(run('JSON.stringify(validateAndCollectBuilderProducts())'));
  assert.equal(payload[0].batteriesRequired,'是');
  run("state.builderProducts[0].subCategoryId='us_furniture_legs';renderBuilderProducts()");
  assert.match(node('builderProductsList').innerHTML,/data-custom-key="batteriesRequired"/);
  assert.match(node('builderProductsList').innerHTML,/<option value="否" selected>/);
});
test('第05节尺寸和重量默认收缩且含产品与包装8个选填项，不阻断提交',()=>{
  const {run,node}=harness();
  run("state.builderProducts=[{...createEmptyBuilderProduct(),subCategoryId:'womens_panties',styleNo:'UW-OPT',enTitle:'Panties',enBullet1:'Soft',enDescription:'Desc',fabric:'85% Nylon',styleName:'日常',itemStyle:'Bikini',specialSize:'标准',unitCount:'1',riseStyle:'中腰',variants:[{color:'Black',size:'S',priceUsd:18}]},{...createEmptyBuilderProduct(),subCategoryId:'us_furniture_legs',styleNo:'LEG-OPT',enTitle:'Furniture Legs',enBullet1:'Wood',enDescription:'Desc',variationTheme:'尺寸 + 颜色',itemLengthCm:'20',itemWeightKg:'0.12',customAttributes:{material:'Wood',finishType:'Unfinished',mountingType:'Screw-In',itemHeight:{value:'6',unit:'Inches'},numberOfPieces:'4'},variants:[{axisValues:{size:'6 Inch',color:'Black'},priceUsd:24.99}]}];renderBuilderProducts()");
  const html=node('builderProductsList').innerHTML;
  assert.match(html,/<span class="product-step-label">5\. 尺寸和重量<\/span>/);
  assert.doesNotMatch(html,/5\. 报价包装/);
  assert.match(html,/<details class="builder-sec-collapse" data-pidx="0"\s*>/);
  assert.doesNotMatch(html,/<details class="builder-sec-collapse" data-pidx="0"\s+open/);
  assert.match(html,/产品：尺寸和重量/);
  assert.match(html,/包装：尺寸和重量/);
  for(const uid of ['b-0-itemDimUnit','b-0-itemWeightUnit','b-0-pkgDimUnit','b-0-pkgWeightUnit']){
    assert.match(html,new RegExp(`id="${uid}"`));
  }
  assert.match(html,/Centimeters \(厘米\)/);
  assert.match(html,/Inches \(英寸\)/);
  assert.match(html,/Kilograms \(千克\)/);
  assert.match(html,/Pounds \(磅\)/);
  for(const k of ['itemLengthCm','itemWidthCm','itemHeightCm','itemWeightKg','pkgLengthCm','pkgWidthCm','pkgHeightCm','pkgWeightKg']){
    assert.match(html,new RegExp(`id="b-0-${k}"`));
    assert.equal(run(`isFieldRequiredForProduct(state.builderProducts[0],${JSON.stringify(k)})`),false);
    assert.equal(run(`isFieldRequiredForProduct(state.builderProducts[1],${JSON.stringify(k)})`),false);
  }
  assert.equal(run('getProductMissingFields(state.builderProducts[0]).length'),0);
  assert.equal(run('getProductMissingFields(state.builderProducts[1]).length'),0);
  let payload=JSON.parse(run('JSON.stringify(validateAndCollectBuilderProducts())'));
  assert.equal(payload.length,2);
  assert.equal(payload[0].itemLengthCm,0);
  assert.equal(payload[0].pkgWeightKg,0);
  assert.equal(payload[0].itemDimUnit,'Centimeters');
  assert.equal(payload[0].itemWeightUnit,'Kilograms');
  assert.equal(payload[1].itemLengthCm,20);
  assert.equal(payload[1].itemWeightKg,0.12);
  assert.equal(payload[1].itemWidthCm,0);
  assert.equal(payload[1].pkgLengthCm,0);
  run("Object.assign(state.builderProducts[1],{itemDimUnit:'Inches',itemWeightUnit:'Pounds',pkgDimUnit:'Inches',pkgWeightUnit:'Pounds'});renderBuilderProducts()");
  const htmlInch=node('builderProductsList').innerHTML;
  assert.match(htmlInch,/产品长 \(in\)/);
  assert.match(htmlInch,/产品重量 \(lb\)/);
  assert.match(htmlInch,/包装长 \(in\)/);
  assert.match(htmlInch,/包装重量 \(lb\)/);
  payload=JSON.parse(run('JSON.stringify(validateAndCollectBuilderProducts())'));
  assert.equal(payload[1].itemDimUnit,'Inches');
  assert.equal(payload[1].itemWeightUnit,'Pounds');
  assert.equal(payload[1].pkgDimUnit,'Inches');
  assert.equal(payload[1].pkgWeightUnit,'Pounds');
});
test('禁用 CSS scroll-target-group 并在点击第4步时锁定高亮第4步而不跳到第5步',()=>{
  const stylesCss=fs.readFileSync(path.join(root,'web','styles.css'),'utf8');
  assert.doesNotMatch(stylesCss,/scroll-target-group/);
  const {context,run}=harness();
  const makeLink=sec=>{
    const cls=new Set(sec===5?['product-step-link','target-current']:['product-step-link']);
    const attrs=new Map([['aria-current',sec===5?'true':'false']]);
    return {
      dataset:{pidx:'0',sec:String(sec)},
      classList:{
        toggle(k,v){const has=cls.has(k);const next=v===undefined?!has:Boolean(v);if(next)cls.add(k);else cls.delete(k);return next;},
        contains(k){return cls.has(k);}
      },
      setAttribute(k,v){attrs.set(k,String(v));},
      getAttribute(k){return attrs.has(k)?attrs.get(k):null;}
    };
  };
  const links=[1,2,3,4,5].map(makeLink);
  const nav={querySelectorAll:sel=>sel==='.product-step-link'?links:[]};
  context.CSS={supports:()=>true};
  context.document.querySelector=sel=>sel==='details.product-card[data-pidx="0"] .product-step-nav'?nav:null;
  run('setCardStepActive(0, 4, { lockMs: 800 })');
  assert.equal(links[3].classList.contains('target-current'),true);
  assert.equal(links[3].getAttribute('aria-current'),'true');
  assert.equal(links[4].classList.contains('target-current'),false);
  assert.equal(links[4].getAttribute('aria-current'),'false');
  assert.equal(run('builderStepClickLocks.get(0)?.secNum'),4);
});
test('第02节要点6为选填且留空不填，填写后可透传至第6条',()=>{
  const {run,node}=harness();
  run("state.builderProducts=[{...createEmptyBuilderProduct(),subCategoryId:'womens_panties',styleNo:'UW-B6',enTitle:'Panties',enBullet1:'B1',enDescription:'Desc',fabric:'85% Nylon',styleName:'日常',itemStyle:'Bikini',specialSize:'标准',unitCount:'1',riseStyle:'中腰',variants:[{color:'Black',size:'S',priceUsd:18}]},{...createEmptyBuilderProduct(),subCategoryId:'us_furniture_legs',styleNo:'LEG-B6',enTitle:'Furniture Legs',enBullet1:'B1',enBullet2:'B2',enBullet3:'B3',enBullet4:'B4',enBullet5:'B5',enBullet6:'B6',enDescription:'Desc',variationTheme:'尺寸 + 颜色',customAttributes:{material:'Wood',finishType:'Unfinished',mountingType:'Screw-In',itemHeight:{value:'6',unit:'Inches'},numberOfPieces:'4'},variants:[{axisValues:{size:'6 Inch',color:'Black'},priceUsd:24.99}]}];renderBuilderProducts()");
  const html=node('builderProductsList').innerHTML;
  assert.match(html,/id="b-0-enBullet6"/);
  assert.match(html,/要点 6 \(推荐，≤500 字符，选填，留空不填\)/);
  assert.equal(run("isFieldRequiredForProduct(state.builderProducts[0],'enBullet6')"),false);
  assert.equal(run('getProductMissingFields(state.builderProducts[0]).length'),0);
  const payload=JSON.parse(run('JSON.stringify(validateAndCollectBuilderProducts())'));
  assert.deepEqual(payload[0].enBullets,['B1','','','','']);
  assert.deepEqual(payload[1].enBullets,['B1','B2','B3','B4','B5','B6']);
});
test('第6栏模板卡片直达新增产品、工具栏模板选择与三段分组下拉',()=>{
  const {context,run,node}=harness();
  let switchedTo='';
  context.document.querySelector=sel=>sel==='.tab[data-tab="import"]'?{click(){switchedTo='import';}}:null;
  run("state.blueprints.push({id:'scan_camo',label:'Camo Sleeve',isBuiltin:false,domainType:'HARDLINES',titlePolicy:{maxChars:75,hasHighlights:true},supportsVariations:true,variationThemes:[{key:'COLOR',label:'颜色',axes:[{key:'color',label:'颜色'}],enabled:true}],perProductRequiredFields:[]});state.subCategories=[...state.subCategories,{id:'scan_camo',label:'Camo Sleeve',isCustom:true},{id:'custom_plain',label:'纯节点',isCustom:true}];");
  const selectHtml=run("buildSubCategorySelectHtml('scan_camo')");
  const idxCustom=selectHtml.indexOf('📐 自定义 / 已扫描必填模板');
  const idxBuiltin=selectHtml.indexOf('📦 内置类目必填模板');
  const idxPlain=selectHtml.indexOf('🏷 仅类目节点（沿用服饰通用表单）');
  assert.ok(idxCustom>=0 && idxBuiltin>idxCustom && idxPlain>idxBuiltin);
  run('renderBlueprintCenter()');
  const tplListHtml=node('blueprintTemplatesList').innerHTML;
  assert.match(tplListHtml,/data-bp-action="use-new"[^>]*>＋ 用此模板新增产品/);
  assert.match(tplListHtml,/data-bp-action="apply-selected"[^>]*>套用到已选款式/);
  const pickerHtml=node('builderAddTemplateSelect').innerHTML;
  assert.match(pickerHtml,/📐 自定义 \/ 紫鸟扫描模板/);
  assert.match(pickerHtml,/value="scan_camo"/);
  assert.match(node('builderSelectedTemplateMeta').textContent,/标题 ≤/);
  run("state.builderProducts=[createEmptyBuilderProduct()];");
  run("dispatchBlueprintAction('use-new','us_furniture_legs')");
  assert.equal(switchedTo,'import');
  assert.equal(run('state.builderProducts.length'),1);
  assert.equal(run('state.builderProducts[0].subCategoryId'),'us_furniture_legs');
  run("state.builderProducts[0].styleNo='LEG-1';");
  run("dispatchBlueprintAction('use-new','scan_camo')");
  assert.equal(run('state.builderProducts.length'),2);
  assert.equal(run('state.builderProducts[0].open'),false);
  assert.equal(run('state.builderProducts[1].open'),true);
  assert.equal(run('state.builderProducts[1].subCategoryId'),'scan_camo');
});

test('Tab ⑥ 远程采集：DOM 唯一、发起、轮询、超时提示与完成快捷操作',async()=>{
  const {run,node}=harness();
  for(const id of ['remoteScanCard','remoteScanStoreSelect','remoteScanAsin','remoteScanStartBtn','remoteScanCancelBtn','remoteScanSteps','remoteScanProgress','remoteScanActions']){
    assert.equal([...html.matchAll(new RegExp('id="'+id+'"','g'))].length,1,id);
    if(id!=='remoteScanCard')assert.ok(appJs.includes(id),id);
  }
  run("state.stores=[{id:1,store_name:'<店A>',enabled:1},{id:2,store_name:'店B',enabled:0}];syncRemoteScanStores();globalThis.remoteCalls=[];api=async(url,opts)=>{remoteCalls.push({url,opts});return url.endsWith('/remote-scan')?{ok:true,requestId:'R1',storeName:'店A',status:'QUEUED'}:{ok:true,status:'COMPLETED',blueprint:state.blueprints.find(b=>b.id==='us_furniture_legs'),blueprints:state.blueprints,pendingScannedBlueprints:[]}}");
  assert.match(node('remoteScanStoreSelect').innerHTML,/&lt;店A&gt;/);assert.doesNotMatch(node('remoteScanStoreSelect').innerHTML,/店B/);
  node('remoteScanStoreSelect').value='1';node('remoteScanAsin').value='B012345678';
  await run('startRemoteBlueprintScan()');
  assert.equal(run('remoteCalls[0].opts.body.asin'),'B012345678');
  assert.equal(node('remoteScanCancelBtn').disabled,false);
  run("remoteScanJob.startedAt=Date.now()-11000;renderRemoteScanProgress({status:'QUEUED'})");
  assert.match(node('remoteScanProgress').textContent,/未检测到/);
  assert.match(node('remoteScanSteps').innerHTML,/等待紫鸟接单/);
  assert.match(node('remoteScanSteps').innerHTML,/模板入库/);
  await run('pollRemoteScanStatus()');
  assert.equal(run('remoteCalls[1].url'),'/api/blueprints/remote-scan/R1');
  assert.match(node('remoteScanActions').innerHTML,/立即用此模板新增产品/);
  assert.match(node('remoteScanActions').innerHTML,/编辑模板/);assert.equal(node('remoteScanStartBtn').disabled,false);
  run("openBlueprintEditor({...state.blueprints[0],itemTypeKeyword:'PRIVATE PATH'})");
  assert.match(node('blueprintEditorBody').innerHTML,/Item Type Keyword/);
  assert.doesNotMatch(node('blueprintTemplatesList').innerHTML,/PRIVATE PATH/);
});

test('字段悬停解释弹窗、默认变体主题切换/禁用回退、中文路径编辑',()=>{
  const {run,node}=harness();
  run(`
    state.blueprints.push({
      id:'scanned_legs',
      label:'家具腿 (Furniture Legs)',
      categoryPath:['Tools & Home Improvement','Hardware','Furniture Hardware','Furniture Legs'],
      categoryPathZh:['工具与家居装修','五金配件','家具五金','家具腿'],
      domainType:'HARDLINES',
      isBuiltin:false,
      titlePolicy:{maxChars:200,hasHighlights:false},
      supportsVariations:true,
      defaultVariationTheme:'尺寸 + 颜色',
      variationThemes:[
        {key:'NONE',label:'无变体',axes:[],enabled:true},
        {key:'size+color',label:'尺寸 + 颜色',axes:[{key:'size',label:'尺寸'},{key:'color',label:'颜色'}],enabled:true},
        {key:'color',label:'颜色',axes:[{key:'color',label:'颜色'}],enabled:true}
      ],
      axisFields:[{key:'color',labelZh:'颜色',axisFieldKey:'color',required:true,helpText:'提供产品颜色'}],
      fixedDefaults:[],
      perProductRequiredFields:[
        {key:'careInstructions',labelZh:'保养说明',controlType:'predictive',required:true,helpText:'说明产品的日常清洁与保养方式'},
        {key:'unitCount',labelZh:'单位计数',controlType:'number_with_unit',defaultUnit:'Count',unitOptions:['Count'],required:true,helpText:'填入计数与单位'}
      ],
      optionalFields:[]
    });
    state.subCategories=state.blueprints;
    state.builderProducts=[createEmptyBuilderProduct('scanned_legs')];
    renderBuilderProducts();
  `);
  const formHtml=node('builderProductsList').innerHTML;
  assert.match(formHtml,/class="field-label-tip"/);
  assert.match(formHtml,/class="field-tip-popover"[^>]*>说明产品的日常清洁与保养方式/);
  assert.match(formHtml,/data-axis-key="size"/);
  assert.match(formHtml,/data-axis-key="color"/);
  assert.doesNotMatch(formHtml,/当前未作变体的必填规格/);

  run("state.builderProducts[0].variationTheme='颜色';createOrApplyBlueprintProduct(getBlueprintById('scanned_legs'),'apply-selected');");
  assert.equal(run("state.builderProducts[0].variationTheme"),'');
  assert.equal(run("getSelectedBlueprintTheme(state.builderProducts[0])?.label"),'尺寸 + 颜色');

  run("openBlueprintEditor(getBlueprintById('scanned_legs'))");
  const edHtml=node('blueprintEditorBody').innerHTML;
  assert.match(edHtml,/data-bp-key="defaultVariationTheme"/);
  assert.match(edHtml,/data-bp-key="categoryPathZh"/);
  assert.match(edHtml,/data-bp-field="helpText"/);
  run("applyBlueprintEditorInput({dataset:{bpKey:'categoryPathZh'},value:'工具 › 五金 › 家具腿'})");
  assert.deepEqual(JSON.parse(run("JSON.stringify(editingBlueprint.categoryPathZh)")),['工具','五金','家具腿']);
  run("applyBlueprintEditorInput({dataset:{bpTheme:'1'},checked:false})");
  assert.equal(run("editingBlueprint.defaultVariationTheme"),'NONE');

  // 待核对横幅时间使用中文格式，不显示 UTC T...Z 原串
  run("state.pendingScannedBlueprints=[{...getBlueprintById('scanned_legs'),scannedAt:'2026-12-13T11:06:18.295Z',sourceStoreName:'文--FS.YUNWEN'}];renderBlueprintCenter()");
  const bannerHtml=node('pendingBlueprintsBanner').innerHTML;
  assert.doesNotMatch(bannerHtml,/T11:06:18\.295Z/);
  assert.match(bannerHtml,/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
  assert.match(bannerHtml,/默认变体：尺寸 \+ 颜色/);
});