// Comparaison hors ligne de deux captures chiffrées du même projet.
// Périmètre strict des anciennes ventes à la boîte et des retours approuvés.
// Aucune écriture. Les résultats ne contiennent pas d'identifiant ni de nom.
'use strict';
const {unpack}=require('./stock-project-restore.cjs');
const {isDeepStrictEqual:equal}=require('node:util');

function compare(before,after) {
  const errors=new Map();
  function flag(label){errors.set(label,(errors.get(label)||0)+1);}
  function index(snap,name){
    const rows=JSON.parse(snap.data[name]);
    const table=new Map(rows.map(row=>[row.id,row]));
    if(table.size!==rows.length||rows.some(row=>!Number.isSafeInteger(row.id))) {
      throw Error('Identifiants non comparables');
    }
    return table;
  }
  const a={},b={},added={},changes={};
  for(const name of ['products','stock','lots','movements','sales','saleItems','returns']) {
    a[name]=index(before,name);
    b[name]=index(after,name);
    added[name]=Array.from(b[name].values()).filter(r=>!a[name].has(r.id));
    const summary=changes[name]={ajouts:added[name].length,modifications:0,retraits:0};
    for (const [id,old] of a[name]) {
      const row=b[name].get(id);
      if(!row){ summary.retraits++; flag('ligne retirée de '+name); continue; }
      if(!equal(row,old)) {
        summary.modifications++;
        if(name==='stock'||name==='lots') {
          if(row.productId!==old.productId) flag('changement de fiche du solde ou lot');
        } else if(name==='sales') {
          if(old.status!==row.status||old.total!==row.total) flag('modification de ticket antérieur');
        } else flag('modification antérieure dans '+name);
      }
    }
  }
  const sum=(map,id,n)=>map.set(id,(map.get(id)||0)+n);
  const total=map=>Array.from(map.values()).reduce((s,q)=>s+q,0);
  function balances(t){
    const stock=new Map(),lots=new Map();
    for(const row of t.stock.values()){
      if(stock.has(row.productId)) flag('solde multiple');
      if(!Number.isSafeInteger(row.quantity)||row.quantity<0) flag('solde invalide');
      stock.set(row.productId,row.quantity);
    }
    for(const row of t.lots.values()){
      if(!Number.isSafeInteger(row.quantity)||row.quantity<0) flag('lot invalide');
      if(['active','blocked','recalled'].includes(row.status)) sum(lots,row.productId,row.quantity);
    }
    return {stock,lots};
  }
  const first=balances(a),last=balances(b),delta=new Map(),issued=new Map(),returned=new Map();
  const expected=[],observed=[];
  const itemKey=(kind,document,product,qty)=>JSON.stringify([kind,String(document),product,qty]);
  const sales=new Set(added.sales.map(r=>r.id));
  const withLines=new Set(added.saleItems.map(line=>line.saleId));
  for(const ticket of added.sales){
    if(!withLines.has(ticket.id)) flag('ticket sans ligne');
    if(ticket.status==='annulled') flag('annulation à examiner');
  }
  for(const line of added.saleItems){
    if(!sales.has(line.saleId)||!(line.quantity>0&&Number.isSafeInteger(line.quantity))) flag('ligne sans ticket ou quantité invalide');
    if(line.saleMode&&line.saleMode!=='box') flag('conversion à vérifier');
    sum(issued,line.productId,line.quantity);
    expected.push(itemKey('SALE',line.saleId,line.productId,-line.quantity));
  }
  const credited=new Map();
  for(const doc of added.returns) {
    let items=doc.items;
    if(typeof items==='string') {try {items=JSON.parse(items);} catch{items=null;}}
    if(doc.status!=='approved'||!b.sales.has(doc.saleId)) flag('état ou vente du retour à vérifier');
    if(!sales.has(doc.saleId)) flag('retour sur ticket antérieur à examiner');
    if(!Array.isArray(items)||!items.length){flag('détail du retour absent');continue;}
    for(const item of items){
      const original=b.saleItems.get(item.saleItemId);
      if(!original||original.saleId!==doc.saleId||original.productId!==item.productId) flag('retour sans ligne correspondante');
      if(!Number.isSafeInteger(item.quantity)||item.quantity<=0) flag('quantité de retour invalide');
      sum(credited,item.saleItemId,item.quantity);
      if(credited.get(item.saleItemId)>original?.quantity) flag('retour supérieur à la ligne de vente');
      sum(returned,item.productId,item.quantity);
      expected.push(itemKey('RET',doc.id,item.productId,item.quantity));
    }
  }
  for(const m of added.movements){
    if(!Number.isSafeInteger(m.quantity)) flag('variation invalide');
    sum(delta,m.productId,m.quantity);
    const ref=/^(SALE|RET)-0*(\d+)$/.exec(m.reference||'');
    if(!ref) {flag('référence du mouvement absente ou inconnue');continue;}
    if(ref[1]==='SALE' ? m.type!=='EXIT'||m.quantity>=0 : m.type!=='RETURN'||m.quantity<=0) flag('type ou signe du mouvement');
    observed.push(itemKey(ref[1],ref[2],m.productId,m.quantity));
  }
  if(!equal(expected.sort(),observed.sort())) flag('liens mouvements et pièces à contrôler');
  const products=new Set([...first.stock.keys(),...last.stock.keys(),...first.lots.keys(),...last.lots.keys(),
    ...delta.keys(),...issued.keys(),...returned.keys()]);
  let affected=0,zeroed=0,unlinked=0,initial=0,sold=0,back=0,orphanUnits=0;
  const touchedLots=new Set([...b.lots.values()].filter(row=>!equal(row,a.lots.get(row.id))).map(row=>row.productId));
  for(const id of products){
    const x=first.stock.get(id),y=last.stock.get(id);
    const l=first.lots.get(id)||0,r=last.lots.get(id)||0;
    const variation=(y||0)-(x||0);
    if(!b.products.has(id)) { unlinked++; orphanUnits+=(y||0); }
    if(!delta.has(id)&&!issued.has(id)&&!returned.has(id)&&x===y&&l===r&&!touchedLots.has(id)) continue;
    affected++;
    if(!a.products.has(id)||!b.products.has(id)||x==null||y==null) flag('produit touché sans fiche ou solde');
    if(x>0&&y===0){
      zeroed++; initial+=x; sold+=issued.get(id)||0; back+=returned.get(id)||0;
    }
    if(variation!==(delta.get(id)||0)) flag('variation sans mouvement concordant');
    if(variation!==(returned.get(id)||0)-(issued.get(id)||0)) flag('variation sans pièce concordante');
    if(l!==x||r!==y) flag('lots différents du solde');
  }
  return {changes,produitsTouches:affected,sansFiche:unlinked,unitesSansFiche:orphanUnits,
    nouveauxSoldesNuls:{nombre:zeroed,depart:initial,vendu:sold,retourne:back},
    depart:total(first.stock),sortiesSurTickets:total(issued),retoursSurPieces:total(returned),
    variationMouvements:total(delta),arrivee:total(last.stock),lotsFinaux:total(last.lots),
    ecarts:Object.fromEntries(errors)};
}
module.exports={compare};
if(require.main===module){
  try {
    const result=compare(unpack(process.argv[2]),unpack(process.argv[3]));
    console.log(JSON.stringify(result,null,2));
    if(Object.keys(result.ecarts).length) process.exitCode=1;
  } catch {
    console.error('Comparaison impossible. Vérifiez les deux archives et leur format.');
    process.exitCode=1;
  }
}
