'use strict';

// 在 .gpt-staging 下运行 node --test test/category-blueprint.test.cjs
// 样表、词典和建表语句均内嵌。测试只操作 SQLite 内存库。

// 原 checks.cjs 的 12 组测试
{
  const t=require('node:test'), a=require('node:assert/strict'), b=require('../server/category-blueprint.cjs'), profile=profileFixture();
  const builtin=b.buildBuiltinBlueprints(profile);
  const {compileScannedSchemaToBlueprint:scan,resolveProductExecutionPlan:plan,buildBlueprintExcelTemplateSpec:excel}=b;
  const keys=fs=>fs.map(f=>f.key);
  const resolve=(bp,p)=>plan(bp,p,{categoryProfile:profile});
  const get=(plan,k)=>plan.fieldInstructions.find(f=>f.key===k);
  const f=(label,id,ext)=>({label,id,required:true,...ext});
  const fields=[f('商品名称','item_name-0-value'),f('颜色','color_name-0-value'),f('色彩地图','color_map-0-value'),f('服装尺码体系','apparel_size-0-size_system'),f('服装尺码数值','apparel_size-0-size_value'),f('型号名称'),f('保养说明'),f('原产国'),f('是否需要电池'),f('危险品法规')];
  const data={url:'https://sellercentral.amazon.com/i/create/product_details?productType=DRESS&itemType=undefined&recommendedBrowseNodeId=04345',fields};
  const input={fabric:'85%锦纶 15%氨纶',styleNo:'ABC',styleName:'日常',itemStyle:'A',specialSize:'Regular',unitCount:2,riseStyle:'高腰',variationMode:'COLOR_SIZE'};
  t('blueprints',()=>{
   a.equal(builtin.length,7);
   a.equal(b.buildBuiltinBlueprints().length,7);
   for(const bp of builtin.slice(0,5)){
   const bra=bp.productType==='BRA', ks=keys(bp.perProductRequiredFields);
   a.equal(bp.isBuiltin,true);
   a.deepEqual(bp.titlePolicy,{maxChars:75,hasHighlights:true});
   for (const k of ['braDesign','underwireType','strapType','backStyle']) a.equal(ks.includes(k),bra);
   a.equal(ks.includes('riseStyle'),!bra);
   a.equal(bp.browseNodeId,profile.subCategoryPresets.find(p=>p.id===bp.id).browseNodeId);
   }
   for(const bp of builtin.slice(5)) a.deepEqual(bp.titlePolicy,{maxChars:200,hasHighlights:false});
   a.equal(b.buildBuiltinBlueprints({subCategoryPresets:{everyday_bras:{label:'文胸'}}})[1].label,'文胸');
  });
  t('apparel',()=>{
   const x=resolve(builtin[0],input);
   a.deepEqual(x.missingRequiredFields,[]);
   a.equal(get(x,'innerMaterial').value,'85% Nylon, 15% Spandex');
   a.equal(get(x,'riseStyle').value,'High Rise');
   a.equal(get(x,'department').value,'Womens');
   a.equal(get(x,'styleName').value,'Everyday');
   a.equal(get(x,'unitCount').unitValue,'Count');
   a.equal(x.variationPlan.imageGroupAxisKey,'color');
   a.deepEqual(x.seesawFixedFields,[]);
   a.equal(get(x,'color'),undefined);
   const y=resolve(builtin[0],{...input,gender:'男',fabric:'锦纶85% 氨纶15%',customAttributes:{riseStyle:'中腰'}});
   a.equal(get(y,'department').value,'Mens');
   a.equal(get(y,'targetGender').value,'Male');
   a.equal(get(y,'riseStyle').value,'Mid Rise');
   a.equal(get(y,'fabric').value,'85% Nylon, 15% Spandex');
   const z=resolve(builtin[0],{...input,fabric:''});
   a.ok(keys(z.missingRequiredFields).includes('fabric'));
   a.equal(get(z,'innerMaterial'),undefined);
  });
  t('seesaw',()=>{
   const x=resolve(builtin[0],{...input,variationMode:'SIZE_ONLY',extraFacts:{fixedColor:'黑色'}});
   a.deepEqual(keys(x.seesawFixedFields),['color','colorMap']);
   a.equal(get(x,'colorMap').value,'Black');
   a.equal(get(x,'color').value,'Black');
   const y=resolve(builtin[0],{...input,variationMode:'COLOR_ONLY',fixedSize:'M'});
   a.deepEqual(keys(y.seesawFixedFields),['size']);
   a.equal(get(y,'size').value,'Medium');
   a.equal(get(y,'sizeSystem').value,'US');
   const z=resolve(builtin[1],{...input,hasVariations:false,fixedSize:'36E',fixedColor:{enColor:'Rose',colorMap:'Pink'}});
   a.equal(get(z,'cupSize').value,'DD');
   a.equal(get(z,'bandSize').value,'36');
   a.ok(!get(z,'size'));
   a.equal(get(z,'colorMap').value,'Pink');
   a.equal(resolve(builtin[1],{variationTheme:'COLOR_NAME/SIZE_NAME'}).variationPlan.axes.length,2);
   a.equal(resolve(builtin[1],{variationMode:'AUTO',colors:['a','b'],sizes:['S']}).variationPlan.themeLabel,'颜色');
  });
  t('hardlines',()=>{
   const x=plan(builtin[5],{styleNo:'HA',variationTheme:'颜色/尺寸',customAttributes:{material:'Wood',itemHeight:{value:6,unit:'Inches'},numberOfPieces:4,finishType:'Painted',mountingType:'Screw'}});
   a.deepEqual(x.missingRequiredFields,[]);
   a.equal(get(x,'itemHeight').unitValue,'Inches');
   a.equal(get(x,'itemHeight').value,'6');
   a.ok(!get(x,'innerMaterial'));
   a.equal(x.variationPlan.axes[0].drawerMode,'GENERIC_TEXT');
   a.equal(x.variationPlan.imageGroupAxisKey,'color');
   const y=plan(builtin[6],{styleNo:'WF',variationTheme:'包装内数量',customAttributes:JSON.stringify({unitCount:4,compatibleDevices:'A',material:'B',externalTestingCertification:'C',productBenefits:'D'})});
   a.deepEqual(y.missingRequiredFields,[]);
   a.equal(get(y,'partNumber').value,'WF');
   a.equal(get(y,'dangerousGoods').value,'Not Applicable');
   a.equal(get(y,'batteriesRequired').controlType,'radio');
   a.throws(()=>plan(builtin[6],{variationTheme:'颜色'}),RangeError);
  });
  t('old',()=>{
   const bp=scan(data);
   a.equal(bp.productType,'DRESS');
   a.equal(bp.itemType,'');
   a.equal(bp.browseNodeId,'04345');
   a.equal(bp.axisFields.length,4);
   a.deepEqual(keys(bp.perProductRequiredFields),['batteriesRequired']);
   a.equal(bp.fixedDefaults.length,4);
   const x=resolve(bp,{styleNo:'YY',fixedColor:'黑色',fixedSize:'L'});
   a.deepEqual(x.missingRequiredFields,[]);
   a.equal(get(x,'batteriesRequired').controlType,'radio');
   a.equal(get(x,'countryOfOrigin').tab,'safety_and_compliance');
   a.equal(get(x,'size').value,'Large');
  });
  t('base fields',()=>{
   const labels='商品名称|Item Name|商品亮点|Product Highlights|品牌名|Brand Name|产品描述|Product Description|要点|Bullet Point 2|父 SKU|Parent SKU|搜索关键字|Generic Keyword|产品网站发布日期|Site Launch Date|外部产品 ID|External Product ID'.split('|');
   const bp=scan({fields:labels.map(x=>f(x)).concat(f('other','generic_keyword-0-value'))});
   a.deepEqual(bp.perProductRequiredFields,[]);
   a.ok(bp.titlePolicy.hasHighlights);
  });
  const p2={...data,productType:'TEST',itemType:'new',browseNodeId:'999',hasHighlights:false,supportsVariations:true,
   variationThemes:['颜色 + 尺码','尺码','包装内数量/颜色','运动员','team','collection_item','球队','ATHLETE','样式','力量'],sampledAxisDrawers:{'样式':{fields:[{tag:'kat-dropdown',options:['A','B']}]},'尺码':{fields:[{label:'尺码系统'}]}},
   tabs:{product_identity:[f('品牌名'),f('特色','special-0-value',{tag:'kat-predictive-input'})],product_details:[f('颜色'),f('包装内数量'),f('重量','item_weight-0-value'),f('自定义属性','attr-0-value',{isDropdown:true,options:[{label:'A',value:'aaa'},'B']}),f('重量单位','item_weight-0-unit',{isDropdown:true,currentValue:'lb',options:[{label:'Pounds',value:'lb'},'Ounces']}),f('季节','season-0-value',{required:false,currentValue:'winter'}),f('单位计数'),f('单位计数类型','unit_count-0-type-0-value',{options:['Count','oz']})],
   safety_and_compliance:[f('是否需要电池','batteries_required-0-value',{tag:'kat-radio-group'})]}};
  t('new scan',()=>{
   const bp=scan(p2);
   a.equal(bp.titlePolicy.maxChars,200);
   a.equal(bp.browseNodeId,'999');
   a.equal(bp.itemType,'new');
   a.equal(bp.productType,'TEST');
   a.deepEqual(keys(bp.perProductRequiredFields),['special','itemWeight','attr','unitCount','batteriesRequired']);
   const v=bp.variationThemes;
   a.equal(v.filter(t=>!t.enabled).length,5);
   a.deepEqual(v[1].axes.map(a=>a.drawerMode),['COLOR_MAP_TEXT','APPAREL_SIZE_DRAWER']);
   a.equal(v.find(t=>t.label==='样式').axes[0].drawerMode,'GENERIC_DROPDOWN');
   a.equal(v.at(-1).axes[0].drawerMode,'GENERIC_TEXT');
   a.throws(()=>plan(bp,{variationTheme:'team'}),RangeError);
   const r=plan(bp,{variationTheme:'尺码',customAttributes:{special:'A',attr:'B',itemWeight:1.5,unitCount:5,batteriesRequired:false}});
   a.deepEqual(keys(r.missingRequiredFields),['color','itemPackageQuantity']);
   a.equal(get(r,'special').tab,'product_identity');
   a.equal(get(r,'itemWeight').unitValue,'Pounds');
   a.equal(get(r,'itemWeight').unitSelectorId,'item_weight-0-unit');
   a.equal(get(r,'unitCount').unitValue,'Count');
   a.equal(get(r,'season'),undefined);
   a.equal(get(r,'batteriesRequired').value,'No');
   const y=plan(bp,{variationTheme:'包装内数量/颜色',customAttributes:{itemWeight:'2 Ounces'}});
   a.equal(get(y,'itemWeight').unitValue,'Ounces');
   a.equal(y.seesawFixedFields.length,0);
   const e=excel(bp);
   a.ok(e.guideSheet.rows.some(r=>r.at(-1)==='A | B'));
   a.ok(e.guideSheet.rows.some(r=>r.at(-1)==='Pounds | Ounces'));
  });
  t('generic units and multi input',()=>{
   const bp=scan({fields:[f('Length','length-0-value'),f('Unit','u',{options:['cm','inch']}),f('Feature','feature-0-value',{tag:'multi-text'}),f('hidden','hidden',{required:'true'})]});
   a.equal(bp.perProductRequiredFields.length,2);
   a.equal(bp.optionalFields.length,1);
   const p=plan(bp,{length:'0',feature:['foo','bar']});
   a.equal(p.missingRequiredFields[0].key,'lengthUnit');
   a.deepEqual(get(p,'feature').value,['foo','bar']);
   const y=plan(bp,{length:0,lengthUnit:'cm'});
   a.equal(get(y,'length').value,'0');
  });
  t('excel',()=>{for(const bp of builtin){const spec=excel(bp);
   a.deepEqual(spec.columnKeys.slice(-bp.perProductRequiredFields.length),keys(bp.perProductRequiredFields));
   a.equal(spec.headers.length,spec.headerStyles.length);
   a.equal(spec.headers.length,spec.columnKeys.length);
   a.ok(spec.sheetName.length<=31);
   a.equal(spec.columnKeys.includes('enHighlights'),bp.titlePolicy.hasHighlights);}});
  t('no mutation, invalid inputs, dynamic variables',()=>{
   const orig=JSON.stringify(p2);const bp=scan(p2);
   a.equal(orig,JSON.stringify(p2));const snap=JSON.stringify(bp);plan(bp,{});
   a.equal(snap,JSON.stringify(bp));
   a.throws(()=>scan({}),TypeError);
   bp.fixedDefaults.push({tab:'product_details',key:'manufacturer',labelZh:'制造商',controlType:'text',value:'@brandName',required:true});
   a.equal(get(plan(bp,{}, {brandName:'ZZ'}),'manufacturer').value,'ZZ');
   a.equal(get(plan(bp,{}, {store:{brand_mode:'GENERIC_EXEMPT',brand_name:'Ignored'}}),'manufacturer').value,'Generic');
   a.equal(get(plan(bp,{}, {}),'manufacturer').value,'Generic');
   const scannedMfr=scan({fields:[{id:'manufacturer-0-value',label:'制造商',tag:'kat-input',required:true}]});
   a.equal(scannedMfr.fixedDefaults.find(x=>x.key==='manufacturer')?.value,'@brandName');
   a.equal(scannedMfr.perProductRequiredFields.some(x=>x.key==='manufacturer'),false);
   a.throws(()=>plan(bp,{customAttributes:[]}),TypeError);
  });
  t('unit matching, precedence, duplicate entries and AUTO',()=>{
  const bp=scan({fields:[f('商品宽度','width-0-value'),f('颜色'),f('单位','width-0-unit',{options:['cm','inch']}),f('选项','first',{tag:'kat-radio',name:'choice'}),f('选项','second',{tag:'kat-radio',name:'choice'}),f('表面工艺','finish_type-0-value',{isDropdown:true,options:['Satin']}),f('表面工艺','finish_type-0-value',{isDropdown:true,options:['Raw']})]});
  a.equal(bp.perProductRequiredFields.length,3);
   a.deepEqual(bp.perProductRequiredFields[2].options,['Satin','Raw']);
  a.equal(bp.perProductRequiredFields[0].unitSelectorId,'width-0-unit');
   a.equal(plan(bp,{width:'4 zz'}).missingRequiredFields[0].key,'widthUnit');
  a.equal(resolve(builtin[1],{variationMode:'AUTO',colors:['红色']}).variationPlan.themeLabel,'颜色');
  a.equal(resolve(builtin[1],{variationMode:'AUTO',sizes:['XL']}).variationPlan.themeLabel,'尺码');
  a.equal(resolve(builtin[1],{fabric:'锦纶 氨纶'}).fieldInstructions.find(f=>f.key==='fabric').value,'Nylon, Spandex');
  });
  t('legacy unit count and axis outside themes',()=>{
  const bp=scan({fields:[f('计数','unit_count-0-value'),f('计数类型','unit_count-0-type-0-value',{currentValue:'Count',options:['Count','oz']}),f('Color Map','color-0-map'),f('Color','color-0-value')]});
  a.equal(bp.perProductRequiredFields.length,1);
   a.equal(bp.perProductRequiredFields[0].defaultUnit,'Count');
  a.equal(bp.axisFields.length,2);
   a.equal(bp.supportsVariations,false);
  const y=plan(bp,{unitCount:{amount:2,unit:'Count'},color:'Gray',colorMap:'Gray'});
   a.deepEqual(y.missingRequiredFields,[]);
  });
}

// 原 compat.test.cjs 的 10 组兼容性测试
{
  const {test}=require('node:test');
  const assert=require('node:assert/strict');
  const {DatabaseSync}=require('node:sqlite');
  const {
    buildBuiltinBlueprints: builtins,resolveCategoryBlueprint:pick,
    resolveProductExecutionPlan:plan,compileScannedSchemaToBlueprint:scan,buildBlueprintExcelTemplateSpec:spec
  }=require('../server/category-blueprint.cjs');
  const categoryProfile=profileFixture(), orig=sampleFixture();
  const ctx={categoryProfile},bp=builtins(categoryProfile);
  const get=(p,k)=>p.fieldInstructions.find(v=>v.key===k);
  const f=(label,id,tag='kat-input',options=[])=>({label,id,tag,options,required:true});
  const furniture={id:'custom_furniture_legs',browseNodeId:'765',categoryPath:['Hardware','Furniture Legs'],categoryPathZh:['五金','家具腿'],productType:'UNDERPANTS',label:'家具腿 (Furniture Legs)',defaultVariationTheme:'COLOR_NAME/SIZE_NAME',isCustom:true};
  const settings={customSubCategories:[furniture]};
  const payload={url:'https://sellercentral.amazon.com/interactive/listing/workflow/create/product_details?productType=FURNITURE_LEG&itemType=furniture-legs&recommendedBrowseNodeId=765',ok:true,hasHighlights:false,variationThemes:['尺寸','颜色','尺寸 + 颜色','商品数量','TEAM'],tabs:{product_identity:[f('Item Name','item_name-0-value')],product_details:[f('颜色','color_name-0-value'),f('商品高度','item_height-0-value'),f('商品高度单位','item_height-0-unit','kat-dropdown',['Inches']),f('材质','material-0-value','kat-predictive-input')],safety_and_compliance:[f('原产国','country_of_origin-0-value','kat-dropdown',['China'])]}};

  test('36列旧表和新版动态表',()=>{
   for (const b of bp.slice(0,5)){
    const o=spec(b,{legacy36:true});
   assert.deepEqual(o.headers,orig.headers);
   assert.deepEqual(o.headerStyles,orig.styles);
    assert.equal(o.columnKeys.length,36);
   }
   for (const b of bp) {
    const s=spec(b);
    assert.equal(s.columnKeys.length,new Set(s.columnKeys).size);
    assert.ok(s.columnKeys.includes('variationMode')!==s.columnKeys.includes('variationTheme'));
   }
   assert.throws(()=>spec(bp[5],{legacy36:true}),RangeError);
  });
  test('定向匹配采集助手，优先扫描值并保留原ID',()=>{
   const registered=scan(payload,{categoryProfile,settings});
   assert.equal(registered.id,furniture.id); assert.equal(registered.productType,'FURNITURE_LEG');
   assert.deepEqual(registered.categoryPath,furniture.categoryPath);
   assert.deepEqual(registered.categoryPathZh,furniture.categoryPathZh);
   assert.equal(registered.scanInfo.complete,true);
   assert.equal(registered.supportsVariations,true);
   assert.equal(pick({subCategoryId:registered.id},{categoryProfile,settings}),null);
   assert.deepEqual(pick({sub_category_id:registered.id},{categoryProfile,settings:{...settings,categoryBlueprints:JSON.stringify([registered])}}), registered);
   assert.equal(scan({...payload,url:'',categoryPath:'Hardware › Furniture Legs',productType:'FURNITURE_LEG'},{settings}).id,furniture.id);
   assert.equal(scan({fields:[f('尺码','size')],browseNodeId:'2376204011'}).id,'everyday_bras');
   assert.equal(scan({fields:[f('尺码','size')],browseNodeId:'2376204011'},{categoryProfile}).guardProfile,'LINGERIE_AD_SAFE');
  });
  test('避免错误关联和错误扫描覆盖',()=>{
   assert.throws(()=>scan(payload,{settings,subCategoryId:'womens_panties'}),RangeError);
   assert.throws(()=>scan(payload,{settings,browseNodeId:766}),RangeError);
   assert.throws(()=>scan(payload,{settings:{customSubCategories:[furniture,{...furniture,id:'x'}]}}),RangeError);
   assert.equal(scan({...payload,partial:true}).scanInfo.complete,false);
   assert.equal(scan({...payload,tabs:{...payload.tabs,safety_and_compliance:[]}}).scanInfo.complete,false);
   assert.throws(()=>scan({ok:false,fields:[]}));
   assert.throws(()=>scan({blockedByAuthOrCaptcha:true,fields:[]}));
   assert.throws(()=>plan(bp[1],{sub_category_id:'active_leggings'}),RangeError);
   assert.throws(()=>plan(bp[1],{subCategoryId:'everyday_bras',attributes_json:'{"blueprintId":"womens_panties"}'}),RangeError);
   assert.throws(()=>plan(bp[1],{subCategoryId:'everyday_bras',extra_facts_json:'{"x"'}),TypeError);
   assert.throws(()=>plan(bp[1],{variants_json:'{}'}),TypeError);
   assert.throws(()=>plan(bp[1],{extra_facts_json:'{"customAttributes":{"__proto__":{"polluted":true}}}'}),TypeError);
   assert.equal(({}).polluted,undefined);
  });
  test('旧单页导出及 BOM 字符串',()=>{
   const old={ok:true,exportedAt:'2026-12-12T13:48:30Z',pathname:'/interactive/listing/workflow/create/safety_and_compliance',activeSection:'安全与合规',totalFields:1,dropdownCount:1,filterMode:'推荐',fields:[{...f('危险品法规','hazmat','kat-dropdown',['Not Applicable']),isDropdown:true,isPredictive:false,currentValue:'Danger',name:'',optionsCount:1}]};
   const b=scan('\uFEFF'+JSON.stringify(old));
   assert.deepEqual(b.scanInfo.tabs,['safety_and_compliance']);
   assert.equal(b.scanInfo.complete,false);
   assert.equal(b.fixedDefaults[0].value,'Not Applicable');
   assert.equal(b.fixedDefaults[0].selectorId,'hazmat');
  });
  test('旧在线填款和子体形式兼容',()=>{
   const p=plan(bp[1],{variationMode:'仅颜色',fixedSize:'34D/DD',variants:[{color:'红色',size:''},{color:'绿色',size:''}]},ctx);
   assert.equal(p.variationTheme,'COLOR_NAME');
   assert.equal(p.attributes.fixedSizeInfo.cupSize,'D');
   assert.equal(p.sizeMode,'BRA_BAND_CUP');
   const q=plan(bp[1],{extra_facts_json:JSON.stringify({variationMode:'SIZE_ONLY',fixedColor:'',explicitVariants:[{color:'红色',size:'32B'},{color:'红色',size:'34B'}]})},ctx);
   assert.equal(q.variationTheme,'SIZE_NAME');
   assert.equal(q.attributes.fixedColor.colorMap,'Red');
   assert.ok(!get(q,'size'));
   const r=plan(bp[4],{colors_json:'["黑色"]',sizes_json:'["XXL"]',variationMode:'NONE'},ctx);
   assert.equal(r.variationTheme,'');
   assert.equal(r.attributes.fixedSizeInfo.bodyType,'Plus');
   assert.equal(r.attributes.hasVariations,false);
   const v=plan(bp[2],{size_mode:'BRA_BAND_CUP',variation_theme:'COLOR_NAME',attributes_json:JSON.stringify({fixedSizeInfo:{mode:'BRA_BAND_CUP',cupSize:'DDD',bandSize:'40',displaySize:'40DDD',sizeSystem:'US',bodyType:'Plus'}})},ctx);
   assert.equal(get(v,'bandSize').value,'40');
   assert.equal(v.attributes.fixedSizeInfo.cupSize,'DDD');
  });
  test('新旧自定义属性合并优先级',()=>{
   const c=scan(payload,{settings});const row={sub_category_id:c.id,extra_facts_json:JSON.stringify({customAttributes:{itemHeight:6,legacyHint:1,material:'Pine'},ship:'K',variationTheme:'颜色'}),extraFacts:{customAttributes:{itemHeight:8}},customAttributes:{material:'Oak'}};
   const p=plan(c,row,ctx);
   assert.equal(p.variationTheme,'颜色');
   assert.equal(get(p,'material').value,'Oak');
   assert.equal(get(p,'itemHeight').value,'8');
   assert.equal(p.missingRequiredFields.length,0);
   assert.equal(JSON.parse(p.sourceStylePatch.extra_facts_json).customAttributes.legacyHint,1);
   assert.equal(p.extraFacts.ship,'K');
   const q=plan(c,{...row,attributes_json:JSON.stringify({brandName:'S',customAttributes:{storeOnly:1}})},ctx);
   assert.equal(q.extraFacts.customAttributes.storeOnly,undefined);
   assert.equal(q.attributes.customAttributes.storeOnly,1);
   assert.equal(q.sourceStylePatch,null);
   assert.equal(q.attributes.brandName,'S');
  });
  test('SQLite 原版 DDL + 旧样表测试数据 + 老任务 JSON 往返',()=>{
   const db=new DatabaseSync(':memory:');
   db.exec(databaseFixture());
   db.prepare('INSERT INTO settings VALUES(?,?)').run('customSubCategories',JSON.stringify([furniture]));
   const original=db.prepare('SELECT * FROM settings').get();
   for(const st of orig.products){
     const record=db.prepare("INSERT INTO source_styles(style_no,cn_name,sub_category_id,extra_facts_json,colors_json,sizes_json,fabric_normalized,underwire_type,closure_type,strap_type,rise_style,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,datetime('now'),datetime('now'))").run(st.styleNo,st.cnName,st.subCategoryId,JSON.stringify({...st.extraFacts,customAttributes:{opaque:0},unknown:{v:false}}),JSON.stringify(st.colors),JSON.stringify(st.sizes),st.fabricNormalized,st.underwireType,st.closureType,st.strapType,st.riseStyle);
     const style=db.prepare('SELECT * FROM source_styles WHERE id=?').get(record.lastInsertRowid);
     const b=pick(style,ctx);const r=plan(b,style,ctx);
   assert.deepEqual(r.missingRequiredFields,[]);
   assert.equal(r.variationTheme,'COLOR_NAME/SIZE_NAME');
   assert.equal(r.attributes.unitCount,1);
   assert.equal(r.attributes.batteriesRequired,false);
     assert.equal(r.sizeMode,b.productType==='BRA'?'BRA_BAND_CUP':'ALPHA');
     assert.equal(r.storeTaskPatch,null);
   assert.deepEqual(r.extraFacts.unknown,{v:false});
   assert.equal(r.extraFacts.customAttributes.opaque,0);
     db.prepare('UPDATE source_styles SET extra_facts_json=? WHERE id=?').run(r.sourceStylePatch.extra_facts_json,style.id);
     const after=db.prepare('SELECT * FROM source_styles WHERE id=?').get(style.id);
     assert.deepEqual(JSON.parse(after.extra_facts_json),JSON.parse(style.extra_facts_json));
     const originalAttrs={...r.attributes,referenceAsin:'ABC',merchantShippingGroup:'X',unknown:{enabled:false},handlingTime:7,batteriesRequired:false};
     delete originalAttrs.fieldInstructions;delete originalAttrs.variationPlan;delete originalAttrs.blueprintId;
     const variants=JSON.stringify([{childSku:'OLD-1',cnColor:'黑色',enColor:'Black',colorMap:'Black',rawSize:'S',priceUsd:8.95,stockQty:0,barcode:'000000000001'}]);
     const id=db.prepare("INSERT INTO store_tasks(style_id,style_no,store_id,parent_sku,sub_category_id,variation_theme,size_mode,attributes_json,variants_json,created_at,updated_at) VALUES(?,?,7,'P',?,?,?,?,?,datetime('now'),datetime('now'))").run(style.id,style.style_no,b.id,r.variationTheme,r.sizeMode,JSON.stringify(originalAttrs),variants).lastInsertRowid;
     const old=db.prepare('SELECT * FROM store_tasks WHERE id=?').get(id);
     const current=plan(b,old,ctx);
   assert.deepEqual(current.missingRequiredFields,[]);
   assert.equal(current.sourceStylePatch,null);
     assert.ok(!Object.hasOwn(current.storeTaskPatch,'variants_json'));
     const patch=current.storeTaskPatch;
     db.prepare('UPDATE store_tasks SET sub_category_id=?, variation_theme=?, size_mode=?, attributes_json=? WHERE id=?').run(patch.sub_category_id,patch.variation_theme,patch.size_mode,patch.attributes_json,id);
     const saved=db.prepare('SELECT * FROM store_tasks WHERE id=?').get(id);
     assert.equal(saved.variants_json,variants);
   assert.equal(saved.variation_theme,old.variation_theme);
   assert.equal(saved.size_mode,old.size_mode);
   assert.equal(saved.status,'DRAFT');
   assert.equal(saved.parent_sku,'P');
     const attr=JSON.parse(saved.attributes_json);
     for(const [k,v] of Object.entries(originalAttrs)) assert.deepEqual(attr[k],v,k);
     assert.deepEqual(attr.fieldInstructions,current.fieldInstructions);
   assert.equal(attr.batteriesRequired,false);
     const manifest={subCategoryId:saved.sub_category_id,styleNo:saved.style_no,variationTheme:saved.variation_theme,sizeMode:saved.size_mode,attributes:attr,variants:JSON.parse(saved.variants_json)};
     const back=plan(b,manifest,ctx);
   assert.deepEqual(back.fieldInstructions,current.fieldInstructions);
   assert.equal(back.attributes.brandName,originalAttrs.brandName);
   }
   assert.deepEqual(original,db.prepare('SELECT * FROM settings').get());db.close();
  });
  test('单页与完整蓝图分开，已下发老任务优先沿用老协议',()=>{
   const partial=scan({fields:[f('标签','tag')],browseNodeId:furniture.browseNodeId},{settings});
   const cfg={settings:{...settings,categoryBlueprints:[partial]},categoryProfile};
   assert.equal(pick(furniture.id,cfg),null);
   assert.equal(pick(furniture.id,{...cfg,blueprints:[{...partial,approved:true}]}).id,furniture.id);
   const override={...bp[1],label:'新模板',isBuiltin:false};
   const old=pick({sub_category_id:'everyday_bras',attributes_json:'{"variationMode":"AUTO"}'},{...ctx,blueprints:[override]});
   assert.ok(old.isBuiltin);
   const p=plan(old,{style_no:'T',variation_theme:'COLOR_NAME',attributes_json:JSON.stringify({variationMode:'AUTO',fixedSizeInfo:{sizeValue:'Small',mode:'ALPHA',displaySize:'S'},hasVariations:true})},ctx);
   assert.equal(p.attributes.variationMode,'AUTO');
   assert.equal(p.variationTheme,'COLOR_NAME');
  });
  test('在线填款保留尺寸和显式子体，新类目顶层字段可存入扩展 JSON',()=>{
   const variants=[{color:'黑',size:'M',priceUsd:8.95,barcode:'012345678905',gtinExempt:false}];
   const r=plan(bp[1],{variationMode:'COLOR_SIZE',variants,pkgLengthCm:8,pkgWeightKg:0.5,reference_asin:'OLD'},ctx);
   assert.deepEqual(r.extraFacts.explicitVariants,variants);
   assert.equal(r.extraFacts.packageDimensions.lengthCm,8);
   assert.equal(r.attributes.packageDimensions.weightKg,0.5);
   assert.equal(r.attributes.referenceAsin,'OLD');
   const newer=plan(bp[5],{extra_facts_json:'{"x":0}',itemHeight:4,itemHeightUnit:'Inches',material:'Oak',customAttributes:{numberOfPieces:4}},ctx);
   const a=JSON.parse(newer.sourceStylePatch.extra_facts_json);
   assert.deepEqual(a.customAttributes,{itemHeight:4,itemHeightUnit:'Inches',material:'Oak',numberOfPieces:4});
   assert.equal(a.x,0);
  });
  test('旧自定义店铺任务不自动切换已保存的新模板',()=>{
   const scanned=scan(payload,{settings});
   const pool={categoryProfile,settings,blueprints:[{...scanned,scanInfo:{complete:false}},scanned]};
   assert.equal(pick({sub_category_id:furniture.id,attributes_json:'{"hasVariations":true}'},pool),null);
   assert.equal(pick({sub_category_id:furniture.id,attributes_json:JSON.stringify({blueprintId:furniture.id})},pool).id,furniture.id);
   assert.equal(pick({subCategoryId:furniture.id},pool).scanInfo.complete,true);
  });
  test('真实后台截图星号反馈清洗、复合尺码子项识别与中文排除词防护',()=>{
   const apparelScan=scan({
    url:'https://sellercentral.amazon.com/interactive/listing/workflow/create/product_details?productType=SHIRT&recommendedBrowseNodeId=1045624',
    variationThemes:['包装内数量','服装尺码 + 袖长说明 + 颜色','服装尺码 + 颜色'],
    tabs:{
     product_identity:[f('* 商品名称 反馈','item_name-0-value')],
     product_details:[
      f('* 型号名称 反馈','model_name-0-value'),
      f('* 服装尺码体系 反馈','apparel_size-0-size_system','kat-dropdown',['US']),
      f('* 服装尺码类别 反馈','apparel_size-0-size_class','kat-dropdown',['Alpha','Numeric']),
      f('* 服装尺码数值 反馈','apparel_size-0-size','kat-dropdown',['Small','Medium']),
      f('* 服装尺码体型 反馈','apparel_size-0-body_type','kat-dropdown',['Regular','Plus']),
      f('* 服装尺码身高类型 反馈','apparel_size-0-height_type','kat-dropdown',['Regular']),
      f('* 袖长说明 反馈','sleeve_type-0-value','kat-dropdown',['Short Sleeve','Long Sleeve']),
      f('* 领型 反馈','collar_style-0-value','kat-dropdown',['Crew Neck','V-Neck'])
     ],
     safety_and_compliance:[f('* 原产国 反馈','country_of_origin-0-value','kat-dropdown',['China'])]
    }
   },{categoryProfile});
   // 5 个服装尺码复合子项 + 袖长说明均应归入 axisFields，仅领型进入每款必填
   assert.deepEqual(apparelScan.perProductRequiredFields.map(x=>x.key),['collarStyle']);
   assert.equal(apparelScan.perProductRequiredFields[0].labelZh,'领型');
   assert.ok(apparelScan.axisFields.some(x=>x.key==='bodyType'&&x.axisFieldKey==='size'));
   assert.ok(apparelScan.axisFields.some(x=>x.key==='heightType'&&x.axisFieldKey==='size'));
   assert.ok(apparelScan.axisFields.some(x=>x.key==='sleeveType'&&x.axisFieldKey==='sleeveType'));
   const sizeField=apparelScan.axisFields.find(x=>x.key==='size');
   assert.ok(sizeField.excludeLabels.includes('尺码体系'));
   assert.ok(sizeField.excludeLabels.includes('尺码类别'));
   // customBlueprints 别名兼容
   const picked=pick(apparelScan.id,{categoryProfile,settings:{customBlueprints:[apparelScan]}});
   assert.equal(picked.id,apparelScan.id);
  });
}

// profile.json
function profileFixture() {
  return {
    "profileId": "us-lingerie-v1",
    "marketplace": "US",
    "marketplaceDomain": "sellercentral.amazon.com",
    "departmentId": "7141124011",
    "departmentName": "Clothing, Shoes & Jewelry",
    "subCategoryPresets": [
      {
        "id": "active_leggings",
        "label": "女士运动打底裤 (Leggings)｜运动服饰 › 打底裤",
        "browseNodeId": "1046592",
        "categoryPath": [
          "Clothing, Shoes & Jewelry",
          "Women",
          "Clothing",
          "Active",
          "Leggings"
        ],
        "categoryPathZh": [
          "服饰鞋包",
          "女士",
          "服装",
          "运动服饰",
          "打底裤"
        ],
        "productType": "PANTS",
        "itemType": "leggings",
        "isExotic": false,
        "defaultVariationTheme": "COLOR_NAME/SIZE_NAME",
        "defaultSizeMode": "ALPHA"
      },
      {
        "id": "everyday_bras",
        "label": "女士日常文胸 (Everyday Bras)｜内衣 › 文胸 › 日常文胸",
        "browseNodeId": "2376204011",
        "categoryPath": [
          "Clothing, Shoes & Jewelry",
          "Women",
          "Clothing",
          "Lingerie, Sleep & Lounge",
          "Lingerie",
          "Bras",
          "Everyday Bras"
        ],
        "categoryPathZh": [
          "服饰鞋包",
          "女士",
          "服装",
          "内衣睡衣家居服",
          "内衣",
          "文胸",
          "日常文胸"
        ],
        "productType": "BRA",
        "itemType": "bras",
        "isExotic": false,
        "defaultVariationTheme": "COLOR_NAME/SIZE_NAME",
        "defaultSizeMode": "AUTO"
      },
      {
        "id": "sports_bras",
        "label": "女士运动文胸 (Sports Bras)｜内衣 › 文胸 › 运动文胸",
        "browseNodeId": "1044990",
        "categoryPath": [
          "Clothing, Shoes & Jewelry",
          "Women",
          "Clothing",
          "Lingerie, Sleep & Lounge",
          "Lingerie",
          "Bras",
          "Sports Bras"
        ],
        "categoryPathZh": [
          "服饰鞋包",
          "女士",
          "服装",
          "内衣睡衣家居服",
          "内衣",
          "文胸",
          "运动文胸"
        ],
        "productType": "BRA",
        "itemType": "sports-bras",
        "isExotic": false,
        "defaultVariationTheme": "COLOR_NAME/SIZE_NAME",
        "defaultSizeMode": "AUTO"
      },
      {
        "id": "shapewear_thigh_slimmers",
        "label": "女士塑身束腿裤 (Thigh Slimmers)｜内衣 › 塑身衣 › 束腿塑身裤",
        "browseNodeId": "1294872011",
        "categoryPath": [
          "Clothing, Shoes & Jewelry",
          "Women",
          "Clothing",
          "Lingerie, Sleep & Lounge",
          "Lingerie",
          "Shapewear",
          "Thigh Slimmers"
        ],
        "categoryPathZh": [
          "服饰鞋包",
          "女士",
          "服装",
          "内衣睡衣家居服",
          "内衣",
          "塑身衣",
          "束腿塑身裤"
        ],
        "productType": "UNDERGARMENT_SLIP",
        "itemType": "shapewear-thigh-slimmers",
        "isExotic": false,
        "defaultVariationTheme": "COLOR_NAME/SIZE_NAME",
        "defaultSizeMode": "ALPHA"
      },
      {
        "id": "womens_panties",
        "label": "女士丁字裤 (G-Strings & Thongs)｜内衣 › 女士内裤 › 丁字裤",
        "browseNodeId": "20510777011",
        "categoryPath": [
          "Clothing, Shoes & Jewelry",
          "Women",
          "Clothing",
          "Lingerie, Sleep & Lounge",
          "Lingerie",
          "Panties",
          "G-Strings & Thongs"
        ],
        "categoryPathZh": [
          "服饰鞋包",
          "女士",
          "服装",
          "内衣睡衣家居服",
          "内衣",
          "女士内裤",
          "丁字裤"
        ],
        "productType": "UNDERPANTS",
        "itemType": "panties",
        "isExotic": false,
        "defaultVariationTheme": "COLOR_NAME/SIZE_NAME",
        "defaultSizeMode": "ALPHA"
      }
    ],
    "sizeSystemRules": {
      "apparelSizeSystem": "US",
      "braSizeClass": "Cup Band",
      "defaultAgeRange": "Adult",
      "defaultGender": "Female",
      "defaultBodyType": "Regular",
      "defaultHeightType": "Regular",
      "alphaAliases": {
        "均码": "One Size",
        "FREE": "One Size",
        "ONE SIZE": "One Size",
        "OS": "One Size",
        "XXS": "XX-Small",
        "2XS": "XX-Small",
        "XS": "X-Small",
        "S": "Small",
        "M": "Medium",
        "L": "Large",
        "XL": "X-Large",
        "XXL": "XX-Large",
        "2XL": "XX-Large",
        "XXXL": "3X-Large",
        "3XL": "3X-Large",
        "4XL": "4X-Large",
        "5XL": "5X-Large"
      },
      "braBandSizes": [
        "28",
        "30",
        "32",
        "34",
        "36",
        "38",
        "40",
        "42",
        "44",
        "46",
        "48"
      ],
      "braCupAliases": {
        "AA": "AA",
        "A": "A",
        "B": "B",
        "C": "C",
        "D": "D",
        "DD": "DD",
        "E": "DD",
        "DDD": "DDD",
        "F": "DDD",
        "G": "G",
        "H": "H"
      }
    },
    "colorMapDictionary": {
      "黑": {
        "colorMap": "Black",
        "variants": [
          "Black",
          "Jet Black",
          "Classic Black",
          "Onyx Black",
          "Midnight Black"
        ]
      },
      "黑色": {
        "colorMap": "Black",
        "variants": [
          "Black",
          "Classic Black",
          "Onyx Black",
          "Charcoal Black",
          "Obsidian Black"
        ]
      },
      "白": {
        "colorMap": "White",
        "variants": [
          "White",
          "Pure White",
          "Ivory White",
          "Pearl White",
          "Snow White"
        ]
      },
      "白色": {
        "colorMap": "White",
        "variants": [
          "White",
          "Pure White",
          "Pearl White",
          "Soft White",
          "Cream White"
        ]
      },
      "肤": {
        "colorMap": "Beige",
        "variants": [
          "Nude",
          "Beige",
          "Almond Beige",
          "Sand Beige",
          "Champagne Nude"
        ]
      },
      "肤色": {
        "colorMap": "Beige",
        "variants": [
          "Beige",
          "Soft Nude",
          "Warm Beige",
          "Sand",
          "Light Tan"
        ]
      },
      "杏色": {
        "colorMap": "Beige",
        "variants": [
          "Apricot",
          "Cream Beige",
          "Oatmeal",
          "Warm Ivory",
          "Champagne"
        ]
      },
      "卡其": {
        "colorMap": "Beige",
        "variants": [
          "Khaki",
          "Taupe",
          "Camel Beige",
          "Latte",
          "Mocha Beige"
        ]
      },
      "红": {
        "colorMap": "Red",
        "variants": [
          "Red",
          "Crimson Red",
          "Ruby Red",
          "Scarlet Red",
          "Cherry Red"
        ]
      },
      "红色": {
        "colorMap": "Red",
        "variants": [
          "Red",
          "Ruby Red",
          "Crimson",
          "Cherry Red",
          "Garnet Red"
        ]
      },
      "酒红": {
        "colorMap": "Red",
        "variants": [
          "Wine Red",
          "Burgundy",
          "Claret",
          "Bordeaux",
          "Merlot"
        ]
      },
      "酒红色": {
        "colorMap": "Red",
        "variants": [
          "Burgundy",
          "Wine Red",
          "Deep Claret",
          "Maroon",
          "Cabernet"
        ]
      },
      "粉": {
        "colorMap": "Pink",
        "variants": [
          "Pink",
          "Blush Pink",
          "Rose Pink",
          "Dusty Pink",
          "Petal Pink"
        ]
      },
      "粉色": {
        "colorMap": "Pink",
        "variants": [
          "Blush Pink",
          "Soft Pink",
          "Rose Quartz",
          "Pastel Pink",
          "Dusty Rose"
        ]
      },
      "蓝": {
        "colorMap": "Blue",
        "variants": [
          "Blue",
          "Sapphire Blue",
          "Sky Blue",
          "Slate Blue",
          "Cobalt Blue"
        ]
      },
      "蓝色": {
        "colorMap": "Blue",
        "variants": [
          "Blue",
          "Dusty Blue",
          "Ocean Blue",
          "Cornflower Blue",
          "Misty Blue"
        ]
      },
      "藏青": {
        "colorMap": "Blue",
        "variants": [
          "Navy Blue",
          "Dark Navy",
          "Midnight Navy",
          "Deep Navy",
          "Marine Blue"
        ]
      },
      "宝蓝": {
        "colorMap": "Blue",
        "variants": [
          "Royal Blue",
          "Cobalt Blue",
          "Sapphire",
          "Bright Navy",
          "Electric Blue"
        ]
      },
      "绿": {
        "colorMap": "Green",
        "variants": [
          "Green",
          "Emerald Green",
          "Sage Green",
          "Olive Green",
          "Forest Green"
        ]
      },
      "绿色": {
        "colorMap": "Green",
        "variants": [
          "Emerald Green",
          "Sage Green",
          "Mint Green",
          "Forest Green",
          "Jade Green"
        ]
      },
      "紫": {
        "colorMap": "Purple",
        "variants": [
          "Purple",
          "Lavender",
          "Plum Purple",
          "Lilac",
          "Amethyst"
        ]
      },
      "紫色": {
        "colorMap": "Purple",
        "variants": [
          "Lavender",
          "Plum",
          "Lilac Purple",
          "Mauve",
          "Orchid Purple"
        ]
      },
      "灰": {
        "colorMap": "Grey",
        "variants": [
          "Grey",
          "Heather Grey",
          "Charcoal Grey",
          "Silver Grey",
          "Ash Grey"
        ]
      },
      "灰色": {
        "colorMap": "Grey",
        "variants": [
          "Heather Grey",
          "Slate Grey",
          "Dove Grey",
          "Ash Grey",
          "Charcoal"
        ]
      },
      "棕": {
        "colorMap": "Brown",
        "variants": [
          "Brown",
          "Espresso Brown",
          "Cocoa Brown",
          "Mocha",
          "Chestnut"
        ]
      },
      "咖色": {
        "colorMap": "Brown",
        "variants": [
          "Coffee Brown",
          "Mocha",
          "Espresso",
          "Cappuccino",
          "Warm Cocoa"
        ]
      },
      "黄": {
        "colorMap": "Yellow",
        "variants": [
          "Yellow",
          "Butter Yellow",
          "Lemon Yellow",
          "Honey Gold",
          "Mustard"
        ]
      },
      "金色": {
        "colorMap": "Gold",
        "variants": [
          "Gold",
          "Champagne Gold",
          "Rose Gold",
          "Soft Gold",
          "Metallic Gold"
        ]
      },
      "银色": {
        "colorMap": "Silver",
        "variants": [
          "Silver",
          "Soft Silver",
          "Metallic Silver",
          "Pewter",
          "Platinum"
        ]
      },
      "橙色": {
        "colorMap": "Orange",
        "variants": [
          "Orange",
          "Coral Orange",
          "Rust Orange",
          "Peach",
          "Terracotta"
        ]
      },
      "米白": {
        "colorMap": "Off White",
        "variants": [
          "Off White",
          "Ivory",
          "Cream",
          "Eggshell",
          "Pearl Cream"
        ]
      },
      "透明": {
        "colorMap": "Clear",
        "variants": [
          "Clear",
          "Translucent",
          "Invisible Clear"
        ]
      },
      "青绿": {
        "colorMap": "Turquoise",
        "variants": [
          "Turquoise",
          "Teal",
          "Aqua",
          "Seafoam"
        ]
      },
      "古铜": {
        "colorMap": "Bronze",
        "variants": [
          "Bronze",
          "Copper Bronze",
          "Warm Bronze",
          "Antique Bronze"
        ]
      },
      "金属色": {
        "colorMap": "Metallic",
        "variants": [
          "Metallic",
          "Shimmer Silver",
          "Bronze Metallic"
        ]
      },
      "豹纹": {
        "colorMap": "Multicolor",
        "variants": [
          "Leopard Print",
          "Cheetah Print",
          "Classic Leopard",
          "Wild Leopard",
          "Tan Leopard"
        ]
      },
      "花色": {
        "colorMap": "Multicolor",
        "variants": [
          "Floral Print",
          "Multicolor",
          "Botanical Print",
          "Patterned",
          "Assorted Print"
        ]
      }
    },
    "fabricNormalization": {
      "锦纶": "Nylon",
      "尼龙": "Nylon",
      "氨纶": "Spandex",
      "莱卡": "Spandex",
      "涤纶": "Polyester",
      "聚酯纤维": "Polyester",
      "棉": "Cotton",
      "纯棉": "Cotton",
      "莫代尔": "Modal",
      "粘纤": "Viscose",
      "粘胶纤维": "Viscose",
      "竹纤维": "Viscose",
      "蕾丝": "Nylon",
      "桑蚕丝": "Silk",
      "真丝": "Silk"
    },
    "attributeTranslations": {
      "careInstructions": {
        "手洗": "Hand Wash Only",
        "机洗": "Machine Wash",
        "不可漂白": "Hand Wash Only",
        "干洗": "Dry Clean Only"
      },
      "underwireType": {
        "无钢圈": "Wire Free",
        "软支撑": "Wire Free",
        "有钢圈": "Wired",
        "钢圈": "Wired",
        "Wire-Free": "Wire Free"
      },
      "closureType": {
        "后排扣": "Hook & Eye",
        "排扣": "Hook & Eye",
        "套头": "Pull-On",
        "无扣": "Pull-On",
        "前卡扣": "Clips",
        "前扣": "Clips",
        "卡扣": "Clips",
        "前磁扣": "Magnetic",
        "磁扣": "Magnetic",
        "搭扣": "Buckle",
        "纽扣": "Button",
        "魔术贴": "Hook & Loop",
        "粘贴": "Adhesive",
        "按扣": "Snap",
        "系带": "Tie",
        "拉链": "Zipper",
        "Hook and Eye": "Hook & Eye",
        "Front Closure": "Clips"
      },
      "strapType": {
        "可调节肩带": "Adjustable",
        "固定双肩带": "Non-Adjustable",
        "不可调节肩带": "Non-Adjustable",
        "可拆卸肩带": "Convertible",
        "无肩带": "Strapless",
        "工字背": "Racerback",
        "工字背肩带": "Racerback",
        "挂脖": "Halter",
        "隐形肩带": "Invisible",
        "单肩斜肩带": "One Shoulder",
        "细肩带": "Spaghetti",
        "Basic": "Non-Adjustable"
      },
      "riseStyle": {
        "高腰": "High Rise",
        "中腰": "Mid Rise",
        "低腰": "Low Rise"
      },
      "styleName": {
        "日常": "Everyday",
        "经典": "Classic",
        "休闲": "Casual",
        "现代": "Modern",
        "简约": "Minimalist",
        "无痕": "Seamless",
        "蕾丝": "Lace",
        "运动": "Sporty",
        "甜美": "Romantic",
        "浪漫": "Romantic",
        "优雅": "Elegant",
        "复古": "Vintage",
        "波西米亚": "Bohemian",
        "欧美": "Modern",
        "法式": "French",
        "比基尼": "Bikini",
        "三角裤": "Brief",
        "平角裤": "Boyshort",
        "丁字裤": "Thong",
        "聚拢": "Push-Up",
        "薄款": "T-Shirt",
        "抹胸": "Bandeau",
        "背心式": "Bralette",
        "塑身": "Shapewear",
        "居家": "Lounge"
      },
      "specialSize": {
        "标准": "Standard",
        "常规": "Standard",
        "大码": "Plus Size",
        "加大码": "Plus Size",
        "小码": "Petite",
        "娇小": "Petite",
        "高个": "Tall",
        "孕妇": "Maternity",
        "青少年": "Juniors"
      },
      "itemStyle": {
        "比基尼": "Bikini",
        "比基尼内裤": "Bikini",
        "三角裤": "Brief",
        "低腰平角": "Hipster",
        "低腰平角裤": "Hipster",
        "平角裤": "Boyshort",
        "丁字裤": "Thong",
        "巴西裤": "Cheeky",
        "无痕背心": "Bralette",
        "无钢圈背心文胸": "Bralette",
        "背心式": "Bralette",
        "T恤文胸": "T-Shirt",
        "半杯": "Demi",
        "半杯文胸": "Demi",
        "法式半杯": "Balconette",
        "法式半杯文胸": "Balconette",
        "深V": "Plunge",
        "深V文胸": "Plunge",
        "聚拢": "Push-Up",
        "聚拢文胸": "Push-Up",
        "抹胸": "Bandeau",
        "抹胸文胸": "Bandeau",
        "全罩杯": "Full-Coverage",
        "运动文胸": "Sports",
        "吊带背心": "Cami",
        "吊带背心文胸": "Cami",
        "长款文胸": "Longline",
        "显小文胸": "Minimiser",
        "模杯文胸": "Molded",
        "无垫薄杯": "Non-Padded",
        "哺乳文胸": "Nursing",
        "加厚衬垫": "Padded",
        "无痕文胸": "Seamless",
        "隐形粘贴": "Stick-On",
        "隐形粘贴文胸": "Stick-On",
        "束身衣": "Bodysuit",
        "塑身连体衣": "Bodysuit",
        "Full Coverage": "Full-Coverage",
        "Minimizer": "Minimiser"
      },
      "backStyle": {
        "U型背": "U-Back",
        "U背": "U-Back",
        "工字背": "Racerback",
        "交叉背": "Criss-Cross Back",
        "T字背": "T-Back",
        "Y型背": "Y-Back",
        "V型背": "V-Back",
        "系带背": "Strappy Back",
        "绑带背": "Tie Back",
        "镂空背": "Keyhole Back",
        "无背": "Backless",
        "露背": "Backless",
        "平背": "U-Back",
        "Strappy": "Strappy Back",
        "Open Back": "Backless",
        "Straight Back": "U-Back"
      },
      "braDesign": {
        "T恤日常文胸": "T-Shirt",
        "T恤文胸": "T-Shirt",
        "日常": "T-Shirt",
        "无痕": "T-Shirt",
        "定型模杯文胸": "Contour",
        "模杯": "Contour",
        "薄垫": "Contour",
        "加厚": "Contour",
        "法式无钢圈薄款": "Bralette",
        "无钢圈": "Bralette",
        "软杯": "Bralette",
        "背心式": "Bralette",
        "聚拢文胸": "Push-Up",
        "聚拢": "Push-Up",
        "运动文胸": "Sports",
        "运动": "Sports",
        "抹胸文胸": "Bandeau",
        "抹胸": "Bandeau",
        "无肩带": "Bandeau",
        "显小收胸文胸": "Minimizer",
        "显小": "Minimizer",
        "U型深V文胸": "U-Plunge",
        "深V": "U-Plunge",
        "长款收腹文胸": "Longline",
        "长款": "Longline",
        "美背矫正文胸": "Posture",
        "矫正": "Posture",
        "哺乳文胸": "Nursing",
        "哺乳": "Nursing",
        "孕妇文胸": "Maternity",
        "孕妇": "Maternity",
        "隐形粘贴胸贴": "Adhesive",
        "胸贴": "Adhesive",
        "隐形": "Adhesive",
        "少女发育文胸": "Training",
        "少女": "Training",
        "术后义乳文胸": "Mastectomy",
        "义乳": "Mastectomy",
        "可拆卸": "T-Shirt"
      }
    },
    "complianceDefaults": {
      "countryOfOrigin": "China",
      "conditionType": "New",
      "batteriesRequired": false,
      "isDangerousGoods": false,
      "importDesignation": "Imported"
    }
  };
}

// sampleall.json
function sampleFixture() {
  return {
    "headers": [
      "*款号(必填)",
      "中文品名(选填)",
      "细分品类(选填)",
      "竞品ASIN(推荐)",
      "变体模式(选填)",
      "*颜色(必填)",
      "*尺码(必填)",
      "*美金售价(必填)",
      "变体标题(选填)",
      "免UPC(选填)",
      "UPC条码(选填)",
      "*面料成分(必填)",
      "*风格(必填)",
      "*商品款式(必填)",
      "*特殊尺寸(必填)",
      "*单位计数(必填)",
      "*扣合類型(必填)",
      "*肩带类型(必填)",
      "*内衣类型(必填)",
      "*背部样式(必填)",
      "*胸罩设计(必填)",
      "*腰型(内裤必填)",
      "包装长(cm,选填)",
      "包装宽(cm,选填)",
      "包装高(cm,选填)",
      "包装重量(kg,选填)",
      "*英文标题(必填)",
      "商品亮点(推荐)",
      "*要点1(必填)",
      "要点2(推荐)",
      "要点3(推荐)",
      "要点4(推荐)",
      "要点5(推荐)",
      "*产品描述(必填)",
      "后台搜索词(推荐)",
      "图片目录(选填)"
    ],
    "styles": [
      2,
      1,
      1,
      3,
      1,
      2,
      2,
      2,
      1,
      1,
      1,
      2,
      2,
      2,
      2,
      2,
      2,
      2,
      2,
      2,
      2,
      2,
      1,
      1,
      1,
      1,
      2,
      3,
      2,
      3,
      3,
      3,
      3,
      2,
      3,
      1
    ],
    "products": [
      {
        "styleNo": "UW-2601",
        "cnName": "女士冰丝无痕蕾丝边三角内裤",
        "subCategoryId": "womens_panties",
        "fabricRaw": "85%锦纶, 15%氨纶",
        "fabricNormalized": "85% Nylon, 15% Spandex",
        "careRaw": "",
        "careNormalized": "Hand Wash Only",
        "underwireType": "",
        "closureType": "Pull-On",
        "strapType": "",
        "riseStyle": "Mid Rise",
        "gender": "Female",
        "ageRange": "Adult",
        "referenceAsin": "",
        "imageDir": "",
        "sellingPointsCn": "",
        "extraFacts": {
          "variationMode": "COLOR_SIZE",
          "hasVariations": true,
          "fixedColor": "",
          "fixedSize": "",
          "gtinExempt": true,
          "explicitVariants": [
            {
              "color": "黑色",
              "size": "S",
              "priceUsd": 16.99,
              "variantTitle": "",
              "gtinExempt": true,
              "barcode": ""
            },
            {
              "color": "黑色",
              "size": "M",
              "priceUsd": 16.99,
              "variantTitle": "",
              "gtinExempt": true,
              "barcode": ""
            }
          ],
          "styleName": "Seamless",
          "itemStyle": "Bikini",
          "specialSize": "Standard",
          "unitCount": 1,
          "unitCountType": "Count",
          "backStyle": "",
          "braDesign": "",
          "hasDirectCopy": true,
          "packageDimensions": {
            "lengthCm": 22,
            "widthCm": 16,
            "heightCm": 3,
            "weightKg": 0.15
          }
        },
        "colors": [
          "黑色",
          "红色",
          "蓝色"
        ],
        "sizes": [
          "S",
          "M",
          "L",
          "XL"
        ],
        "priceMap": {
          "黑色::S": 16.99,
          "黑色::M": 16.99,
          "黑色::L": 16.99,
          "黑色::XL": 16.99,
          "红色::S": 16.99,
          "红色::M": 16.99,
          "红色::L": 16.99,
          "红色::XL": 16.99,
          "蓝色::S": 16.99,
          "蓝色::M": 16.99,
          "蓝色::L": 16.99,
          "蓝色::XL": 16.99
        },
        "basePriceUsd": 16.99
      },
      {
        "styleNo": "BR-2602",
        "cnName": "无钢圈轻薄透气聚拢日常文胸",
        "subCategoryId": "everyday_bras",
        "fabricRaw": "82%锦纶, 18%氨纶",
        "fabricNormalized": "82% Nylon, 18% Spandex",
        "careRaw": "",
        "careNormalized": "Hand Wash Only",
        "underwireType": "Wire Free",
        "closureType": "Hook & Eye",
        "strapType": "Adjustable",
        "riseStyle": "",
        "gender": "Female",
        "ageRange": "Adult",
        "referenceAsin": "",
        "imageDir": "",
        "sellingPointsCn": "",
        "extraFacts": {
          "variationMode": "COLOR_SIZE",
          "hasVariations": true,
          "fixedColor": "",
          "fixedSize": "",
          "gtinExempt": true,
          "explicitVariants": [
            {
              "color": "黑色",
              "size": "34B",
              "priceUsd": 22.99,
              "variantTitle": "",
              "gtinExempt": true,
              "barcode": ""
            },
            {
              "color": "黑色",
              "size": "34C",
              "priceUsd": 22.99,
              "variantTitle": "",
              "gtinExempt": true,
              "barcode": ""
            }
          ],
          "styleName": "Everyday",
          "itemStyle": "Bralette",
          "specialSize": "Standard",
          "unitCount": 1,
          "unitCountType": "Count",
          "backStyle": "U-Back",
          "braDesign": "T-Shirt",
          "hasDirectCopy": true,
          "packageDimensions": {
            "lengthCm": 25,
            "widthCm": 20,
            "heightCm": 4,
            "weightKg": 0.18
          }
        },
        "colors": [
          "黑色",
          "杏色"
        ],
        "sizes": [
          "34B",
          "34C",
          "36B",
          "36C",
          "38C"
        ],
        "priceMap": {
          "黑色::34B": 22.99,
          "黑色::34C": 22.99,
          "黑色::36B": 22.99,
          "黑色::36C": 22.99,
          "黑色::38C": 22.99,
          "杏色::34B": 22.99,
          "杏色::34C": 22.99,
          "杏色::36B": 22.99,
          "杏色::36C": 22.99,
          "杏色::38C": 22.99
        },
        "basePriceUsd": 22.99
      }
    ],
    "presets": [
      "active_leggings",
      "everyday_bras",
      "sports_bras",
      "shapewear_thigh_slimmers",
      "womens_panties"
    ]
  };
}

// db-fixture.sql
function databaseFixture() {
  return `CREATE TABLE stores(id INTEGER PRIMARY KEY);
INSERT INTO stores VALUES(7);
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS source_styles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      style_no TEXT NOT NULL UNIQUE,
      cn_name TEXT NOT NULL,
      sub_category_id TEXT NOT NULL DEFAULT 'womens_panties',
      fabric_raw TEXT NOT NULL DEFAULT '',
      fabric_normalized TEXT NOT NULL DEFAULT '',
      care_raw TEXT NOT NULL DEFAULT '',
      care_normalized TEXT NOT NULL DEFAULT 'Hand Wash Only',
      underwire_type TEXT NOT NULL DEFAULT '',
      closure_type TEXT NOT NULL DEFAULT '',
      strap_type TEXT NOT NULL DEFAULT '',
      rise_style TEXT NOT NULL DEFAULT '',
      gender TEXT NOT NULL DEFAULT 'Female',
      age_range TEXT NOT NULL DEFAULT 'Adult',
      reference_asin TEXT NOT NULL DEFAULT '',
      selling_points_cn TEXT NOT NULL DEFAULT '',
      extra_facts_json TEXT NOT NULL DEFAULT '{}',
      colors_json TEXT NOT NULL DEFAULT '[]',
      sizes_json TEXT NOT NULL DEFAULT '[]',
      price_map_json TEXT NOT NULL DEFAULT '{}',
      base_price_usd REAL NOT NULL DEFAULT 0,
      image_root_dir TEXT NOT NULL DEFAULT '',
      image_map_json TEXT NOT NULL DEFAULT '{}',
      image_warnings_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS store_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      style_id INTEGER NOT NULL,
      style_no TEXT NOT NULL,
      store_id INTEGER NOT NULL,
      parent_sku TEXT NOT NULL,
      sub_category_id TEXT NOT NULL,
      variation_theme TEXT NOT NULL DEFAULT 'COLOR_NAME/SIZE_NAME',
      size_mode TEXT NOT NULL DEFAULT 'ALPHA',
      en_title TEXT NOT NULL DEFAULT '',
      en_highlights TEXT NOT NULL DEFAULT '',
      en_bullets_json TEXT NOT NULL DEFAULT '[]',
      en_description TEXT NOT NULL DEFAULT '',
      en_search_terms TEXT NOT NULL DEFAULT '',
      attributes_json TEXT NOT NULL DEFAULT '{}',
      variants_json TEXT NOT NULL DEFAULT '[]',
      guard_report_json TEXT NOT NULL DEFAULT '{}',
      guard_passed INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      parent_asin TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      error_screenshot TEXT NOT NULL DEFAULT '',
      last_diagnostic_json TEXT NOT NULL DEFAULT '{}',
      built_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(style_id, store_id),
      FOREIGN KEY(style_id) REFERENCES source_styles(id) ON DELETE CASCADE,
      FOREIGN KEY(store_id) REFERENCES stores(id) ON DELETE CASCADE
    );

`;
}

{
  const test = require('node:test');
  const assert = require('node:assert/strict');
  const blueprint = require('../server/category-blueprint.cjs');
  test('medeaForm 需要电池(必填默认否) 与 产品是否过期(固定默认否) 自动分类与执行优先级', () => {
    const bp = blueprint.compileScannedSchemaToBlueprint({
      schemaVersion: 2,
      productType: 'SPORTING GOODS',
      itemType: 'hunting-camouflage-accessories',
      tabs: {
        product_identity: [{ label: '商品名称', id: 'item_name-0-value', required: true, tag: 'kat-textarea' }],
        product_details: [
          { label: '产品是否过期', required: true, controlType: 'radio', name: 'medeaForm-is_expiration_dated_product-0-value', options: ['是', '否'] }
        ],
        safety_and_compliance: [
          { label: '需要电池吗？', required: true, controlType: 'radio', name: 'medeaForm-batteries_required-0-value', options: ['是', '否'] }
        ]
      }
    });
    const expFixed = bp.fixedDefaults.find(f => f.key === 'isExpirationDatedProduct');
    assert.equal(expFixed?.value, '否');
    const batReq = bp.perProductRequiredFields.find(f => f.key === 'batteriesRequired');
    assert.equal(batReq?.required, true);
    assert.equal(batReq?.defaultValue, '否');

    const execDefault = blueprint.resolveProductExecutionPlan(bp, { styleNo: 'SG-1', enTitle: 'Title', variants: [{ priceUsd: 20 }] });
    assert.equal(execDefault.missingRequiredFields.length, 0);
    assert.equal(execDefault.fieldInstructions.find(i => i.key === 'batteriesRequired')?.value, '否');
    assert.equal(execDefault.fieldInstructions.find(i => i.key === 'isExpirationDatedProduct')?.value, '否');
    assert.equal(execDefault.attributes.batteriesRequired, false);

    const execCustom = blueprint.resolveProductExecutionPlan(bp, {
      styleNo: 'SG-2',
      enTitle: 'Title',
      customAttributes: { batteriesRequired: '是' },
      variants: [{ priceUsd: 20 }]
    });
    assert.equal(execCustom.fieldInstructions.find(i => i.key === 'batteriesRequired')?.value, '是');
    assert.equal(execCustom.attributes.batteriesRequired, true);
  });
}

{
  const test=require('node:test'),assert=require('node:assert/strict'),bp=require('../server/category-blueprint.cjs');
  test('远程扫描：前台类目路径优先、后台关键字保留、私有 URL 与文案脱敏',()=>{
    const raw={ok:true,schemaVersion:2,complete:true,scanRequestId:'req123',productType:'FURNITURE_LEG',itemType:'furniture-legs',
      itemTypeKeyword:'Home > Furniture > Furniture Legs',browseNodeId:'111',
      url:'https://sellercentral.amazon.com/interactive/listing/workflow/create/product_details?productType=FURNITURE_LEG&itemType=furniture-legs&recommendedBrowseNodeId=111&merchantId=PRIVATE&draft_id=SECRET&asin=B012345678#private',
      tabs:{product_identity:[{label:'Brand',id:'brand-0-value',required:true,isPredictive:true,options:['COMPETITOR BRAND'],currentValue:'COMPETITOR BRAND'},{label:'Item Name',id:'item_name-0-value',required:true,currentValue:'COMPETITOR TITLE'}],
      product_details:[{label:'Material',id:'material-0-value',required:true,options:['Wood']}],safety_and_compliance:[{label:'Country of Origin',id:'country_of_origin-0-value',required:true,options:['China']}]},variationThemes:['颜色','尺寸 + 颜色']};
    const frontCategory={categoryPath:['Home & Kitchen','Furniture Legs'],categoryPathZh:['家居','家具腿'],browseNodeId:'222',cnName:'家具腿',enName:'Furniture Legs',label:'家具腿'};
    const result=bp.compileScannedSchemaToBlueprint(raw,{frontCategory});
    assert.deepEqual(result.categoryPath,frontCategory.categoryPath);assert.deepEqual(result.categoryPathZh,frontCategory.categoryPathZh);
    assert.equal(result.label,'家具腿');assert.equal(result.browseNodeId,'222');assert.equal(result.productType,'FURNITURE_LEG');
    assert.equal(result.itemType,'furniture-legs');assert.equal(result.itemTypeKeyword,raw.itemTypeKeyword);
    assert.equal(result.scanInfo.url,'/interactive/listing/workflow/create/product_details?productType=FURNITURE_LEG&itemType=furniture-legs&recommendedBrowseNodeId=111');
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|SECRET|COMPETITOR|B012345678/);
    const fallback=bp.compileScannedSchemaToBlueprint(raw);
    assert.deepEqual(fallback.categoryPath,['Home','Furniture','Furniture Legs']);
    assert.equal(bp.sanitizeBlueprintScanUrl('https://evil.invalid/create/?productType=TABLE'),'');
  });

  test('竞品前台变体自动预选默认主题 + 保养说明/单位计数硬百货必填 + 中文路径与 helpText 脱敏', () => {
    const raw = {
      ok: true,
      schemaVersion: 2,
      complete: true,
      scanRequestId: 'req-legs',
      productType: 'FURNITURE LEG',
      itemType: 'furniture-legs',
      browseNodeId: '511274',
      variationThemes: ['尺寸', '尺寸 + 腿型', '尺寸 + 颜色', '颜色'],
      tabs: {
        product_identity: [
          { label: '商品名称', id: 'item_name-0-value', required: true, currentValue: 'Competitor Legs' }
        ],
        product_details: [
          { label: '保养说明', id: 'care_instructions-0-value', required: false, isPredictive: true, helpText: '说明产品的日常清洁与保养方式 https://evil.test B0NP1SC4M1', currentValue: 'Competitor Care' },
          { label: '单位计数', id: 'unit_count-0-value', required: false, helpText: '填入商品计数与单位' },
          { label: '型号', id: 'model_number-0-value', required: true, helpText: '提供制造商定义的产品型号', currentValue: 'COMP-123' },
          { label: '颜色', id: 'color-0-value', required: true },
          { label: '尺码', id: 'size-0-value', required: false }
        ],
        safety_and_compliance: [
          { label: '原产国/原产地', id: 'country_of_origin-0-value', required: true, options: ['China'] }
        ]
      }
    };
    const compiled = bp.compileScannedSchemaToBlueprint(raw, {
      frontCategory: {
        categoryPath: ['Tools & Home Improvement', 'Hardware', 'Furniture Hardware', 'Furniture Legs'],
        detectedVariationAxes: ['color', 'size'],
        detectedVariationLabels: ['Color', 'Size']
      }
    });
    assert.equal(compiled.defaultVariationTheme, '尺寸 + 颜色');
    assert.equal(compiled.variationThemes.length, 5); // NONE + all 4 official themes preserved
    assert.deepEqual(compiled.categoryPathZh, ['工具与家居装修', '五金配件', '家具五金', '家具腿']);
    assert.equal(compiled.cnName, '家具腿');
    assert.equal(compiled.label, '家具腿 (Furniture Legs)');
    const care = compiled.perProductRequiredFields.find((f) => f.key === 'careInstructions');
    const unit = compiled.perProductRequiredFields.find((f) => f.key === 'unitCount');
    const modelNo = compiled.perProductRequiredFields.find((f) => f.key === 'modelNumber');
    assert.ok(care && care.required === true);
    assert.equal(compiled.fixedDefaults.some((f) => f.key === 'careInstructions'), false);
    assert.ok(unit && unit.required === true && unit.defaultUnit === 'Count' && unit.unitOptions.includes('Count'));
    assert.match(care.helpText, /说明产品的日常清洁与保养方式/);
    assert.doesNotMatch(care.helpText, /https:\/\/|B0NP1SC4M1/);
    assert.equal(modelNo.helpText, '提供制造商定义的产品型号');
    assert.equal(bp.matchDefaultVariationTheme(compiled.variationThemes, ['leg_style', 'size']), '尺寸 + 腿型');
    assert.equal(bp.matchDefaultVariationTheme(compiled.variationThemes, ['flavor']), 'NONE');
  });

  test('CAPTCHA 无前台数据时清洗 itemTypeKeyword 示例后缀、洗净双倍 反馈 解释并精准推导 尺寸+颜色', () => {
    const rawNoFront = {
      ok: true,
      schemaVersion: 2,
      complete: true,
      scanRequestId: 'req-captcha',
      productType: 'FURNITURE LEG',
      itemType: 'furniture-legs',
      itemTypeKeyword: 'Tools & Home Improvement > Hardware > Furniture Hardware > Furniture Legs 示例： Cabinet support leg',
      variationThemes: ['尺寸', '尺寸 + 腿型', '尺寸 + 颜色', '尺寸 + 腿型 + 颜色', '家具饰面', '家具饰面 + 尺寸 + 颜色', '商品形状 + 颜色', '颜色'],
      copiedFilledAxisHints: [
        { label: '产品数量', id: 'number_of_items-0-value', required: true },
        { label: '颜色', id: 'color-0-value', required: true },
        { label: '尺码', id: 'size-0-value', required: false },
        { label: '品項形狀', id: 'item_shape-0-value', required: true },
        { label: '腿型', id: 'leg-0-style-0-value', required: false },
        { label: '家具表面處理', id: 'furniture_finish-0-value', required: false }
      ],
      tabs: {
        product_identity: [{ label: '商品名称', id: 'item_name-0-value', required: true }],
        product_details: [
          { label: '型号', id: 'model_number-0-value', required: true, helpText: '型号 型号 反馈 提供制造商定义的产品型号 提供制造商定义的产品型号' },
          { label: '保养说明', id: 'care_instructions-0-value', required: true, helpText: '保养说明 保养说明 反馈 给定商品保养方式的相关说明 给定商品保养方式的相关说明' },
          { label: '颜色', id: 'color-0-value', required: true },
          { label: '尺码', id: 'size-0-value', required: false }
        ],
        safety_and_compliance: [{ label: '原产国', id: 'country_of_origin-0-value', required: true, options: ['China'] }]
      }
    };
    const bpNoFront = bp.compileScannedSchemaToBlueprint(rawNoFront);
    assert.equal(bpNoFront.itemTypeKeyword, 'Tools & Home Improvement > Hardware > Furniture Hardware > Furniture Legs');
    assert.deepEqual(bpNoFront.categoryPathZh, ['工具与家居装修', '五金配件', '家具五金', '家具腿']);
    assert.equal(bpNoFront.label, '家具腿 (Furniture Legs)');
    assert.equal(bpNoFront.defaultVariationTheme, '尺寸 + 颜色');
    assert.equal(bpNoFront.perProductRequiredFields.find((f) => f.key === 'modelNumber').helpText, '提供制造商定义的产品型号');
    assert.equal(bpNoFront.perProductRequiredFields.find((f) => f.key === 'careInstructions').helpText, '给定商品保养方式的相关说明');

    // 若前台明确抓到页面但无变体轴（单品），绝不误选默认变体
    const singleItem = bp.compileScannedSchemaToBlueprint(rawNoFront, {
      frontCategory: { categoryPath: ['Tools & Home Improvement', 'Hardware', 'Furniture Legs'], detectedVariationAxes: [] }
    });
    assert.equal(singleItem.defaultVariationTheme, 'NONE');

    // 搜索卡片变体轴线索优先生效
    const fromSearch = bp.compileScannedSchemaToBlueprint({
      ...rawNoFront,
      copiedFilledAxisHints: [],
      searchVariationHints: { hasVariationsHint: true, axisLabels: ['颜色', '尺寸'] }
    });
    assert.equal(fromSearch.defaultVariationTheme, '尺寸 + 颜色');
  });
}